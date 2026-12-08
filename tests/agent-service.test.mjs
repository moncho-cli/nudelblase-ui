/**
 * The hand-over file's conformance suite.
 *
 * `nudelblase/nudelblase-agent/SERVICE.md` is written for an agent that has none of this repository:
 * one file, the whole contract, and a runnable service in a code block. Prose cannot be
 * proved, so this extracts that block *verbatim* and runs it as a real process, then drives
 * a real exchange against it over HTTP.
 *
 * The point is the gap it closes: without this, the file's example could drift into
 * something that does not start, or that answers a request in a way the board cannot use,
 * and nothing would notice — the same class of failure as a fix that never reached the
 * served bundle.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';

const SERVICE = new URL('../nudelblase/nudelblase-agent/SERVICE.md', import.meta.url);

/**
 * The file's runnable block, taken as written.
 *
 * Selected by looking for the block that starts a server rather than by line number or
 * ordinal: an edit that adds a snippet above it must not silently hand the test a different
 * block to run.
 */
async function serviceSource() {
  const text = await readFile(SERVICE, 'utf8');
  const blocks = [...text.matchAll(/```js\n([\s\S]*?)\n```/g)].map((match) => match[1]);
  const block = blocks.find((code) => code.includes('createServer') && code.includes('listen'));
  assert.ok(block, 'SERVICE.md must contain a runnable js block that starts a server');
  return block;
}

/** A port nothing is using, taken by opening one and closing it. */
async function freePort() {
  const probe = createServer();
  await new Promise((resolve) => probe.listen(0, resolve));
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

/** A nudelblase as a board sends one, so the exchange is the real shape. */
function sent(id, text = 'draw me something') {
  return {
    id,
    version: '0.1.0',
    type: 'group',
    x: 120,
    y: -80,
    width: 320,
    height: 220,
    color: '#6f8cff',
    label: 'Service test',
    conversation: {
      messages: [{ id: `msg_${id}`, role: 'user', text, createdAt: '2024-01-01T00:00:00.000Z' }],
    },
    assets: [],
    config: { agentUri: 'http://localhost:0/', pollMs: 3000, autoPoll: true },
  };
}

/** One turn against the running service, with the session on the header. */
function post(base, bubble, sessionId = bubble.id) {
  return fetch(`${base}/agent`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(sessionId ? { 'x-nudelblase-id': sessionId } : {}),
    },
    body: JSON.stringify({ bubble }),
  });
}

let child;
let base;
let stderr = '';

before(async () => {
  const dir = await mkdtemp(join(tmpdir(), 'nudelblase-service-'));
  const file = join(dir, 'agent.mjs');
  await writeFile(file, await serviceSource(), 'utf8');

  const port = await freePort();
  base = `http://127.0.0.1:${port}`;

  child = spawn(process.execPath, [file], {
    env: { ...process.env, PORT: String(port) },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  child.stderr.on('data', (chunk) => {
    stderr += chunk.toString();
  });

  // Poll for readiness rather than sleeping: the service prints nothing this test can
  // depend on, so the honest readiness probe is whether it answers at all.
  const deadline = Date.now() + 10_000;
  for (;;) {
    try {
      // A GET for an asset is the cheapest request that proves the listener is up.
      await fetch(`${base}/asset/probe.svg`);
      break;
    } catch (error) {
      if (Date.now() > deadline) {
        throw new Error(`the service never came up. stderr: ${stderr || '(empty)'}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
});

after(() => {
  child?.kill();
});

describe('the hand-over file runs as written', () => {
  it('starts a real server from the code block, with no build step and no dependency', async () => {
    assert.match(await serviceSource(), /import \{ createServer \} from 'node:http'/);
    assert.equal(child.exitCode, null, `the service must stay up. stderr: ${stderr || '(empty)'}`);
  });

  it('answers an exchange: a patch for a user line, and it validates', async () => {
    const response = await post(base, sent('bub_svc_1'));
    assert.equal(response.status, 200);

    const patch = await response.json();
    assert.equal(patch.conversation.messages.length, 1);
    assert.equal(patch.conversation.messages[0].role, 'agent');
    assert.match(patch.conversation.messages[0].text, /heard you/);
  });

  it('says nothing once the newest word is its own, so polling is safe', async () => {
    const bubble = sent('bub_svc_2');
    assert.equal((await post(base, bubble)).status, 200);
    // The board re-polls with the *same* document, as a real one does until the user
    // speaks again: answering twice would be an agent talking to itself forever.
    assert.equal((await post(base, bubble)).status, 204);
  });

  it('serves every URI it names, on the same port', async () => {
    const response = await fetch(`${base}/asset/rev.svg`);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /image\/svg\+xml/);
    assert.match(await response.text(), /<svg/);
  });
});

describe('one port, many sessions', () => {
  it('keeps two sessions apart on one port', async () => {
    // The whole reason the session header exists: one process, many nudelblases, and no
    // chance of one session's state answering another's turn.
    const a = sent('bub_multi_a', 'first session');
    const b = sent('bub_multi_b', 'second session');

    assert.equal((await post(base, a)).status, 200, 'session A is answered on its own turn');
    assert.equal((await post(base, b)).status, 200, 'and B is answered too, not dismissed as a repeat');
  });

  it('routes on the header before the body, falling back to the body when there is none', async () => {
    // The header is what lets a service decide *which session* a request belongs to before
    // it parses anything. The proof that it is really the routing key: the *same turn* — byte
    // for byte — sent twice under one header must be a repeat, while the same turn under a
    // different header is a fresh one. Nothing but the header differs between the calls, so
    // nothing but the header can be deciding.
    const body = sent('bub_routed_by_header');
    const other = 'bub_a_different_session';

    assert.equal((await post(base, body, other)).status, 200, 'first turn for that session');
    assert.equal(
      (await post(base, body, other)).status,
      204,
      'the same turn in the same session is a repeat',
    );
    // Same body, a different header: a different session, so its first turn is answered.
    // Were the body the routing key, this would be the repeat and the line above the first.
    assert.equal(
      (await post(base, body, 'bub_a_third_session')).status,
      200,
      'the same turn in another session is a fresh one, so the header decided',
    );

    // And a peer that sends no header at all is still served, on the body's id.
    const noHeader = sent('bub_body_fallback');
    assert.equal((await post(base, noHeader, null)).status, 200, 'no header is not a refusal');
  });
});
