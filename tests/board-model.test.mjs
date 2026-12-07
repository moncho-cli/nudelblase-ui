/**
 * Model, geometry and reducer proofs for the Bubble document.
 *
 * These import the real `app/src/board/*.ts` modules — Node 22 strips the types
 * itself — so the test exercises what actually ships rather than a copy of it.
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { describe, it } from 'node:test';

import {
  DEFAULT_PROTOCOL_CONFIG,
  defaultBubbleConfig,
  LOD_COMPACT_ZOOM,
  LOD_DOT_ZOOM,
  ZOOM_MAX,
  ZOOM_MIN,
  clamp,
  inferAssetKind,
  lodFor,
} from '../app/src/board/model.ts';
import {
  assetPosition,
  assetTether,
  boardToScreen,
  boardBounds,
  isVisible,
  reflowAssets,
  ringAngles,
  ringRadius,
  screenToBoard,
  viewportBounds,
} from '../app/src/board/geometry.ts';
import { createAsset, createBubble, normalizeBoard } from '../app/src/board/factory.ts';
import { mergeAgentReply, mergeAssets, mergeMessages } from '../app/src/board/merge.ts';
import { boardReducer } from '../app/src/board/store.ts';

const viewport = { width: 1200, height: 800 };

describe('model', () => {
  it('clamps and reports the zoom range', () => {
    assert.equal(clamp(5, ZOOM_MIN, ZOOM_MAX), 5);
    assert.equal(clamp(0.0001, ZOOM_MIN, ZOOM_MAX), ZOOM_MIN);
    assert.equal(clamp(1000, ZOOM_MIN, ZOOM_MAX), ZOOM_MAX);
  });

  it('chooses level of detail from zoom', () => {
    assert.equal(lodFor(ZOOM_MIN), 'dots');
    assert.equal(lodFor(LOD_DOT_ZOOM), 'compact');
    assert.equal(lodFor(LOD_COMPACT_ZOOM), 'full');
    assert.equal(lodFor(ZOOM_MAX), 'full');
  });

  it('infers an asset kind from mime type before URI', () => {
    assert.equal(inferAssetKind('http://localhost:8000/thing', 'image/png'), 'image');
    assert.equal(inferAssetKind('http://localhost:8000/thing'), 'file');
    assert.equal(inferAssetKind('/uploads/diagram.png'), 'image');
    assert.equal(inferAssetKind('https://a/b/clip.webm'), 'video');
    assert.equal(inferAssetKind('notes.md'), 'text');
    assert.equal(inferAssetKind('http://localhost:3000/'), 'file');
    assert.equal(inferAssetKind(''), 'unknown');
  });
});

describe('geometry', () => {
  const centre = { x: 100, y: 50 };

  it('places an asset on its polar anchor', () => {
    const east = assetPosition(
      createAsset({ uri: 'a.png', angle: 0, distance: 100 }),
      centre,
    );
    assert.equal(Math.round(east.x), 200);
    assert.equal(Math.round(east.y), 50);

    const south = assetPosition(
      createAsset({ uri: 'a.png', angle: 90, distance: 100 }),
      centre,
    );
    assert.equal(Math.round(south.x), 100);
    assert.equal(Math.round(south.y), 150);
  });

  it('grows the ring only once assets would crowd', () => {
    assert.equal(ringRadius(1, { radius: 200 }), 200);
    const crowded = ringRadius(12, { radius: 200 });
    assert.ok(crowded > 200, 'a crowded ring should exceed the base radius');
    assert.ok(crowded >= (12 * 140) / (2 * Math.PI) - 0.001);
  });

  it('spaces a reflowed ring evenly and starts at the top', () => {
    const bubble = createBubble({ x: 0, y: 0 });
    bubble.assets = [1, 2, 3, 4].map((n) =>
      createAsset({ uri: `a${n}.png`, angle: 0, distance: 0 }),
    );
    const reflowed = reflowAssets(bubble);

    assert.deepEqual(
      reflowed.map((a) => Math.round(a.angle)),
      [-90, 0, 90, 180],
    );
    assert.ok(reflowed.every((a) => a.distance >= defaultBubbleConfig().radius));
    assert.deepEqual(ringAngles(0), []);
  });

  it('round-trips a point between board and screen space', () => {
    const camera = { x: -320, y: 640, zoom: 2.5 };
    const boardPoint = { x: -100, y: 1200 };
    const screen = boardToScreen(boardPoint, camera, viewport);
    const back = screenToBoard(screen, camera, viewport);

    assert.ok(Math.abs(back.x - boardPoint.x) < 1e-9);
    assert.ok(Math.abs(back.y - boardPoint.y) < 1e-9);
  });

  it('culls a bubble that sits outside the viewport', () => {
    const camera = { x: 0, y: 0, zoom: 1 };
    const view = viewportBounds(camera, viewport.width, viewport.height);

    const near = createBubble({ x: 0, y: 0 });
    const far = createBubble({ x: 50_000, y: 50_000 });

    assert.equal(isVisible({ minX: near.x - 10, minY: near.y - 10, maxX: near.x + 10, maxY: near.y + 10 }, view), true);
    assert.equal(isVisible({ minX: far.x - 10, minY: far.y - 10, maxX: far.x + 10, maxY: far.y + 10 }, view), false);
  });

  it('reports board bounds including hanging assets, and null when empty', () => {
    assert.equal(boardBounds([]), null);

    const bubble = createBubble({ x: 0, y: 0, config: { radius: 300, width: 200 } });
    bubble.assets = [createAsset({ uri: 'a.png', angle: 0, distance: 300 })];
    const bounds = boardBounds([bubble]);

    assert.ok(bounds);
    assert.ok(bounds.maxX >= 300, 'an asset east of centre must extend the bounds');
    assert.ok(bounds.minX <= -100, 'the conversation card must be inside the bounds');
  });

  it('draws the tether back along the anchor so it meets the centre', () => {
    // The tether is the placement ray turned end for end: from an asset at
    // `angle`/`distance`, the line must run back to the Bubble's centre. So walk
    // it from the asset's own anchor for a spread of angles, one of them past a
    // full turn to prove the direction is normalised rather than merely negated.
    for (const angle of [0, 90, 180, -90, 450]) {
      const asset = createAsset({ uri: 'a.png', angle, distance: 240 });
      const anchor = assetPosition(asset, centre);
      const tether = assetTether(asset);

      assert.ok(tether.angle >= 0 && tether.angle < 360, `angle ${tether.angle} not normalised`);
      assert.equal(tether.length, 240, 'the line spans the anchor distance');

      const radians = (tether.angle * Math.PI) / 180;
      const endX = anchor.x + Math.cos(radians) * tether.length;
      const endY = anchor.y + Math.sin(radians) * tether.length;

      assert.ok(Math.abs(endX - centre.x) < 1e-9, `x did not return to centre at ${angle}`);
      assert.ok(Math.abs(endY - centre.y) < 1e-9, `y did not return to centre at ${angle}`);
    }

    // An asset sitting on the centre has nothing to tether to, so its line is empty.
    assert.equal(assetTether(createAsset({ uri: 'a.png', angle: 0, distance: 0 })).length, 0);
  });

  it('anchors the panel beside the card, not across it', async () => {
    // The panel is placed entirely in CSS, anchored to the card rather than to the
    // Bubble: for a child of the card `left: 100%` is the card's right edge and
    // `top: 50%` its vertical middle, so no JS has to know the card's size. The
    // proof therefore reads the rule that actually ships.
    const css = await readFile('app/src/styles.css', 'utf8');
    const rule = css.match(/\.toolbar \{([^}]*)\}/)?.[1] ?? '';

    assert.ok(rule, 'the .toolbar rule must exist');
    assert.match(rule, /left:\s*100%/, 'anchored to the card right edge, not to the centre');
    assert.match(rule, /top:\s*50%/, 'vertically centred on the card');
    assert.match(rule, /translateY\(-50%\)/, 'centred on that middle whatever its height');
    assert.match(rule, /margin-left:\s*10px/, 'a small 10px gap from the card');

    // The old anchor put the panel above the centre, which is what covered the
    // Bubble it belongs to.
    assert.doesNotMatch(rule, /top:\s*-\d/, 'must not sit above the card again');
    assert.doesNotMatch(rule, /translateX\(-50%\)/, 'must not be centred across the Bubble');
  });
});

describe('board chrome', () => {
  it('keeps the board unselectable but leaves text fields selectable', async () => {
    // Dragging the board pans the camera. If the browser were allowed to select text
    // as the pointer swept, a pan would smear a highlight through every Bubble's
    // transcript instead. The rule ships in CSS, so the proof reads what ships; the
    // composer and the toolbar inputs must opt back in or they cannot be edited.
    const css = await readFile('app/src/styles.css', 'utf8');

    const body = css.match(/\nbody \{([^}]*)\}/)?.[1] ?? '';
    assert.ok(body, 'the body rule must exist');
    assert.match(body, /user-select:\s*none/, 'the board must not select text on drag');
    assert.match(body, /-webkit-user-select:\s*none/, 'and not on WebKit either');

    const fields = css.match(/\ninput,\s*\ntextarea \{([^}]*)\}/)?.[1] ?? '';
    assert.ok(fields, 'there must be a rule re-enabling selection in text fields');
    assert.match(fields, /user-select:\s*text/, 'text fields must stay selectable');
    assert.match(fields, /-webkit-user-select:\s*text/, 'and on WebKit either');
  });

  it('draws a visible tether from the asset back to its Bubble', async () => {
    // The line must be visible and pivoted on the asset's own anchor: the
    // renderer supplies the length and the direction, so the rule has to pin
    // the pivot at the line's left edge, its vertical middle — otherwise
    // `rotate()` would swing the line about its far end instead of the asset.
    // It must also not eat pointer events, or the span would stop the asset
    // being draggable.
    const css = await readFile('app/src/styles.css', 'utf8');
    const rule = css.match(/\.asset__tether \{([^}]*)\}/)?.[1] ?? '';

    assert.ok(rule, 'the .asset__tether rule must exist');
    assert.match(rule, /transform-origin:\s*0 50%/, 'pivot on the anchor, not the far end');
    assert.match(rule, /left:\s*50%/, 'start at the asset centre');
    assert.match(rule, /top:\s*50%/, 'start at the asset centre');
    assert.match(rule, /background:/, 'the line must actually be visible');
    assert.match(rule, /pointer-events:\s*none/, 'the line must not swallow pointer input');
  });

  it('derives the tether from the anchor geometry, not a hard-coded line', async () => {
    // The renderer must take the length and the direction from the same anchor
    // maths the position uses, so a reflowed or dragged asset keeps a tether
    // that meets its Bubble. Reading the source is the proof available here:
    // these tests run without a DOM.
    const source = await readFile('app/src/board/AssetView.tsx', 'utf8');

    assert.match(source, /assetTether/, 'AssetView must call the geometry helper');
    assert.match(source, /className="asset__tether"/, 'and render the tether element');
  });
});

describe('factory', () => {
  it('normalises a partial document instead of throwing', () => {
    const board = normalizeBoard({
      objects: [{ x: '10', y: 20, assets: [{ url: 'x.png' }], config: { title: 'Kept' } }],
    });

    assert.equal(board.objects.length, 1);
    assert.equal(board.objects[0].x, 10);
    // A pre-JSON-Canvas document kept the name in `config.title`; the node carries
    // it as `label` now, and the old key must not survive alongside it.
    assert.equal(board.objects[0].label, 'Kept');
    assert.equal(board.objects[0].config.title, undefined);
    assert.equal(board.objects[0].config.pollMs, DEFAULT_PROTOCOL_CONFIG.pollMs);
    assert.equal(board.objects[0].assets[0].kind, 'image');
    assert.equal(board.objects[0].agent.inFlight, false);
  });

  it('normalises an empty or hostile document into a usable board', () => {
    for (const input of [undefined, null, 42, {}, { objects: 'nope' }]) {
      const board = normalizeBoard(input);
      assert.deepEqual(board.objects, []);
      assert.ok(board.camera.zoom >= ZOOM_MIN);
    }
  });
});

describe('agent merge', () => {
  it('unions messages by id without duplicating a repeat reply', () => {
    const first = mergeMessages([], [{ id: 'm1', role: 'agent', text: 'working on it' }]);
    const twice = mergeMessages(first, [{ id: 'm1', role: 'agent', text: 'working on it' }]);

    assert.equal(first.length, 1);
    assert.equal(twice.length, 1);
    assert.equal(twice[0].text, 'working on it');
  });

  it('updates an existing asset in place rather than appending a twin', () => {
    const base = [createAsset({ uri: 'a.png', source: 'agent' })];
    const merged = mergeAssets(base, [{ id: base[0].id, uri: 'a.png', note: 'ready' }]);

    assert.equal(merged.length, 1);
    assert.equal(merged[0].note, 'ready');
  });

  it('adds new assets after the existing ones, keeping order', () => {
    const base = [createAsset({ uri: 'a.png' })];
    const merged = mergeAssets(base, [{ uri: 'http://localhost:9000/render.png' }]);

    assert.equal(merged.length, 2);
    assert.equal(merged[1].uri, 'http://localhost:9000/render.png');
  });

  it('preserves position and lock state against an agent that sends its own', () => {
    const bubble = createBubble({ x: 500, y: -250 });
    const merged = mergeAgentReply(bubble, {
      x: 99999,
      y: 99999,
      config: { locked: true, opacity: 0, title: 'Renamed' },
      conversation: { messages: [{ id: 'm1', role: 'agent', text: 'added such and such' }] },
    });

    assert.equal(merged.x, 500);
    assert.equal(merged.y, -250);
    assert.equal(merged.config.locked, false);
    assert.equal(merged.config.opacity, 1);
    // The reply tried to rename via `config.title`, which is no longer where a name
    // lives: the node's `label` is the holder's, so the rename does not land.
    // A reply may still put anything it likes in `config` — that is the view's free
    // space, and the protocol merges it through — but a name lives on the node now,
    // so a rename must land as a `label` to have any effect.
    assert.equal(merged.label, bubble.label);
    assert.equal(merged.conversation.messages.length, 1);
  });

  it('lays an agent-appended asset onto the ring, not the origin', () => {
    const bubble = createBubble({ x: 0, y: 0 });
    const merged = mergeAgentReply(bubble, {
      assets: [{ uri: 'http://localhost:8000/a.png' }],
    });

    assert.equal(merged.assets.length, 1);
    assert.ok(merged.assets[0].distance >= defaultBubbleConfig().radius);
    assert.equal(merged.assets[0].angle, -90);
  });

  it('silently ignores a null or malformed reply', () => {
    const bubble = createBubble({ x: 0, y: 0 });
    assert.equal(mergeAgentReply(bubble, null), bubble);
    assert.equal(mergeAgentReply(bubble, undefined), bubble);
  });
});

describe('board reducer', () => {
  const empty = { board: normalizeBoard(undefined), selectedId: null, lod: 'full' };

  it('adds a bubble, selects it, and moves it', () => {
    const added = boardReducer({ ...empty }, { type: 'addBubble', input: { x: 10, y: 20 }, id: 'b1' });
    assert.equal(added.board.objects.length, 1);
    assert.equal(added.selectedId, 'b1');

    const moved = boardReducer(added, { type: 'moveBubble', id: 'b1', x: 300, y: 400 });
    assert.equal(moved.board.objects[0].x, 300);
    assert.equal(moved.board.objects[0].y, 400);
  });

  it('refuses to move a locked bubble', () => {
    const added = boardReducer({ ...empty }, { type: 'addBubble', input: { x: 0, y: 0 }, id: 'b1' });
    const locked = boardReducer(added, { type: 'configBubble', id: 'b1', config: { locked: true } });
    const moved = boardReducer(locked, { type: 'moveBubble', id: 'b1', x: 99, y: 99 });

    assert.equal(moved.board.objects[0].x, 0);
  });

  it('keeps assets on the ring as they are added and removed', () => {
    let state = boardReducer({ ...empty }, { type: 'addBubble', input: { x: 0, y: 0 }, id: 'b1' });
    for (const n of [1, 2, 3]) {
      state = boardReducer(state, { type: 'addAsset', id: 'b1', input: { uri: `a${n}.png` } });
    }
    assert.deepEqual(
      state.board.objects[0].assets.map((a) => Math.round(a.angle)),
      [-90, 30, 150],
    );

    const assetId = state.board.objects[0].assets[1].id;
    state = boardReducer(state, { type: 'removeAsset', id: 'b1', assetId });
    assert.deepEqual(
      state.board.objects[0].assets.map((a) => Math.round(a.angle)),
      [-90, 90],
    );
  });

  it('appends a conversation message with the requested role', () => {
    let state = boardReducer({ ...empty }, { type: 'addBubble', input: { x: 0, y: 0 }, id: 'b1' });
    state = boardReducer(state, { type: 'message', id: 'b1', role: 'user', text: 'make me a chart' });
    state = boardReducer(state, { type: 'message', id: 'b1', role: 'agent', text: 'working on it' });

    assert.deepEqual(
      state.board.objects[0].conversation.messages.map((m) => m.role),
      ['user', 'agent'],
    );
  });

  it('clamps camera zoom into the configured range', () => {
    const zoomedOut = boardReducer({ ...empty }, { type: 'camera', zoom: 0.00001 });
    const zoomedIn = boardReducer({ ...empty }, { type: 'camera', zoom: 5000 });

    assert.equal(zoomedOut.board.camera.zoom, ZOOM_MIN);
    assert.equal(zoomedIn.board.camera.zoom, ZOOM_MAX);
  });

  it('tracks agent lifecycle on the bubble it belongs to', () => {
    let state = boardReducer({ ...empty }, { type: 'addBubble', input: { x: 0, y: 0 }, id: 'b1' });
    state = boardReducer(state, { type: 'agentStart', id: 'b1' });
    assert.equal(state.board.objects[0].agent.inFlight, true);

    state = boardReducer(state, {
      type: 'agentResult',
      id: 'b1',
      patch: { conversation: { messages: [{ id: 'm1', role: 'agent', text: 'added such and such' }] } },
    });
    assert.equal(state.board.objects[0].agent.inFlight, false);
    assert.equal(state.board.objects[0].agent.lastStatus, 'ok');
    assert.equal(state.board.objects[0].conversation.messages.length, 1);

    state = boardReducer(state, { type: 'agentError', id: 'b1', message: 'boom' });
    assert.equal(state.board.objects[0].agent.lastStatus, 'error');
    assert.equal(state.board.objects[0].agent.lastError, 'boom');
  });

  it('leaves state untouched for an unknown action or bubble id', () => {
    const state = boardReducer({ ...empty }, { type: 'addBubble', input: { x: 0, y: 0 }, id: 'b1' });
    assert.equal(boardReducer(state, { type: 'moveBubble', id: 'nope', x: 1, y: 1 }), state);
    assert.equal(state.selectedId, 'b1');
  });
});
