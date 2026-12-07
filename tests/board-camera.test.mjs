/**
 * Camera proofs: zoom about the cursor, zoom-to-fit, and the culling maths that
 * keeps a huge board cheap.
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { describe, it } from 'node:test';

import { boardBounds } from '../app/src/board/geometry.ts';
import { fitCamera, gridStyle, layerTransform, panBy, zoomAbout, zoomBy } from '../app/src/board/camera.ts';
import { BOARD_SURFACE_ATTRIBUTE, panStart } from '../app/src/board/panning.ts';
import { createBubble, normalizeBoard } from '../app/src/board/factory.ts';
import { screenToBoard, viewportBounds } from '../app/src/board/geometry.ts';
import { boardReducer, visibleBubbles } from '../app/src/board/store.ts';
import { ZOOM_MAX, ZOOM_MIN } from '../app/src/board/model.ts';

const viewport = { width: 1000, height: 800 };
const limits = { minZoom: ZOOM_MIN, maxZoom: ZOOM_MAX };

describe('camera zoom', () => {
  it('keeps the point under the cursor fixed while zooming', () => {
    const camera = { x: 120, y: -80, zoom: 1 };
    const cursor = { x: 250, y: 610 };

    const before = screenToBoard(cursor, camera, viewport);
    const zoomed = zoomAbout(camera, cursor, viewport, 4, limits);
    const after = screenToBoard(cursor, zoomed, viewport);

    assert.ok(Math.abs(after.x - before.x) < 1e-9, `x drifted: ${before.x} -> ${after.x}`);
    assert.ok(Math.abs(after.y - before.y) < 1e-9, `y drifted: ${before.y} -> ${after.y}`);
    assert.equal(zoomed.zoom, 4);
  });

  it('holds the cursor anchor across a wide zoom range', () => {
    const cursor = { x: 137, y: 42 };
    let camera = { x: 0, y: 0, zoom: 1 };
    const anchor = screenToBoard(cursor, camera, viewport);

    for (const zoom of [0.5, 0.1, 0.02, 0.02, 1, 7.5, 20]) {
      camera = zoomAbout(camera, cursor, viewport, zoom, limits);
      const now = screenToBoard(cursor, camera, viewport);
      assert.ok(Math.abs(now.x - anchor.x) < 1e-6, `x drifted at zoom ${zoom}`);
      assert.ok(Math.abs(now.y - anchor.y) < 1e-6, `y drifted at zoom ${zoom}`);
    }
  });

  it('clamps zoom to the configured range', () => {
    assert.equal(zoomBy({ x: 0, y: 0, zoom: 1 }, 0.0001, viewport, limits).zoom, ZOOM_MIN);
    assert.equal(zoomBy({ x: 0, y: 0, zoom: 1 }, 10_000, viewport, limits).zoom, ZOOM_MAX);
  });

  it('returns the same camera when the zoom is already at the clamp', () => {
    const camera = { x: 5, y: 5, zoom: ZOOM_MAX };
    assert.equal(zoomAbout(camera, { x: 0, y: 0 }, viewport, 1000, limits), camera);
    assert.equal(zoomAbout(camera, { x: 0, y: 0 }, viewport, ZOOM_MAX, limits), camera);
  });

  it('zooms about the viewport centre for a button press', () => {
    const camera = { x: 300, y: -100, zoom: 1 };
    const next = zoomBy(camera, 2, viewport, limits);

    assert.equal(next.zoom, 2);
    assert.equal(next.x, camera.x);
    assert.equal(next.y, camera.y);
  });
});

describe('panning', () => {
  it('moves the camera opposite the pointer, so the board follows the hand', () => {
    // Dragging right must carry the board right with the pointer, which means the camera
    // — the board point at the viewport's centre — moves left.
    const moved = panBy({ x: 100, y: 200, zoom: 1 }, 30, -40);
    assert.deepEqual(moved, { x: 70, y: 240, zoom: 1 });
  });

  it('divides the drag by the zoom, so the board tracks the pointer at every scale', () => {
    // At 2x, a 100px drag crosses 50 board px. Ignoring the zoom here is what makes a pan
    // feel like it is sliding at the wrong speed under the cursor.
    const atTwo = panBy({ x: 0, y: 0, zoom: 2 }, 100, 0);
    assert.equal(atTwo.x, -50);

    const atHalf = panBy({ x: 0, y: 0, zoom: 0.5 }, 100, 0);
    assert.equal(atHalf.x, -200);
  });

  it('returns the same camera for a pointer that did not move', () => {
    // Reference equality, not deep equality: a zero delta must not churn the document and
    // re-render the board on every pointermove the browser happens to deliver.
    const camera = { x: 5, y: 5, zoom: 3 };
    assert.equal(panBy(camera, 0, 0), camera);
  });

  it('pans on a middle press wherever it lands, and never deselects', () => {
    // The whole point of the button: it is navigation, so it means the board even on a
    // Bubble, an asset or a panel — none of which the user is trying to grab with it.
    for (const target of [surface(), bubble(), panel()]) {
      assert.deepEqual(panStart(target, 1), { pan: true, deselect: false });
    }
  });

  it('pans on a left press only on the empty surface, and deselects there', () => {
    // Left is how a Bubble or an asset is grabbed, so a left press on one belongs to it and
    // must not also drag the board out from under the gesture.
    assert.deepEqual(panStart(surface(), 0), { pan: true, deselect: true });
    assert.deepEqual(panStart(bubble(), 0), { pan: false, deselect: false });
    assert.deepEqual(panStart(panel(), 0), { pan: false, deselect: false });
  });

  it('ignores a right press, which belongs to the context menu', () => {
    assert.deepEqual(panStart(surface(), 2), { pan: false, deselect: false });
    assert.deepEqual(panStart(bubble(), 2), { pan: false, deselect: false });
  });

  it('treats a press with no element as a press on nothing', () => {
    // `event.target` is never null in a browser, but the rule must not throw on a target
    // that cannot be interrogated — a detached node, or a test's stand-in.
    assert.deepEqual(panStart(null, 0), { pan: false, deselect: false });
    // A plain object with no `closest` — a node that is not an element at all.
    assert.deepEqual(panStart({}, 0), { pan: false, deselect: false });
  });

  it('is wired to the root in the capture phase, so a press on an object still reaches it', async () => {
    // The rule above is only half the feature, and this is the half that was actually wrong:
    // every Bubble, asset and panel answers its own `pointerdown` with `stopPropagation()`,
    // so a handler on the *surface* never sees a press that landed on one — which is why the
    // middle button used to pan empty board and nothing else. The wiring is asserted here
    // because a passing `panStart` test says nothing about whether the board asks it.
    const source = await readFile('app/src/Board.tsx', 'utf8');

    assert.match(
      source,
      /onPointerDownCapture=\{onPointerDownSurface\}/,
      'the gesture must be captured on the root, before the handlers that stop propagation',
    );
    assert.doesNotMatch(
      source,
      /onPointerDown=\{onPointerDownSurface\}/,
      'the bubble phase on the surface is the bug this replaced',
    );
    assert.match(
      source,
      /verdict\.pan/,
      'the handler must consult the rule rather than decide for itself',
    );
    // And the surface must really carry the attribute the rule looks for, or every press
    // reads as a press on a Bubble and the board stops panning altogether.
    assert.match(source, new RegExp(`\\[BOARD_SURFACE_ATTRIBUTE\\]`), 'the surface is marked');
  });
});

/**
 * A stand-in for what a press landed on.
 *
 * `panStart` reads exactly one thing off the target — whether it is inside the board's own
 * surface — so the stub answers that question and nothing else. That keeps the test about
 * the *rule* rather than about a rendered React tree, which is why the rule was worth
 * extracting from the component in the first place.
 */
