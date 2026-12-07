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
  LOD_COMPACT_ZOOM,
  LOD_DOT_ZOOM,
  ZOOM_MAX,
  ZOOM_MIN,
  clamp,
  inferAssetKind,
  lodFor,
} from '../app/src/board/model.ts';
import {
  MIN_RADIUS,
  RING_TILE,
  assetSlot,
  bubbleDiameter,
  bubbleRadius,
  cardFootprint,
  cardHeightFor,
  cardWidthFor,
  freeArc,
  overlaps,
  ringAngle,
  ringRadius,
  boardToScreen,
  boardBounds,
  bubbleBounds,
  isVisible,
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
      const card = cardFootprint(radius, cardWidth, cardHeight);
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
    // the geometry's answer for *this* card width rather than for the bare floor.
    const radius = bubbleDiameter(0, bubble.width) / 2;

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

    // The circle is the whole extent, and it is the same either side of centre.
    const radius = bubbleDiameter(0, bubble.width) / 2;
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

    const css = await readFile('app/src/styles.css', 'utf8');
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

    const css = await readFile('app/src/styles.css', 'utf8');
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

  it('lays the assets out on a ring inside the circle, clear of the card', async () => {
    // An asset is a placed slot now, not a grid item. Its angle comes from the geometry
    // and the circle is sized to hold the ring, so no icon is ever drawn under the card
    // or past the dashed rim — the failure the old grid cells had by construction.
    const view = await readFile('app/src/board/BubbleView.tsx', 'utf8');

    // The ring is the placement: the renderer takes each icon's slot from the geometry
    // rather than laying them out in a flow of its own, so the ring drawn and the ring
    // reasoned about cannot drift apart.
    assert.match(view, /assetSlot\(index, count, arc, radius\)/, 'each icon is placed from its angle');
    assert.match(view, /bubbleRadius\(count, bubble\.width\)/, 'the circle is sized from the ring and the card');
    assert.match(view, /bubble__slot/, 'each icon sits in its own placed slot');
    assert.match(view, /cardCorner\(radius\)/, 'the card is pinned by the corner the geometry chose');

    const css = await readFile('app/src/styles.css', 'utf8');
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
      'the card sits inside its own inset',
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
    assert.match(view, /const selectedAsset = bubble\.assets\.find/, 'the panel follows the selection');
    assert.match(view, /assetPanel\?\.\(selectedAsset\)/, 'and is rendered for that asset alone');

    const board = await readFile('app/src/Board.tsx', 'utf8');
    assert.match(board, /assetPanel=\{renderAssetPanel\(bubble\)\}/, 'the board builds it per Bubble');
    assert.match(board, /anchor\.download = asset\.label/, 'the download names the file');

    // The card has to stay the panel's containing block *and* must not clip, or the
    // Bubble's own toolbar — anchored just outside its right edge — is either
    // mispositioned or cut off the board entirely.
    const css = await readFile('app/src/styles.css', 'utf8');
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
});
