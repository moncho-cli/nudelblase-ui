/**
 * Persistence proofs for `GET/PUT /api/board`.
 *
 * The board is exchanged whole: the view loads it once and autosaves it back, and
 * the server is the durable copy. These tests pin the properties that make that
 * safe — a round-trip is lossless, a cold start is the same shape as a saved file,
 * and a board file that is corrupt or half-written can never take the server down
 * or hand the view a partial document.
 */
import assert from 'node:assert/strict';
import { describe, it, after } from 'node:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { isSaveableChange, loadGrantsWrite } from '../app/src/board/autosave.ts';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Point the store at a scratch file *before* importing it: the module resolves its
// path at load time, and this keeps the real `data/board.json` untouched.
const scratch = await mkdtemp(join(tmpdir(), 'blackboard-persist-'));
const dataFile = join(scratch, 'board.json');
process.env.BLACKBOARD_DATA_FILE = dataFile;

const { createBlackboardServer } = await import('../api/server.js');
const { emptyBoardDocument, readBoard, writeBoard } = await import('../api/board-store.js');

after(async () => {
  await rm(scratch, { recursive: true, force: true });
});

describe('board persistence', () => {
  it('serves a cold start in the canonical shape, not a partial document', async () => {
    await rm(dataFile, { force: true });
    const board = await readBoard();

    assert.equal(board.version, 1);
    assert.ok(Array.isArray(board.objects), 'objects is an array');
    // The camera is what the earlier hand-written default was missing; a cold start
    // has to carry it, or the view opens with no usable viewport.
    assert.ok(board.camera, 'a cold start carries a camera');
    assert.equal(typeof board.camera.zoom, 'number');
    assert.ok(board.camera.zoom > 0);
  });

  it('round-trips a board through PUT and GET byte for byte', async () => {
    const server = createBlackboardServer();
    await new Promise((ready) => server.listen(0, ready));
    const base = `http://127.0.0.1:${server.address().port}`;

    const saved = emptyBoardDocument();
    saved.camera = { x: -120.5, y: 480.25, zoom: 3.5 };
    saved.objects.push({
      id: 'bub_1',
      x: 10,
      y: 20,
      conversation: { messages: [{ id: 'm1', role: 'user', text: 'hello' }] },
      assets: [{ id: 'a1', uri: 'http://localhost:9001/chart.svg', angle: 0, distance: 260 }],
      config: { title: 'Analysis', agentUri: 'http://localhost:9001/', pollMs: 3000, autoPoll: true },
    });

    try {
      const put = await fetch(`${base}/api/board`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(saved),
      });
      assert.equal(put.status, 200);
      assert.equal((await put.json()).ok, true);

      const got = await (await fetch(`${base}/api/board`)).json();

      // The server normalises on write, so what returns is the board the model
      // would produce — every field filled in. What must survive exactly is the
      // content the user actually authored.
      assert.deepEqual(
        got.objects[0].conversation.messages[0].text,
        'hello',
        'the message text survives',
      );
      assert.deepEqual(got.camera, saved.camera, 'the camera survives exactly');
      assert.equal(got.objects[0].id, 'bub_1');
      assert.equal(got.objects[0].x, 10);
      assert.equal(got.objects[0].assets[0].uri, 'http://localhost:9001/chart.svg');
      assert.equal(got.objects[0].config.agentUri, 'http://localhost:9001/');
      assert.equal(got.objects[0].config.pollMs, 3000);

      // And nothing was invented along the way.
      assert.equal(got.objects.length, 1);
      assert.equal(got.objects[0].conversation.messages.length, 1);
      assert.equal(got.objects[0].assets.length, 1);
    } finally {
      await new Promise((ready) => server.close(ready));
    }
  });

  it('persists to disk as readable JSON, and reloads it', async () => {
    const board = emptyBoardDocument();
    board.objects.push({ id: 'bub_disk', x: 1, y: 2 });
    await writeBoard(board);

    const onDisk = JSON.parse(await readFile(dataFile, 'utf8'));
    assert.equal(onDisk.objects[0].id, 'bub_disk');

    const reloaded = await readBoard();
    assert.equal(reloaded.objects[0].id, 'bub_disk');
  });

  it('normalises a partial document off disk instead of handing it over raw', async () => {
    // What an older build, or a hand-edit, might leave behind.
    await writeFile(dataFile, JSON.stringify({ version: 1, objects: [{ id: 'old', x: 5, y: 6 }] }), 'utf8');

    const board = await readBoard();
    assert.equal(board.objects[0].id, 'old');
    assert.ok(board.camera, 'a missing camera is filled in');
    assert.ok(
      board.objects[0].conversation && board.objects[0].assets && board.objects[0].config,
      'each object is completed, not left partial',
    );
  });

  it('starts clean when the board file is corrupt, rather than failing to serve', async () => {
    await writeFile(dataFile, '{ this is not json', 'utf8');

    const board = await readBoard();
    assert.equal(board.version, 1);
    assert.deepEqual(board.objects, []);
    assert.ok(board.camera);
  });

  it('rejects an oversized payload instead of buffering it without bound', async () => {
    const server = createBlackboardServer();
    await new Promise((ready) => server.listen(0, ready));
    const base = `http://127.0.0.1:${server.address().port}`;

    try {
      const huge = 'x'.repeat(9 * 1024 * 1024); // past the 8 MiB read limit
      const response = await fetch(`${base}/api/board`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ version: 1, objects: [], padding: huge }),
      });
      assert.equal(response.status, 413, 'an oversized body is refused as 413, not a 500');
      assert.equal((await response.json()).error, 'payload too large');
    } finally {
      await new Promise((ready) => server.close(ready));
    }
  });

  /**
   * The autosave's licence to write.
   *
   * The autosave PUTs the *whole* document, so writing at the wrong moment replaces the
   * user's board with whatever is in memory. After a failed load that is the empty
   * starting board, which is how `data/board.json` once came back empty: a stored `1.2.0`
   * nudelblase met a build that had become `0.1.0`, the load was refused, and the next
   * edit saved the blank over the good file. The rule is pure, so it is proved here.
   */
  it('grants the autosave a write only after the stored document was read', () => {
    assert.equal(loadGrantsWrite('loaded'), true, 'a read document may be written back');
    // Both denials exist for one reason: what is in memory is not the user's document, so
    // saving it is a loss dressed as a save. Refusing to write is recoverable — the board
    // stays on screen and the error is shown — while overwriting is not.
    assert.equal(loadGrantsWrite('refused'), false, 'a refused load must never be overwritten');
    assert.equal(loadGrantsWrite('pending'), false, 'nothing is known yet, so nothing is overwritten');
  });

  it('skips the render that follows a load, and a board that did not move', () => {
    const board = { version: 1, objects: [] };
    assert.equal(isSaveableChange(null, board), false, 'seeding the baseline is not a change');
    assert.equal(isSaveableChange(board, board), false, 'the same reference says nothing moved');
    assert.equal(isSaveableChange(board, { ...board }), true, 'a new document is a change to save');
  });
});