function targetOnSurface(onSurface) {
  // Only `closest` is read off a target, so that is the whole stand-in.
  return {
    closest: (selector) =>
      onSurface && selector === `[${BOARD_SURFACE_ATTRIBUTE}]` ? {} : null,
  };
}

const surface = () => targetOnSurface(true);
const bubble = () => targetOnSurface(false);
const panel = () => targetOnSurface(false);

describe('zoom to fit', () => {
  it('frames every bubble inside the viewport with margin', () => {
    const bubbles = [
      createBubble({ x: 0, y: 0 }),
      createBubble({ x: 4000, y: 2500 }),
      createBubble({ x: -1500, y: 900 }),
    ];
    const bounds = boardBounds(bubbles);
    const camera = fitCamera(bounds, viewport, limits);

    const view = viewportBounds(camera, viewport.width, viewport.height);
    assert.ok(view.minX <= bounds.minX && view.maxX >= bounds.maxX, 'x range not framed');
    assert.ok(view.minY <= bounds.minY && view.maxY >= bounds.maxY, 'y range not framed');
  });

  it('never magnifies past 100% for a single small bubble', () => {
    const camera = fitCamera(boardBounds([createBubble({ x: 0, y: 0 })]), viewport, limits);
    assert.ok(camera.zoom <= 1, `zoom should not exceed 1, got ${camera.zoom}`);
  });

  it('falls back to a neutral camera for an empty board or zero viewport', () => {
    assert.deepEqual(fitCamera(null, viewport, limits), { x: 0, y: 0, zoom: 1 });
    assert.deepEqual(fitCamera(null, { width: 0, height: 0 }, limits), { x: 0, y: 0, zoom: 1 });
  });
});

