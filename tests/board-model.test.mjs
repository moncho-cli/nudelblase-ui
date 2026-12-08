/**
 * Model, geometry and reducer proofs for the Bubble document.
 *
 * These import the real `app/src/board/*.ts` modules — Node 22 strips the types
 * itself — so the test exercises what actually ships rather than a copy of it.
 */
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { describe, it } from 'node:test';

/**
 * The whole stylesheet, as one string.
 *
 * The CSS is split across `app/src/styles/*.css` along its responsibilities, and the
 * entry point is only an import list — so a rule has to be looked up by what it says,
 * never by which file it happens to be in. Concatenating here is what keeps a rule free
 * to move between parts without a test having to move with it.
 */
async function readStyles() {
  const dir = 'app/src/styles';
  const names = (await readdir(dir)).filter((name) => name.endsWith('.css')).sort();
  const parts = await Promise.all(names.map((name) => readFile(`${dir}/${name}`, 'utf8')));
  return parts.join('\n');
}

import {
  DEFAULT_PROTOCOL_CONFIG,
  LOD_COMPACT_ZOOM,
  LOD_DOT_ZOOM,
  ZOOM_MAX,
  ZOOM_MIN,
  clamp,
  drawableKind,
  inferAssetKind,
  lodFor,
  readableScale,
} from '../app/src/board/model.ts';
import {
  ASSET_ASPECT_BY_KIND,
  ASSET_PANEL_SIZE,
  ASSET_PANEL_GAP,
  CARD_PAD,
  LOOSE_TILE,
  MAX_ASSET_ASPECT,
  MIN_ASSET_ASPECT,
  MIN_CARD_WIDTH,
  MIN_RADIUS,
  RING_TILE,
  aspectBox,
  assetAspect,
  clampAspect,
  assetPanelAnchor,
  assetSlot,
  bubbleAt,
  bubbleDiameter,
  bubbleRadius,
  cardFootprint,
  cardHeightFor,
  cardWidthFor,
  freeArc,
  overlaps,
  radiusForTile,
  tileSizeFor,
  widestTile,
  ringAngle,
  ringRadius,
  boardToScreen,
  boardBounds,
  bubbleBounds,
  isVisible,
  screenToBoard,
  viewportBounds,
} from '../app/src/board/geometry.ts';
import {
  createAsset,
  createBubble,
  emptyBoard,
  normalizeBoard,
} from '../app/src/board/factory.ts';
import { mergeAgentReply, mergeAssets, mergeMessages } from '../app/src/board/merge.ts';
import { boardReducer, bubbleTabs, visibleLooseAssets } from '../app/src/board/store.ts';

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
  it('keeps every icon off the card, at every count, for the real bubble', () => {
    // The rule this pins is the one that was broken: an icon's tile must never be drawn
    // over the conversation card. The case that failed was **two** assets, where the old
    // code placed them opposite each other — one straight under the card — and the old
    // test asserted that behaviour and started its invariant loop at three.
    //
    // It is checked against the *real* board: width 320 is what the document holds, and
    // the arc is measured from the card's own footprint rather than assumed.
    const width = 320;
    for (let n = 0; n <= 40; n++) {
      const radius = bubbleRadius(n, width);
      const cardWidth = cardWidthFor(width, radius);
      const cardHeight = cardHeightFor(radius);
      const card = cardFootprint(cardWidth, cardHeight);
      const arc = freeArc(radius, cardWidth, cardHeight);

      for (let i = 0; i < n; i++) {
        const slot = assetSlot(i, n, arc, radius);
        assert.ok(
          !overlaps(slot, card),
          `asset ${i} of ${n} at ${slot.angle.toFixed(1)}° is drawn over the card`,
        );
      }
    }
  });

  it('spreads the assets symmetrically about the arc, never on its ends', () => {
    // An inset distribution — `(i + 1) / (n + 1)` of the arc — is what makes the layout
    // symmetric at every count and keeps the outermost icons off the arc's own ends,
    // which are the angles nearest the card. Both properties are asserted, not implied.
    const arc = { start: 100, span: 200 };

    assert.equal(ringAngle(0, 1, arc), 200, 'one icon sits at the middle of the arc');
    assert.ok(Math.abs(ringAngle(0, 2, arc) - (100 + 200 / 3)) < 1e-9, 'two are inset a third in');
    assert.ok(Math.abs(ringAngle(1, 2, arc) - (100 + 400 / 3)) < 1e-9);

    const midpoint = arc.start + arc.span / 2;
    for (let n = 1; n <= 20; n++) {
      for (let i = 0; i < n; i++) {
        const angle = ringAngle(i, n, arc);
        // Symmetry: the icons mirror about the arc's midpoint.
        const mirrored = ringAngle(n - 1 - i, n, arc);
        assert.ok(
          Math.abs(angle - midpoint + (mirrored - midpoint)) < 1e-9,
          `${i} of ${n} is not mirrored`,
        );
        // And never at the very ends, which are the angles nearest the card.
        assert.ok(angle > arc.start, `${i} of ${n} sits on the arc's start`);
        assert.ok(angle < arc.start + arc.span, `${i} of ${n} sits on the arc's end`);
      }
    }
  });

  it('anchors the card by its bottom-right corner at the centre', () => {
    // The whole point of the layout: the card hangs up and left of the centre, so the
    // circle's up-left quadrant is what the transcript gets. Its far corner is then
    // `hypot(width, height)` from the centre, which is the diagonal that has to fit.
    const radius = bubbleRadius(0, 320);
    const cardWidth = cardWidthFor(320, radius);
    const cardHeight = cardHeightFor(radius);
    const card = cardFootprint(cardWidth, cardHeight);

    assert.equal(card.right, 0, 'the card’s right edge is on the centre');
    assert.equal(card.bottom, 0, 'and so is its bottom');
    assert.equal(card.left, -cardWidth, 'it grows left by its width');
    assert.equal(card.top, -cardHeight, 'and up by its height');

    // The far corner is the one that must stay inside the rim, and this is the margin
    // the card ratios and CARD_PAD exist to keep.
    const reach = Math.hypot(card.left, card.top);
    assert.ok(reach < radius, `the far corner reaches ${reach.toFixed(0)} of ${radius}`);

    // And it is genuinely more room than the old top-left anchor gave: the card now
    // fills its quadrant rather than a fifth of the circle.
    assert.ok(cardWidth > radius * 0.5, 'the card is over half the radius wide');
    assert.ok(cardHeight > radius * 0.5, 'and over half the radius tall');
  });

  it('grows the ring and the circle for a scaled tile, never letting it escape the rim', () => {
    // A 4x widget is four times the tile, so the ring has to make four times the room and
    // the circle has to be big enough that its *corner* still clears the dashed edge. The
    // second half is the failure that shows: a widget poking out of the circle that is
    // supposed to contain it.
    const width = 320;
    for (const scale of [1, 2, 4]) {
      const tile = tileSizeFor(scale);
      for (let n = 1; n <= 12; n++) {
        const radius = bubbleRadius(n, width, tile);
        const arc = freeArc(radius, cardWidthFor(width, radius), cardHeightFor(radius), tile);

        for (let i = 0; i < n; i++) {
          const slot = assetSlot(i, n, arc, radius);
          const corner = Math.hypot(slot.x, slot.y) + (tile / 2) * Math.SQRT2;
          assert.ok(
            corner <= radius,
            `${scale}x, ${i} of ${n}: the tile corner reaches ${corner.toFixed(0)} of ${radius}`,
          );
        }
      }
    }

    // The three sizes are genuinely different, and a bigger one needs a bigger circle —
    // otherwise the "grows for what it holds" rule has quietly stopped applying to scale.
    assert.equal(tileSizeFor(1), RING_TILE);
    assert.equal(tileSizeFor(4), RING_TILE * 4);
    assert.ok(bubbleRadius(4, width, tileSizeFor(4)) > bubbleRadius(4, width, tileSizeFor(1)));

    // `widestTile` is the conservative answer: one big asset widens the ring for all of
    // them, which is what keeps the layout from overlapping.
    assert.equal(widestTile([1, 4, 1]), RING_TILE * 4);
    assert.equal(widestTile([]), RING_TILE, 'a ring of nothing is a ring of unit tiles');
    // An absent or nonsense scale is 1, so a document that never heard of `scale` lays out
    // exactly as it did before the field existed.
    assert.equal(widestTile([undefined, 0, 7]), RING_TILE);
  });

  it('lets a recorded media type decide the kind, whatever the URI looks like', () => {
    // The bug this pins, and it was live in the board's own data: a dropped file is stored
    // behind an opaque `/api/content/<id>` URI with no extension at all, so an asset whose
    // bytes the producer described as `text/markdown` was classified from the *filename*
    // that said nothing — and became a generic `file`. A view that could have shown the
    // document instead showed an icon.
    //
    // The media type is what the producer said the bytes are; an extension is a guess
    // about bytes nobody described. So the media type is consulted first.
    assert.equal(inferAssetKind('/api/content/ast_2afefa80', 'text/plain'), 'text');
    assert.equal(inferAssetKind('/api/content/ast_a9d7dbc1', 'text/plain'), 'text');
    assert.equal(inferAssetKind('/api/content/ast_x', 'text/markdown'), 'text');
    assert.equal(inferAssetKind('/api/content/ast_x', 'application/json'), 'text');
    assert.equal(inferAssetKind('/api/content/ast_x', 'application/x-yaml'), 'text');

    // A browser sends the charset with the type, and `text/html` must still be a *frame*
    // rather than text on show — the parameter handling is what makes both of those true
    // at once.
    assert.equal(inferAssetKind('/api/content/ast_x', 'text/plain; charset=utf-8'), 'text');
    assert.equal(inferAssetKind('/api/content/ast_x', 'text/html; charset=utf-8'), 'iframe');

    // The audio-visual kinds keep working, and a type we know is not viewable stays a
    // `file` rather than falling through to a filename that might claim otherwise.
    assert.equal(inferAssetKind('/api/content/ast_x', 'image/png'), 'image');
    assert.equal(inferAssetKind('/api/content/ast_x', 'video/mp4'), 'video');
    assert.equal(inferAssetKind('/api/content/ast_x', 'audio/mpeg'), 'audio');
    assert.equal(inferAssetKind('/pictures/cat.png', 'application/pdf'), 'file');

    // With no media type the extension is all there is, so it still decides — including
    // `.markdown`, which the old list missed.
    assert.equal(inferAssetKind('/notes/readme.md'), 'text');
    assert.equal(inferAssetKind('/notes/readme.markdown'), 'text');
    assert.equal(inferAssetKind('/pictures/cat.png'), 'image');
    assert.equal(inferAssetKind('/api/content/ast_x'), 'file');
  });

  it('makes room for a scaled tile, on the ring and inside the rim', () => {
    // The whole point of discrete scales: the layout can *solve* for three known sizes where
    // a free size would be a packing problem. The two ways it can fail are an icon drawn
    // over the card and a tile poking out of the dashed rim, so both are checked per
    // scenario — at 1x, 2x and 4x, and mixed within one Bubble.
    const width = 320;
    const scenarios = [
      [1],
      [4],
      [1, 1],
      [4, 1],
      [4, 1, 1, 1],
      [4, 2, 1, 1, 2, 1],
      [1, 1, 2, 2, 4, 1, 2, 1],
    ];

    for (const scales of scenarios) {
      const count = scales.length;
      const maxTile = widestTile(scales);
      const radius = bubbleRadius(count, width, maxTile);
      const cardWidth = cardWidthFor(width, radius);
      const cardHeight = cardHeightFor(radius);
      const card = cardFootprint(cardWidth, cardHeight);
      const arc = freeArc(radius, cardWidth, cardHeight, maxTile);

      for (let i = 0; i < count; i += 1) {
        const slot = assetSlot(i, count, arc, radius);
        const tile = tileSizeFor(scales[i]);
        const where = `${count} assets at [${scales.join(',')}]x, tile ${i}`;

        assert.ok(!overlaps(slot, card, tile / 2), `${where}: drawn over the card`);

        const reach = Math.hypot(slot.x, slot.y) + (tile / 2) * Math.SQRT2;
        assert.ok(reach < radius, `${where}: reaches ${reach.toFixed(0)} of ${radius}`);
      }
    }

    // A bigger tile must widen the circle, or the room came from somewhere it did not.
    assert.ok(
      bubbleRadius(4, width, tileSizeFor(4)) > bubbleRadius(4, width, tileSizeFor(1)),
      'a 4x tile needs a wider ring than a 1x one',
    );
    // And a single 4x tile needs room even with nothing to space it from.
    assert.ok(
      bubbleRadius(1, width, tileSizeFor(4)) >= radiusForTile(tileSizeFor(4)),
      'one big tile still fits inside the rim',
    );
  });

  it('stores a scale only when it is not the default', () => {
    // `1` is written as *absent*, so an asset that was never resized carries no key saying
    // so — and a document written before scales existed is indistinguishable from one at
    // the default, which is what keeps this from being a migration.
    const empty = { board: normalizeBoard(undefined), selectedId: null, lod: 'full' };
    const start = boardReducer(empty, { type: 'addBubble', input: { x: 0, y: 0 }, id: 'b1' });
    let state = boardReducer(start, {
      type: 'addAsset',
      id: 'b1',
      input: { uri: '/api/content/one', label: 'one.png' },
    });
    const id = state.board.objects[0].assets[0].id;
    assert.equal('scale' in state.board.objects[0].assets[0], false, 'no scale until asked');

    state = boardReducer(state, { type: 'scaleAsset', id: 'b1', assetId: id, scale: 4 });
    assert.equal(state.board.objects[0].assets[0].scale, 4);

    // Scaling back to 1 removes the key again rather than writing `scale: 1`.
    state = boardReducer(state, { type: 'scaleAsset', id: 'b1', assetId: id, scale: 1 });
    assert.equal('scale' in state.board.objects[0].assets[0], false, 'and the key goes again');

    // An unknown scale normalises to 1 rather than being stored as a size nothing can draw.
    state = boardReducer(state, { type: 'scaleAsset', id: 'b1', assetId: id, scale: 7 });
    assert.equal('scale' in state.board.objects[0].assets[0], false, '7 is not a scale this view has');

    // Setting the size it already is changes nothing, so the board does not re-render.
    const before = boardReducer(state, { type: 'scaleAsset', id: 'b1', assetId: id, scale: 2 });
    assert.equal(boardReducer(before, { type: 'scaleAsset', id: 'b1', assetId: id, scale: 2 }), before);
  });

  it('anchors the asset panel to the left of its own asset, one gap from the tile edge', () => {
    // Two bugs are pinned here. First, the panel was pinned to the circle's *bounding box* —
    // `left: 8px; bottom: 8px` — so it landed at the bottom-left of the box, outside the
    // dashed rim and diagonally opposite the icon it described. It has to follow its own
    // slot. Second, the side is **fixed to the left**, mirroring the conversation's config
    // panel on the card's right (`app/src/styles/toolbar.css`): the two panels of one Bubble
    // read as a pair of wings, rather than each picking a direction from its own angle.
    const width = 320;
    for (let n = 1; n <= 12; n++) {
      const radius = bubbleRadius(n, width);
      const arc = freeArc(radius, cardWidthFor(width, radius), cardHeightFor(radius));

      for (let i = 0; i < n; i++) {
        const slot = assetSlot(i, n, arc, radius);
        const anchor = assetPanelAnchor(slot);

        // Left of the slot, and level with it: the vertical centre does not move, so the
        // panel sits beside the tile rather than above or below it.
        assert.ok(anchor.x < slot.x, `${i} of ${n}: the panel is not to the left`);
        assert.equal(anchor.y, slot.y, `${i} of ${n}: the panel is not level with its tile`);

        // One gap clear of the tile's own edge, whatever the tile's size.
        const expected = slot.x - (RING_TILE / 2 + ASSET_PANEL_GAP + ASSET_PANEL_SIZE.width / 2);
        assert.ok(Math.abs(anchor.x - expected) < 1e-9, `${i} of ${n}: wrong distance from the edge`);
      }
    }
  });

  it('keeps the panel off the tile it describes, however big that tile is', () => {
    // The bug a screenshot found: the anchor knew nothing about the tile. At 4x the tile is
    // `4 · RING_TILE` — 296px, wider than the panel itself — so an anchor measured from the
    // slot's *centre* landed inside the tile and the panel covered the document it described.
    // Measuring from the tile's **edge** makes the clearance hold at every scale.
    const width = 320;
    for (let n = 1; n <= 8; n++) {
      for (const scale of [1, 2, 4]) {
        const side = tileSizeFor(scale);
        const radius = bubbleRadius(n, width, side);
        const arc = freeArc(radius, cardWidthFor(width, radius), cardHeightFor(radius), side);

        for (let i = 0; i < n; i++) {
          const slot = assetSlot(i, n, arc, radius);
          const anchor = assetPanelAnchor(slot, side);

          // The tile's right edge and the panel's left edge, with the gap between them.
          const tileLeft = slot.x - side / 2;
          const panelRight = anchor.x + ASSET_PANEL_SIZE.width / 2;
          assert.ok(
            panelRight <= tileLeft,
            `${i} of ${n} at ${scale}x: the panel overlaps its tile ` +
              `(panel right ${panelRight.toFixed(0)}, tile left ${tileLeft.toFixed(0)})`,
          );
          assert.ok(
            Math.abs(tileLeft - panelRight - ASSET_PANEL_GAP) < 1e-9,
            `${i} of ${n} at ${scale}x: the gap is not the one asked for`,
          );
        }
      }
    }
  });

  it('keeps the card’s far corner inside the rim at every size', () => {
    // The constraint the whole layout rests on: the card's far corner is `hypot(w, h)`
    // from the centre and must stay inside the circle. It is checked across widths and
    // asset counts because `bubbleRadius` moves with both — the ratio is fixed, but a
    // busy ring or a wide card changes the radius the ratio is taken of.
    for (const width of [200, 260, 320, 380, 420, 600]) {
      for (const count of [0, 1, 3, 12, 40]) {
        const radius = bubbleRadius(count, width);
        const cardWidth = cardWidthFor(width, radius);
        const cardHeight = cardHeightFor(radius);
        const card = cardFootprint(cardWidth, cardHeight);
        const reach = Math.hypot(card.left, card.top);

        assert.ok(
          reach < radius,
          `width ${width}, ${count} assets: the far corner reaches ${reach.toFixed(1)} of ${radius}`,
        );
        assert.ok(
          reach <= radius - CARD_PAD + 1,
          `width ${width}, ${count} assets: only ${(radius - reach).toFixed(1)}px of air at the corner`,
        );
      }
    }
  });

  it('gives the card the width the Bubble asked for, not a fraction of it', () => {
    // The bug this pins: the old floor was `cardWidthFor(...) * 2`, which measured the
    // card against a radius derived from itself. The card was clamped to a fraction of a
    // circle that had been sized for a *different* card, so a Bubble asking for 320 got
    // 144 — the requested width was unreachable by construction.
    for (const width of [200, 240, 320, 380, 420]) {
      const radius = bubbleRadius(0, width);
      assert.equal(
        cardWidthFor(width, radius),
        width,
        `a Bubble asking for ${width} should get ${width}`,
      );
    }
  });

  it('measures the free arc from the card, so a wider card leaves less room', () => {
    // The arc is derived, not assumed: a card that takes more of the circle leaves a
    // narrower ring. A hard-coded arc is a guess about the card's size, and the card it
    // gets wrong is the one it is looking at.
    const radius = bubbleRadius(4, 320);
    const narrow = freeArc(radius, 160, 160);
    const wide = freeArc(radius, 240, 200);

    assert.ok(narrow.span > 0, 'a small card leaves somewhere to put things');
    assert.ok(wide.span < narrow.span, 'a bigger card leaves a narrower arc');
  });

  it('puts every icon inside the circle, at the ring radius', () => {
    // "Inside the circle" is the property the angular placement exists to guarantee, so
    // it is checked against the rim itself: an icon's furthest corner, at the ring radius
    // the geometry chose, must clear the dashed edge.
    for (let n = 1; n <= 40; n++) {
      const radius = bubbleRadius(n, 320);
      const arc = freeArc(radius, cardWidthFor(320, radius), cardHeightFor(radius));
      for (let i = 0; i < n; i++) {
        const slot = assetSlot(i, n, arc, radius);
        // The icon is a square tile centred on the slot, so its furthest corner is half
        // a *diagonal* from that centre.
        const reach = Math.hypot(slot.x, slot.y) + (RING_TILE / 2) * Math.SQRT2;
        assert.ok(reach < radius, `asset ${i} of ${n} reaches ${reach.toFixed(1)} of ${radius}`);
      }
    }
  });

  it('grows the ring for more icons, and the circle with it', () => {
    // The spacing is what costs: neighbours are one angular step apart, and the room
    // between them along the arc is that step times the radius. So a busier ring needs a
    // bigger radius — and one asset or none needs no ring at all.
    const arc = { start: 50, span: 260 };
    assert.equal(ringRadius(0, arc), 0, 'no icons, no ring');
    assert.equal(ringRadius(1, arc), 0, 'a lone icon is placed, not spaced');
    assert.ok(ringRadius(3, arc) > 0);
    for (let n = 3; n < 30; n++) {
      assert.ok(ringRadius(n + 1, arc) > ringRadius(n, arc), `ring ${n + 1} did not grow`);
    }

    // The circle answers the largest demand: the ring, the card, or the floor. A narrow
    // card asks for less than the floor, so the floor decides; a wide one asks for more.
    assert.ok(bubbleRadius(0, 100) >= MIN_RADIUS, 'the floor holds when nothing asks');
    assert.ok(bubbleRadius(0, 380) > MIN_RADIUS, 'a wide card pulls it out by itself');
    assert.ok(bubbleRadius(30, 100) > MIN_RADIUS, 'so does a busy ring');
    assert.equal(
      bubbleDiameter(0, 100),
      Math.round(bubbleRadius(0, 100) * 2),
      'and the diameter is twice the radius',
    );
  });

  it('grows the circle as assets arrive, without ever shrinking it', () => {
    // The size of a Bubble is a fact about how many assets it holds: this is what
    // makes "a bubble with more assets is bigger" true. It grows in steps, and it
    // never shrinks below the base the conversation needs.
    const base = bubbleDiameter(0);
    assert.ok(base >= MIN_RADIUS * 2, 'an empty Bubble is at least the base circle');
    assert.ok(bubbleDiameter(1) >= base);
    assert.ok(bubbleDiameter(20) > bubbleDiameter(4), 'a busier Bubble is a bigger circle');

    // Monotonic: no count is smaller than a smaller count, so adding an asset never
    // pulls a Bubble in.
    for (let n = 0; n < 30; n++) {
      assert.ok(bubbleDiameter(n + 1) >= bubbleDiameter(n), `count ${n + 1} shrank the circle`);
    }
  });

  it('bounds a Bubble by its circle, since the assets are inside it', () => {
    const bubble = createBubble({ x: 100, y: 50 });
    const empty = bubbleBounds(bubble);
    // The circle is sized from the card the Bubble carries, so the expected radius is
    // the geometry's answer for *this* card width rather than for the bare floor. It is
    // the unrounded radius: `bubbleBounds` uses `bubbleRadius` directly, and the diameter
    // is rounded for CSS, so comparing against it would be a half-pixel lie.
    const radius = bubbleRadius(0, bubble.width);

    assert.equal(empty.maxX - empty.minX, empty.maxY - empty.minY, 'the bounds are round');
    assert.equal(empty.maxX, 100 + radius);
    assert.equal(empty.minX, 100 - radius);

    // The card asks for 320px of quadrant, so the icons have to want more than that
    // before the circle widens: six quadrants'-worth of tiles does it, a handful does
    // not. That is the rule — whichever of the two asks for more wins.
    bubble.assets = Array.from({ length: 60 }, (_, n) => createAsset({ uri: `a${n}.png` }));
    const full = bubbleBounds(bubble);
    assert.ok(
      full.maxX - full.minX > empty.maxX - empty.minX,
      'a Bubble whose icons outgrow the card is a bigger circle',
    );
    assert.equal(
      full.maxX - full.minX,
      full.maxY - full.minY,
      'and it is still round, so nothing hangs outside it',
    );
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

  it('reports board bounds that contain the card and its assets, and null when empty', () => {
    assert.equal(boardBounds([]), null);

    const bubble = createBubble({ x: 0, y: 0 });
    const empty = boardBounds([bubble]);
    assert.ok(empty);

    // The circle is the whole extent, and it is the same either side of centre. Unrounded,
    // for the same reason as above.
    const radius = bubbleRadius(0, bubble.width);
    assert.equal(empty.minX, -radius, 'the circle spans its radius either side of centre');
    assert.equal(empty.maxX, radius);

    bubble.assets = [createAsset({ uri: 'a.png' })];
    const withAsset = boardBounds([bubble]);
    assert.ok(withAsset);
    assert.ok(
      withAsset.maxX - withAsset.minX >= empty.maxX - empty.minX,
      'assets live inside the circle, so they never shrink it and cannot hang outside it',
    );
  });

  it('anchors the panel beside the card, not across it', async () => {
    // The panel is placed entirely in CSS, anchored to the card rather than to the
    // Bubble: for a child of the card `left: 100%` is the card's right edge and
    // `top: 50%` its vertical middle, so no JS has to know the card's size. The
    // proof therefore reads the rule that actually ships.
    const css = await readStyles();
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

  it('makes the conversation title bar the grab surface, inverted on hover', async () => {
    // The Bubble is dragged by its title bar, and the whole bar is the target. The
    // gesture therefore has to sit on the element that carries the title rather than
    // on a strip beside it, or the surface the user is told to grab would not answer.
    // Both facts are read off what ships: the node that wires the handler, and the
    // rules that draw and light the surface.
    const view = await readFile('app/src/board/BubbleView.tsx', 'utf8');
    const head = /<header\s+className="bubble__head"[\s\S]*?\n\s*>/.exec(view)?.[0] ?? '';

    assert.ok(head, 'the title bar must be a .bubble__head header');
    assert.match(head, /handlers\.dragStart\(bubble\.id, event\)/, 'dragging the title starts a bubble drag');
    assert.match(head, /handlers\.select\(bubble\.id\)/, 'and still selects, so clicking the title keeps working');
    assert.doesNotMatch(view, /bubble__drag-handle/, 'the old separate strip must be gone, not left beside the bar');

    const css = await readStyles();
    const bar = css.match(/\.bubble__head \{([^}]*)\}/)?.[1] ?? '';

    assert.ok(bar, 'the .bubble__head rule must exist');
    assert.match(bar, /cursor:\s*grab/, 'the user must see the bar can be grabbed');
    // A wider surface is the point: the bar reaches the card's own edges rather than
    // sitting inside them as a title-sized box, so the target is forgiving.
    assert.match(bar, /margin:\s*-12px -14px 0/, 'the bar spans the card, cancelling its padding');

    assert.match(css, /\.bubble__head:active \{[^}]*cursor:\s*grabbing/, 'a firm grip while the drag is held');
    assert.match(
      css,
      /\.bubble__head:hover,\s*\.bubble__head:active \{\s*background:\s*var\(--bubble-tint\)/,
      'hover and the press both invert the colours',
    );
    // Inverted means the text flips with the background, or the title becomes
    // tint-on-tint and vanishes exactly while the user is aiming at it.
    assert.match(
      css,
      /\.bubble__head:hover \.bubble__title[\s\S]{0,220}color:\s*var\(--board-bg\)/,
      'the title follows the inversion',
    );
  });

  it('makes the asset body its own grab surface, separate from the Bubble', async () => {
    // The title bar moves the whole Bubble; an asset has to move on its own so it can
    // be dragged out of the circle, and the two surfaces must not be confused for one
    // another. The asset's handler stops the event before it reaches the Bubble, so
    // the tile answers the pointer alone — and it wears the grab cursor to say so,
    // while the remove button, a click rather than a drag, keeps the pointer.
    const view = await readFile('app/src/board/AssetView.tsx', 'utf8');
    // The stop and the two calls it guards, in that order, with the explanatory
    // comment between them allowed for.
    const node =
      /onPointerDown=\{\(event\) => \{[\s\S]{0,400}?event\.stopPropagation\(\);[\s\S]{0,200}?handlers\.select\(bubble\.id, asset\.id\);[\s\S]{0,120}?handlers\.dragStart\(bubble\.id, asset\.id, event\);/ .exec(
        view,
      )?.[0] ?? '';

    assert.ok(node, 'the asset body must start its drag without reaching the Bubble');

    const css = await readStyles();
    // Anchored to the line start: `.bubble__slot > .asset` also ends in `.asset {`, and an
    // unanchored match would read that rule's body instead of the tile's own.
    const rule = css.match(/\n\.asset \{([^}]*)\}/)?.[1] ?? '';

    assert.ok(rule, 'the .asset rule must exist');
    assert.match(rule, /cursor:\s*grab/, 'the asset must show it can be grabbed');
    assert.match(css, /\.asset:active \{[^}]*cursor:\s*grabbing/, 'a firm grip while it is dragged');
    // Read the rule's own block rather than a window after its selector: the block is
    // what the browser applies, and a comment added to it must not break the proof.
    const remove = css.match(/\n\.asset__remove \{([^}]*)\}/)?.[1] ?? '';
    assert.ok(remove, 'the .asset__remove rule must exist');
    assert.match(remove, /cursor:\s*pointer/, 'the remove button stays a click, not a drag');

    // The cross must sit inside its own tile. At a negative offset it straddled the
    // tile's corner and overlapped the neighbour in the grid, so the cross nearest a
    // tile belonged to the tile before it and removed the wrong asset.
    assert.match(remove, /top:\s*\d/, 'the remove button sits inside the tile, not over its corner');
    assert.doesNotMatch(remove, /top:\s*-\d/, 'and never overhangs the tile above it');
  });

  it('shows a text asset as its contents instead of an icon, once it is big enough to read', async () => {
    // A document is the one kind whose *name* is not its content, so its bytes are
    // fetched and rendered in place. Two things are asserted: that the widget is what a
    // text asset renders, and that it is only rendered — and so only fetched — once the
    // tile is big enough to read it, since a ring mounts assets at every zoom level.
    const view = await readFile('app/src/board/AssetView.tsx', 'utf8');
    assert.match(view, /<TextWidget url=\{url\} active=\{roomToRead\}/, 'a text asset renders the widget');
    // Readable is "a text tile that is big enough", not "any big tile": only a text tile is
    // marked `data-readable`, which is what makes it fill its slot and scroll its own contents
    // rather than draw a small card. An image at 4x is still an image.
    assert.match(view, /roomToRead = drawAs === 'text' && scale >= 2/, 'fetched only once the tile is readable');

    const widget = await readFile('app/src/board/TextWidget.tsx', 'utf8');
    assert.match(widget, /if \(!active\) return;/, 'no fetch until it is worth fetching');
    // Bytes the board already holds are shown rather than fetched again — the path a peeked
    // agent asset takes, and what lets a reload draw from the store instead of asking the peer.
    assert.match(widget, /if \(blob\) \{/, 'bytes in hand are rendered, not re-fetched');

    // Nothing on the render path may build HTML: a parse tree walked into elements is what
    // makes text from another peer safe by construction. The clone walks it, which is why
    // both readers now share one renderer (`app/src/board/Markdown.tsx`).
    const renderer = await readFile('app/src/board/Markdown.tsx', 'utf8');
    assert.doesNotMatch(renderer, /dangerouslySetInnerHTML/, 'never injects markup');
    assert.match(renderer, /parseMarkdown\(/, 'renders a parsed tree');

    // An image is drawn rather than described, and fills its tile at whatever scale the
    // ring made room for.
    assert.match(view, /drawAs === 'image'/, 'an image is drawn inline');
    const css = await readStyles();
    assert.match(css, /\.asset__body img/, 'an image is sized by its tile, not a constant');
    // The body reads its size from `--tile`, which the geometry sets per asset, so one
    // rule covers 1x, 2x and 4x without this file knowing which scales exist.
    const body = css.match(/\n\.asset__body \{([^}]*)\}/)?.[1] ?? '';
    assert.match(body, /var\(--tile/, 'the tile sizes itself from the slot');
  });
});

describe('board chrome', () => {
  it('keeps the board unselectable but leaves text fields selectable', async () => {
    // Dragging the board pans the camera. If the browser were allowed to select text
    // as the pointer swept, a pan would smear a highlight through every Bubble's
    // transcript instead. The rule ships in CSS, so the proof reads what ships; the
    // composer and the toolbar inputs must opt back in or they cannot be edited.
    const css = await readStyles();

    const body = css.match(/\nbody \{([^}]*)\}/)?.[1] ?? '';
    assert.ok(body, 'the body rule must exist');
    assert.match(body, /user-select:\s*none/, 'the board must not select text on drag');
    assert.match(body, /-webkit-user-select:\s*none/, 'and not on WebKit either');

    const fields = css.match(/\ninput,\s*\ntextarea \{([^}]*)\}/)?.[1] ?? '';
    assert.ok(fields, 'there must be a rule re-enabling selection in text fields');
    assert.match(fields, /user-select:\s*text/, 'text fields must stay selectable');
    assert.match(fields, /-webkit-user-select:\s*text/, 'and on WebKit either');
  });

  it('lays the assets out on a ring inside the circle, clear of the card', async () => {
    // An asset is a placed slot now, not a grid item. Its angle comes from the geometry
    // and the circle is sized to hold the ring, so no icon is ever drawn under the card
    // or past the dashed rim — the failure the old grid cells had by construction.
    const view = await readFile('app/src/board/BubbleView.tsx', 'utf8');

    // The ring is the placement: the renderer takes each icon's slot from the geometry
    // rather than laying them out in a flow of its own, so the ring drawn and the ring
    // reasoned about cannot drift apart.
    assert.match(view, /assetSlot\(index, count, arc, radius\)/, 'each icon is placed from its angle');
    assert.match(
      view,
      /bubbleRadius\(count, bubble\.width, maxTile\)/,
      'the circle is sized from the ring, the card, and the widest tile',
    );
    assert.match(view, /widestTile\(bubble\.assets\.map\(tileScale\)\)/, 'it solves for the biggest tile');
    assert.match(view, /bubble__slot/, 'each icon sits in its own placed slot');
    // The card is pinned by its *bottom-right* corner to the circle's centre, which is the
    // anchor the whole layout rests on.
    assert.match(view, /right: '50%'/, 'the card’s right edge is on the centre');
    assert.match(view, /bottom: '50%'/, 'and so is its bottom');
    assert.match(view, /cardFootprint|cardHeightFor\(radius\)/, 'sized by the geometry');

    const css = await readStyles();
    // The slot is absolutely positioned, which is what makes the angle decisive: in any
    // flow, `left`/`top` from the geometry would be ignored.
    const slot = css.match(/\n\.bubble__slot \{([^}]*)\}/)?.[1] ?? '';
    assert.ok(slot, 'the .bubble__slot rule must exist');
    assert.match(slot, /position:\s*absolute/, 'a slot is placed, not laid out');
    // The card is the first block child of the inner box, so it lands at the top-left on
    // its own; the point of the assertion is that the *slot* is the placed one, and that
    // the card keeps its own inset rather than being pulled around by the ring.
    assert.match(
      css,
      /\.bubble__inner > \.bubble__card \{[^}]*box-sizing:\s*border-box/,
      'the card keeps its own box',
    );

    // The Bubble is a dotted circle, not a filled panel: the rim is round and
    // dashed, and the board shows through it. What the user reads is the square
    // conversation card inside, so the card must not be round.
    const rim = css.match(/\n\.bubble__ring \{([^}]*)\}/)?.[1] ?? '';
    assert.ok(rim, 'the .bubble__ring rule must exist');
    assert.match(rim, /border-radius:\s*50%/, 'the rim is a circle');
    assert.match(rim, /border:\s*1px dashed/, 'and it is dotted, not a solid edge');

    const card = css.match(/\n\.bubble__card \{([^}]*)\}/)?.[1] ?? '';
    assert.ok(card, 'the .bubble__card rule must exist');
    assert.doesNotMatch(card, /border-radius:\s*50%/, 'the conversation is a square, not a disc');
  });

  it('shows the selected asset panel with a working download and honest placeholders', async () => {
    // The asset gets the same treatment the Bubble does: a panel for the selected one
    // only. Its placeholders must be *disabled* rather than merely empty — a live
    // input that discards the edit tells the user their change was saved when it was
    // not — and the download must be a real navigation, since that is the one thing
    // an asset can actually do to itself today.
    const panel = await readFile('app/src/board/AssetToolbar.tsx', 'utf8');

    assert.match(panel, /disabled/, 'the not-yet-built fields are disabled, not live');
    assert.match(panel, /placeholder="soon"/, 'and they say so');
    assert.match(panel, /onDownload\(\)/, 'the download button calls through');

    // Wired by the board: shown for the selected asset, and offered to the Bubble so
    // it can render it inside its own rim.
    const view = await readFile('app/src/board/BubbleView.tsx', 'utf8');
    assert.match(view, /const selectedAsset = selectedIndex === -1/, 'the panel follows the selection');
    // The panel is anchored to the *selected asset's own slot*, pulled back towards the
    // centre. Fixing it to the circle's box put it at the bottom-left of the bounding box,
    // outside the rim and nowhere near the icon it described.
    assert.match(
      view,
      /assetPanel\?\.\(selectedAsset, panelAnchor\)/,
      'and is rendered for that asset alone, at its own anchor',
    );
    assert.match(view, /assetPanelAnchor\(\s*assetSlot\(/, 'anchored from the asset it belongs to');
    assert.match(
      view,
      /const selectedIndex = bubble\.assets\.findIndex/,
      'the slot is resolved from the selected index',
    );

    const board = await readFile('app/src/Board.tsx', 'utf8');
    assert.match(board, /assetPanel=\{renderAssetPanel\(bubble\)\}/, 'the board builds it per Bubble');
    // A download serves bytes the board fetched from the *producing peer*, never a URL the
    // browser is pointed at: `anchor.href = asset.uri` resolved a relative agent URI against the
    // board's own origin, so it saved the single-page-app shell as the file. What the anchor
    // now gets is an object URL of the cached bytes, under the name the peer gave them.
    assert.match(board, /anchor\.download = entry\.name \|\| asset\.label/, 'the download names the file');
    assert.match(board, /anchor\.href = url/, 'and points at fetched bytes, not at the asset URI');
    assert.doesNotMatch(board, /anchor\.href = asset\.uri/, 'never the raw uri, which the board cannot serve');

    // The card has to stay the panel's containing block *and* must not clip, or the
    // Bubble's own toolbar — anchored just outside its right edge — is either
    // mispositioned or cut off the board entirely.
    const css = await readStyles();
    const card = css.match(/\n\.bubble__card \{([^}]*)\}/)?.[1] ?? '';
    assert.match(card, /position:\s*relative/, 'the card anchors the toolbar');
    assert.doesNotMatch(card, /overflow:\s*hidden/, 'and does not clip the panel anchored outside it');

    // Selecting an asset must not be undone by the Bubble's own press, which fires on
    // the same gesture: the asset's panel would unmount before its buttons were used.
    assert.match(
      board,
      /if \(selectedAssetRef\.current === null\) setSelectedAssetId\(null\)/,
      'a Bubble press keeps an asset selection alive',
    );
  });

  it('reserves the width of every chip whose text changes on its own', async () => {
    // The flicker this pins: the "N agents working" chip used to be *mounted* while an
    // agent worked, which widened the stats; the tab strip is the flex item that yields, so
    // the whole row of tabs re-flowed twice per poll. The invariant is that a chip which
    // appears and disappears leaves its box behind, so it is asserted rather than trusted.
    const hud = await readFile('app/src/board/BoardHud.tsx', 'utf8');

    assert.match(hud, /className="hud__working"/, 'the working chip is always rendered');
    assert.match(
      hud,
      /data-active=\{inFlight > 0 \? 'true' : 'false'\}/,
      'and it reports whether it is active rather than being conditionally mounted',
    );
    assert.doesNotMatch(
      hud,
      /inFlight > 0 &&/,
      'a conditional mount is exactly the re-flow this replaced',
    );

    const css = await readStyles();
    // `visibility` keeps the box in the layout; `display: none` would not, and is the
    // subtle way to reintroduce the same bug.
    const hidden = css.match(/\.hud__working\[data-active='false'\] \{([^}]*)\}/)?.[1] ?? '';
    assert.ok(hidden, 'the inactive chip needs a rule of its own');
    assert.match(hidden, /visibility:\s*hidden/, 'hidden keeps the width; `display: none` would not');
    assert.doesNotMatch(hidden, /display:\s*none/);

    const working = css.match(/\n\.hud__working \{([^}]*)\}/)?.[1] ?? '';
    assert.ok(working, 'the .hud__working rule must exist');
    assert.match(working, /min-width:/, 'its width is reserved for the longest reading');
    assert.match(working, /white-space:\s*nowrap/, 'so a count that grows never wraps');

    // The save status has the same shape of problem (`saved` ↔ `saving…` on every autosave),
    // and it sits in the same row — so it is reserved too.
    const status = css.match(/\.hud__status \{([^}]*)\}/)?.[1] ?? '';
    assert.ok(status, 'the .hud__status rule must exist');
    assert.match(status, /min-width:/, 'the save chip holds its width across its own two readings');

    // And the strip must not change the bar's *height* when it overflows.
    const tabs = css.match(/\n\.hud__tabs \{([^}]*)\}/)?.[1] ?? '';
    assert.ok(tabs, 'the .hud__tabs rule must exist');
    assert.match(tabs, /scrollbar-gutter:\s*stable/, 'the scrollbar track is reserved, not appearing');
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

  it('appends an agent-added asset so it takes the next tile in the card', () => {
    // Placement is positional now, so "where a merged asset lands" is answered by
    // the list itself: appended at the end, drawn in the next grid cell. Nothing
    // has to be computed after the merge, and nothing is stored to get it wrong.
    let bubble = createBubble({ x: 0, y: 0 });
    bubble = mergeAgentReply(bubble, { assets: [{ uri: 'http://localhost:8000/a.png' }] });
    bubble = mergeAgentReply(bubble, { assets: [{ uri: 'http://localhost:8000/b.png' }] });

    assert.equal(bubble.assets.length, 2);
    assert.equal(bubble.assets[0].uri, 'http://localhost:8000/a.png');
    assert.equal(bubble.assets[1].uri, 'http://localhost:8000/b.png', 'appended last, so drawn next');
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
      state.board.objects[0].assets.map((a) => a.uri),
      ['a1.png', 'a2.png', 'a3.png'],
    );

    const assetId = state.board.objects[0].assets[1].id;
    state = boardReducer(state, { type: 'removeAsset', id: 'b1', assetId });
    // The survivors close the gap, because the grid is drawn from the list order.
    assert.deepEqual(
      state.board.objects[0].assets.map((a) => a.uri),
      ['a1.png', 'a3.png'],
    );
  });

  it('grows the Bubble taller as it takes more assets, and shorter as they go', () => {
    // A Bubble's size is a fact about how many assets it holds: the card is exactly
    // as tall as its grid, so adding assets makes it taller and removing them gives
    // the space back. The bounds are where the rest of the board learns that.
    let state = boardReducer(
      { ...empty },
      { type: 'addBubble', input: { x: 40, y: 60 }, id: 'b1' },
    );
    const emptyHeight = () => {
      const b = bubbleBounds(state.board.objects[0]);
      return b.maxY - b.minY;
    };
    const before = emptyHeight();

    // The card sets the floor the base circle already meets, so the assets have to
    // outgrow *that* to widen it — and the growth is in whole tiles of quadrant, so a
    // handful would still fit the base circle and prove nothing.
    for (let n = 1; n <= 60; n++) {
      state = boardReducer(state, { type: 'addAsset', id: 'b1', input: { uri: `a${n}.png` } });
    }
    const grown = emptyHeight();
    assert.ok(grown > before, 'a Bubble with assets is taller than one without');

    const assetId = state.board.objects[0].assets[0].id;
    state = boardReducer(state, { type: 'removeAsset', id: 'b1', assetId });
    assert.equal(state.board.objects[0].x, 40, 'and none of this moves the Bubble');
    assert.equal(state.board.objects[0].y, 60);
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

  it('keeps a loose asset on the board, outside every Bubble', () => {
    // A dropped file that lands on empty board belongs to nothing. It is a real place to
    // put something, not a failure to find a Bubble.
    let state = boardReducer({ ...empty }, { type: 'addBubble', input: { x: 0, y: 0 }, id: 'b1' });
    state = boardReducer(state, {
      type: 'dropAsset',
      x: 400,
      y: 500,
      input: { uri: '/api/content/one', label: 'one.txt' },
    });

    assert.equal(state.board.looseAssets.length, 1, 'the asset is on the board');
    assert.equal(state.board.objects[0].assets.length, 0, 'and not in the Bubble');
    assert.equal(state.board.looseAssets[0].x, 400);
    assert.equal(state.board.looseAssets[0].y, 500);

    // It moves as its own object, and it can be removed without touching the Bubble.
    const id = state.board.looseAssets[0].id;
    const moved = boardReducer(state, { type: 'moveLooseAsset', assetId: id, x: 10, y: 20 });
    assert.equal(moved.board.looseAssets[0].x, 10);
    assert.equal(moved.board.objects[0].x, 0, 'and the Bubble did not move with it');

    const gone = boardReducer(moved, { type: 'removeLooseAsset', assetId: id });
    assert.equal(gone.board.looseAssets.length, 0);
    assert.equal(gone.board.objects.length, 1, 'the Bubble survives');
  });

  it('moves an asset between a Bubble and the board without losing a field', () => {
    // The whole reason a loose asset carries the protocol's fields as well as its own
    // position: a round trip must not drop anything the protocol defined.
    let state = boardReducer({ ...empty }, { type: 'addBubble', input: { x: 0, y: 0 }, id: 'b1' });
    state = boardReducer(state, { type: 'addBubble', input: { x: 900, y: 900 }, id: 'b2' });
    state = boardReducer(state, {
      type: 'addAsset',
      id: 'b1',
      input: { uri: '/api/content/two', label: 'two.png', note: 'from the agent', bytes: 42 },
    });
    const original = state.board.objects[0].assets[0];

    // Out of the Bubble and onto the board: one action, so it is never in both places.
    state = boardReducer(state, { type: 'detachAsset', id: 'b1', assetId: original.id, x: 300, y: 300 });
    assert.equal(state.board.objects[0].assets.length, 0);
    assert.equal(state.board.looseAssets.length, 1);

    const loose = state.board.looseAssets[0];
    for (const key of ['id', 'kind', 'uri', 'label', 'note', 'bytes', 'source']) {
      assert.deepEqual(loose[key], original[key], `${key} survived the detach`);
    }

    // And into another Bubble: the board position is dropped, nothing else is.
    state = boardReducer(state, { type: 'attachAsset', assetId: loose.id, id: 'b2' });
    assert.equal(state.board.looseAssets.length, 0);
    const arrived = state.board.objects.find((b) => b.id === 'b2').assets[0];
    assert.equal(arrived.id, original.id);
    assert.equal(arrived.note, 'from the agent');
    assert.equal(arrived.bytes, 42);
    assert.equal('x' in arrived, false, 'the board position does not come along');
  });

  it('reads a board written before loose assets existed', () => {
    // No migration step and no version bump: a document with no `looseAssets` simply has
    // none, which is what lets an older board open.
    const board = normalizeBoard({
      version: 1,
      camera: { x: 0, y: 0, zoom: 1 },
      objects: [{ id: 'b1', x: 5, y: 6, assets: [{ id: 'a1', uri: '/api/content/a' }] }],
    });

    assert.deepEqual(board.looseAssets, [], 'an older document has no loose assets');
    assert.equal(board.objects.length, 1);
    assert.equal(board.objects[0].assets.length, 1, 'and the Bubble keeps its own');

    // A loose asset that *is* recorded is normalised like any other asset, and its
    // position is kept.
    const withLoose = normalizeBoard({
      objects: [],
      looseAssets: [{ id: 'a2', uri: '/api/content/b', x: 7, y: 8 }],
    });
    assert.equal(withLoose.looseAssets.length, 1);
    assert.equal(withLoose.looseAssets[0].x, 7);
    assert.equal(withLoose.looseAssets[0].kind, 'file', 'and its kind is inferred from the uri');

    // A fresh board starts with the array present, so nothing has to guard for it.
    assert.deepEqual(emptyBoard().looseAssets, []);
  });

  it('hit-tests a Bubble by its circle, and picks the nearest', () => {
    // Inside/outside is the circle's, not the bounding box's: a point in the corner of
    // the box is outside the Bubble it looks like it is inside. And with two Bubbles
    // overlapping, the one aimed at is the nearest centre, not the first listed.
    const bubble = createBubble({ x: 0, y: 0 });
    const radius = bubbleRadius(0, bubble.width);

    assert.ok(bubbleAt({ x: 0, y: 0 }, [bubble]), 'the centre is inside');
    assert.ok(bubbleAt({ x: radius * 0.7, y: 0 }, [bubble]), 'and so is a point on the circle');
    assert.equal(bubbleAt({ x: radius + 1, y: 0 }, [bubble]), null, 'past the rim is outside');
    assert.equal(
      bubbleAt({ x: radius * 0.72, y: radius * 0.72 }, [bubble]),
      null,
      'the box corner is outside the circle',
    );

    // Two overlapping Bubbles, and a point that is inside both. They have to be *apart*
    // for "nearest" to mean anything — placed on the same centre the choice is a tie, and
    // a tie says nothing about which one a user aimed at.
    const near = createBubble({ x: 0, y: 0 });
    near.id = 'near';
    const far = createBubble({ x: 240, y: 0 });
    far.id = 'far';
    assert.equal(bubbleAt({ x: 40, y: 0 }, [far, near])?.id, 'near', 'the nearer centre wins');
    // Listed the other way round it is still the nearest that wins, not the first.
    assert.equal(bubbleAt({ x: 40, y: 0 }, [near, far])?.id, 'near');
  });

  it('culls a loose asset by its tile, not by its centre', () => {
    // A cull that tested the centre alone would drop an asset whose edge is still on
    // screen, which is exactly the tile the user is looking at.
    const board = boardReducer({ ...empty }, {
      type: 'dropAsset',
      x: 0,
      y: 0,
      input: { uri: '/api/content/c' },
    }).board;

    const half = LOOSE_TILE / 2;
    const justPast = {
      minX: half + 1,
      minY: -half,
      maxX: half + 100,
      maxY: half,
    };
    assert.equal(visibleLooseAssets(board, justPast).length, 0, 'clear of the tile is culled');

    const overlapping = { minX: half - 1, minY: -half, maxX: half + 100, maxY: half };
    assert.equal(visibleLooseAssets(board, overlapping).length, 1, 'an overlapping tile is kept');
  });

  it('lists every bubble as a tab in board order, culling none of them', () => {
    // The tab strip is the one derived list that is *not* filtered to the viewport. Every other
    // list is culled because mounting a Bubble costs a DOM subtree; a tab costs a button, and a
    // strip that hid the Bubbles you cannot see would defeat the only job it has — reaching them.
    let state = { board: normalizeBoard(undefined), selectedId: null, lod: 'full' };
    for (const [id, x] of [['far', 90_000], ['near', 0], ['edge', 600]]) {
      state = boardReducer(state, { type: 'addBubble', input: { x, y: 0 }, id });
    }

    const tabs = bubbleTabs(state.board);
    assert.deepEqual(tabs.map((tab) => tab.id), ['far', 'near', 'edge'], 'board order, not distance');
    assert.equal(tabs.length, 3, 'a Bubble a long way off screen still has a tab');

    // A tab carries what the strip draws with: the name it shows and the accent it wears.
    const first = state.board.objects[0];
    assert.equal(tabs[0].label, first.label);
    assert.equal(tabs[0].color, first.color);
    assert.deepEqual(bubbleTabs(normalizeBoard(undefined)), [], 'an empty board has an empty strip');
  });
});

