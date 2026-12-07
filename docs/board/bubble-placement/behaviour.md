# Bubble placement

How the assets hanging around a conversation centre get their positions, and how the
board measures the result.

## The polar anchor

`app/src/board/geometry.ts#assetPosition` turns an asset's `angle` and `distance` into a
point on the plane, relative to the Bubble's centre. Angle `0` points east and grows
clockwise, which is why the default first asset sits at the top: `ringAngles` starts at
`-90` rather than `0` (`app/src/board/geometry.ts#ringAngles`).

Nothing here mutates the document. Placement is a pure function of the asset and the
centre, so the same document always draws the same way.

## The ring grows instead of crowding

A fixed radius would overlap assets once enough of them were hanging. So the usable
circumference is divided by the minimum spacing
(`app/src/board/model.ts#MIN_ASSET_GAP`) and the radius takes whichever is larger, the
configured `config.radius` or what the count demands
(`app/src/board/geometry.ts#ringRadius`). Two assets sit on the inner ring; twenty push
the ring outward, and the conversation stays uncluttered.

`app/src/board/geometry.ts#reflowAssets` applies that to the whole set at once: it
spaces every asset evenly, first at the top, and returns a new array. It is what the
"Reflow" toolbar action calls, so a hand-dragged arrangement can be tidied back into a
ring.

## Measuring a Bubble

Because assets hang outward, a Bubble occupies more than its conversation card:

- `app/src/board/geometry.ts#bubbleBounds` — the centre plus every asset's radius,
  inflated by the asset's own half-size.
- `app/src/board/geometry.ts#boardBounds` — the union of all of them, or `null` for an
  empty board.

`null` rather than a zero rectangle is deliberate: "no content" and "content at the
origin" are different facts, and `fitCamera` needs to tell them apart.

## Coordinate spaces

Two spaces, and the conversion between them is the only bridge:

- **Board space** — the infinite plane, where Bubbles and assets live.
- **Screen space** — pixels inside the viewport element.

`app/src/board/geometry.ts#screenToBoard` and
`app/src/board/geometry.ts#boardToScreen` round-trip exactly. Every pointer interaction
converts at its edge: a drag reads the pointer in screen space, converts once, and moves
the Bubble in board space.

## Guarantees

- **Placement is pure and repeatable** — same document, same pixels.
- **A reflowed ring is evenly spaced and starts at the top**, so repeated reflows do not
  rotate the arrangement.
- **Bounds include hanging assets**, so framing a Bubble never cuts its assets off.
- **An empty board has `null` bounds**, not a rectangle at the origin.

## Proven by

`tests/board-model.test.mjs`.