describe('layer transform and grid', () => {
  it('centres the camera point in the viewport and scales by zoom', () => {
    const transform = layerTransform({ x: 10, y: 20, zoom: 2 }, viewport);
    assert.match(transform, /translate\(500px, 400px\)/);
    assert.match(transform, /scale\(2\)/);
    assert.match(transform, /translate\(-10px, -20px\)/);
  });

  it('scales the grid with the camera so it does not shimmer', () => {
    const near = gridStyle({ x: 0, y: 0, zoom: 1 }, viewport, 48);
    const far = gridStyle({ x: 0, y: 0, zoom: 0.25 }, viewport, 48);

    assert.equal(near.backgroundSize, '48px 48px');
    assert.equal(far.backgroundSize, '12px 12px');
  });
});

describe('viewport culling', () => {
  it('mounts only the bubbles the viewport can see', () => {
    const board = normalizeBoard({
      camera: { x: 0, y: 0, zoom: 1 },
      objects: [
        { id: 'near', x: 0, y: 0 },
        { id: 'edge', x: 620, y: 0 },
        { id: 'far', x: 90_000, y: 90_000 },
      ],
    });

    const view = viewportBounds(board.camera, viewport.width, viewport.height);
    const ids = visibleBubbles(board, view).map((bubble) => bubble.id);

    assert.deepEqual(ids, ['near', 'edge']);
  });

  it('brings a far bubble into view once the camera pans to it', () => {
    const board = normalizeBoard({ objects: [{ id: 'far', x: 90_000, y: 90_000 }] });

    const atOrigin = visibleBubbles(board, viewportBounds({ x: 0, y: 0, zoom: 1 }, 1000, 800));
    assert.deepEqual(atOrigin, []);

    const panned = boardReducer(
      { board, selectedId: null, lod: 'full' },
      { type: 'camera', x: 90_000, y: 90_000, zoom: 1 },
    );
    const seen = visibleBubbles(
      panned.board,
      viewportBounds(panned.board.camera, viewport.width, viewport.height),
    );
    assert.deepEqual(seen.map((bubble) => bubble.id), ['far']);
  });
});