describe('asset card shape', () => {
  it('takes the shape the media states, and a per-kind shape when it states none', () => {
    // A card is not a square by nature: it is drawn in the shape of what it shows, which is
    // the difference between a board of things and a grid of identical boxes.
    assert.equal(assetAspect({ kind: 'image', width: 260, height: 170 }), 260 / 170, 'a wide chart is wide');
    assert.equal(assetAspect({ kind: 'image', width: 300, height: 600 }), 0.5, 'a portrait is tall');

    // `0` is the model's "unknown", not "zero px", so the recorded size is skipped rather
    // than divided by — and the kind's own shape stands in.
    assert.equal(assetAspect({ kind: 'video', width: 0, height: 0 }), ASSET_ASPECT_BY_KIND.video);
    assert.equal(assetAspect({ kind: 'text', width: 0, height: 0 }), ASSET_ASPECT_BY_KIND.text);
    assert.ok(ASSET_ASPECT_BY_KIND.video > 1, 'a video is landscape, not square');
    assert.ok(ASSET_ASPECT_BY_KIND.text < 1, 'a document is a page, taller than wide');
  });

  it('never lets a shape become degenerate, however hostile the numbers', () => {
    // Two different failures, answered differently on purpose. A value that is not a ratio at
    // all — zero, negative, NaN, infinity — carries no information about shape, so it falls
    // back to the default square rather than inventing one. A real but extreme ratio *is*
    // information, so it is clamped to the band instead of discarded.
    for (const nonsense of [0, -4, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      assert.equal(clampAspect(nonsense), 1, `${nonsense} is not a shape, so it gets the default`);
    }
    assert.equal(clampAspect(100), MAX_ASSET_ASPECT, 'a very wide but real shape is clamped, not dropped');
    assert.equal(clampAspect(0.01), MIN_ASSET_ASPECT, 'and so is a very tall one');
  });

  it('draws a document the agent attached at a readable size, since it states no scale', () => {
    // The live case: an agent answers with a text asset and no `scale`, because `scale` is this
    // board's own vocabulary and an agent cannot know which steps it offers (§1.2). Drawn at the
    // 1x default it is a three-letter glyph — the file the user asked for, fetched and perfectly
    // readable, showing as `txt`. The ring sizes the tile by what is *drawn*
    // (`app/src/board/geometry.ts#tileScale`), so lifting the scale is what makes room for it.
    const document = { kind: 'text', uri: 'coso1.txt', source: 'agent' };
    assert.equal(readableScale(document), 2, 'a document with no scale is drawn readable');
    assert.equal(drawableKind(document), 'text', 'and an unknown kind falls back to what the URI says');

    // A stated step is the producer's own word, and a view has no business overruling it — even
    // when it means a small document, which is a choice the producer is allowed to make.
    assert.equal(readableScale({ ...document, scale: 1 }), 1, 'a stated 1x is honoured');
    assert.equal(readableScale({ ...document, scale: 4 }), 4, 'and so is a stated 4x');

    // Only a document is lifted. A picture says what it is at any size, so growing one would
    // rearrange a board for no gain — and a `document` kind no view knows is still a `.txt`.
    assert.equal(readableScale({ kind: 'image', uri: 'chart.png', source: 'agent' }), 1);
    assert.equal(readableScale({ kind: 'document', uri: 'list.md', source: 'agent' }), 2);
  });

  it('fits every shape inside the square the layout gave it, without escaping', () => {
    // The slot stays square on purpose: the ring's spacing, the radius a big tile needs and
    // the culling box are all solved for a square, so the shape is drawn *inside* that box
    // rather than teaching four pieces of geometry about ratios.
    for (const box of [RING_TILE, 96, 148, 296]) {
      for (const aspect of [MIN_ASSET_ASPECT, 0.78, 1, 260 / 170, MAX_ASSET_ASPECT]) {
        const { width, height } = aspectBox(aspect, box);
        assert.ok(width <= box && height <= box, `${aspect} in a ${box} box became ${width}x${height}`);
        assert.ok(width > 0 && height > 0, `${aspect} produced a degenerate box`);
        // The longest side fills the square, so the card is as big as it can be for its shape.
        assert.equal(Math.max(width, height), box);
      }
    }
  });

  it('is applied to the card from the view, not left to CSS', async () => {
    // The maths above proves nothing on its own: `aspect-ratio` cannot express this, because
    // it is ignored whenever both sides are definite and a card must *fit* its square tile —
    // so the box has to be solved and applied. A view that stopped doing either would draw
    // every asset as a square again, and only a look at the rendered page would notice.
    const view = await readFile('app/src/board/AssetView.tsx', 'utf8');

    assert.match(view, /aspectBox\(aspect/, 'the box must be solved from the shape');
    assert.match(view, /width: cardBox\.width, height: cardBox\.height/, 'and applied to the card');
    assert.match(view, /roomToRead \? undefined/, 'except the readable widget, which fills its tile');

    // And the media must not be cropped into whatever box it is given: cropping a chart
    // discards the ends the trend is read from, which is the bug this replaced.
    const css = await readStyles();
    const media = css.match(/\.asset--image \.asset__body img,[\s\S]*?\n\}/)?.[0] ?? '';
    assert.ok(media, 'the image/video rule must exist');
    assert.match(media, /object-fit:\s*contain/, 'the whole picture is shown, never cropped');
    assert.doesNotMatch(media, /object-fit:\s*cover/, 'cover is what turned every asset into a square');
  });

  it('leaves the layout it was drawn into exactly as it was', () => {
    // The point of the change is that it is shape-only. The ring unit is what every Bubble's
    // radius is solved from, so if this moves, every Bubble on the board resizes — which is
    // the regression this case exists to catch.
    assert.equal(tileSizeFor(undefined), RING_TILE);
    assert.equal(tileSizeFor(1), RING_TILE);
    assert.equal(widestTile([1, 1, 1]), RING_TILE);
    assert.equal(bubbleRadius(3), bubbleRadius(3, MIN_CARD_WIDTH, RING_TILE));
  });
});
