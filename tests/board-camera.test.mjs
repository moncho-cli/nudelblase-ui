/**
 * Camera proofs: zoom about the cursor, zoom-to-fit, and the culling maths that
 * keeps a huge board cheap.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { boardBounds } from '../app/src/board/geometry.ts';
import { fitCamera, gridStyle, layerTransform, zoomAbout, zoomBy } from '../app/src/board/camera.ts';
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
