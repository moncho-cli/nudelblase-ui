# Bubble placement

What a Bubble looks like, how its assets are arranged inside it, and how the board measures
the result.

## The Bubble is a circle

A Bubble is drawn as a **circle**. The conversation holds its top-left corner and the assets
fill the room the conversation leaves, so the thing the user reads and the things it
produced sit in one shape rather than a card with satellites around it. The conversation
stays where the eye expects it — top-left — however many assets arrive, because the circle
grows instead of the contents crowding.

This replaced a design that hung assets on a ring *outside* the conversation card. The ring
read well for one asset and badly for many: the arrangement moved outward as the count grew,
so a Bubble with a dozen assets sprawled across the board with its own conversation lost in
the middle of the debris. Growing the circle keeps the Bubble one object.

## The ring

Assets sit on a **ring** around the circle's centre, in the arc the card leaves free —
because a circle is not a box, and a grid of cells inside one puts its own corners outside
the rim. That was the bug this replaced: with cells spanning the bounding box, a cell's outer
corner reaches `√2 · radius` from the centre, 41% outside the dashed edge, so icons laid out
from a cell's outer side were drawn on the board rather than in the Bubble.

`app/src/board/geometry.ts#ringAngle` gives each asset its angle, clockwise from 12 o'clock,
evenly spaced across `RING_ARC_START` … `RING_ARC_START + RING_ARC_SPAN` — the free arc,
which begins well clear of the card's corner and ends well clear of its other side. One asset
is put at the bottom rather than the centre, because dead centre is the one place on a ring
that reads as *not* on the ring, and two are put opposite each other.

**Where an asset sits is its index.** There is no coordinate to store, so the arrangement
cannot disagree with the list: removing the second of three closes the gap because the third
becomes the second. This is why the document keeps `angle` and `distance` — it is the
protocol's `Asset`, and the protocol is not the board's to trim — while the board still does
not read them.

`app/src/board/geometry.ts#assetSlot` turns an angle into an offset from the centre at
`RING_RADIUS_RATIO` of the radius. `app/src/board/BubbleView.tsx#BubbleView` renders each
icon in an absolutely positioned slot at that offset — absolute because in any flow the
geometry's `left`/`top` would simply be ignored.

## The circle is sized from the largest demand

`app/src/board/geometry.ts#bubbleRadius` is the single fact the whole layout hangs off; the
diameter is twice it (`app/src/board/geometry.ts#bubbleDiameter`). It answers the **largest
of three demands**:

- **the ring** — `app/src/board/geometry.ts#ringRadius` is the radius at which neighbours a
  whole `RING_TILE + RING_GAP` apart *along the arc* still fit. The spacing is the cost, so
  the radius is that clearance divided by the angular step; even spacing is deliberate,
  because it is the arrangement whose worst pair is farthest apart and so the one that keeps
  the ring smallest;
- **the card** — `cardWidthFor` clamps what the card would like to be, between
  `MIN_CARD_WIDTH` and `MAX_CARD_WIDTH`, so an absurd width cannot inflate the board;
- **the floor** — `app/src/board/geometry.ts#MIN_RADIUS`, the room a readable transcript
  needs: large enough that the card's far corner clears the rim with `CARD_PAD` to spare.
  Nothing may shrink the circle past it.

So the circle grows for whichever is actually asking: a wide card pulls it out with no assets
at all, and a busy ring pulls it out under a narrow card.

The card's **bottom-right corner sits on the centre** (`CARD_ANCHOR`, at `(0, 0)`), so it grows
up and to the left into the quadrant the circle has spare. That is the whole trick, and it is
worth the arithmetic: the binding constraint on a card inside a circle is its **far corner**,
at `hypot(width, height)` from the centre, and it must not reach the rim.

Anchoring at the centre spends that diagonal on the width and the height themselves. The
earlier layout put the card's *top-left* `0.5 · radius` out and ran it down-right from there,
which left its far corner only `0.16 · radius` from the centre — the circle was mostly unused
and the transcript had a fraction of the room that was already there.

`CARD_WIDTH_RATIO` and `CARD_HEIGHT_RATIO` are the card's size as fractions of the radius,
chosen so their diagonal is `0.92 · radius`; that is what leaves `CARD_PAD` of clear air
between the far corner and the rim. The card is taller than it is wide on purpose — a line of
text costs height, not width — and `MAX_CARD_HEIGHT` stops it growing into a wall of text.

`RING_RADIUS_RATIO` is how far out the icons sit — a ratio rather than a distance, because it
is the rim's clearance that has to hold at every size.

## Measuring a Bubble

- `app/src/board/geometry.ts#bubbleBounds` — the circle. Assets are inside it, so there is
  nothing to inflate for and nothing can hang outside.
- `app/src/board/geometry.ts#boardBounds` — the union of all of them, or `null` for an empty
  board.

`null` rather than a zero rectangle is deliberate: "no content" and "content at the origin"
are different facts, and `fitCamera` needs to tell them apart.

## Coordinate spaces

Two spaces, and the conversion between them is the only bridge:

- **Board space** — the infinite plane, where Bubbles live.
- **Screen space** — pixels inside the viewport element.

`app/src/board/geometry.ts#screenToBoard` and
`app/src/board/geometry.ts#boardToScreen` round-trip exactly. Every pointer interaction
converts at its edge: a drag reads the pointer in screen space, converts once, and moves the
Bubble in board space.

## Guarantees

- **The arrangement is a function of the list**, so the same assets always draw the same way.
- **A Bubble with more assets is a bigger circle**, never a more crowded one, and the circle
  never shrinks below the base the conversation needs.
- **The diameter is monotonic in the asset count**, so adding an asset never pulls a Bubble in.
- **The column count is computed once**, in the geometry, and handed to the grid.
- **Bounds are the circle**, so framing a Bubble never cuts an asset off.
- **An empty board has `null` bounds**, not a rectangle at the origin.

## Proven by

`tests/board-model.test.mjs`.
