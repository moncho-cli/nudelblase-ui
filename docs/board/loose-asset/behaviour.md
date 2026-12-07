# Loose asset

An asset that belongs to no Bubble, sitting on the board itself.

## Why it is not just an `Asset` in a second array

The protocol's `app/src/board/model.ts#Asset` is positioned **relative** — an `angle` and
a `distance` from a nudelblase's centre. That is the right shape inside a Bubble and
useless outside one: with no centre to be relative to, there is nowhere for the asset to
be. So `app/src/board/model.ts#LooseAsset` adds a position of its own, and those two
fields are what make it a different thing rather than an `Asset` with unused fields.

The protocol's fields are **kept, not replaced**. An asset carries its whole shape as it
moves between the board and a Bubble, so attaching one is never a translation that could
drop a field the protocol defined. Coming back out, the board position is simply added.

## Where it lives in the document

`Board.objects` is the protocol's array and stays **Bubbles only**. Loose assets sit beside
it, in `Board.looseAssets`, because a board-level asset is the board's own idea of a thing
on the plane rather than a nudelblase. Keeping them out of `objects` is what lets a
document still validate as protocol-shaped while the board has somewhere to put a dropped
file.

That also makes an older document free to open: `normalizeBoard` reads a missing
`looseAssets` as empty, so there is no migration step and no version bump.

## Attaching and detaching

`app/src/board/store.ts#boardReducer` does each as **one action**, not two. `detachAsset`
removes the asset from its Bubble *and* puts it on the board in the same reduction, so
there is no instant in which a render could show it in both places or in neither.
`attachAsset` drops the board position on the way in, because inside a Bubble where an
asset sits is a fact about its index on the ring rather than a coordinate that could
disagree with the ring that draws it.

Which Bubble a drop lands in is settled by `app/src/board/geometry.ts#bubbleAt`, which
hit-tests the **circle** rather than the bounding box — a drop in the corner of the box is
outside the Bubble it looks like it is inside — and prefers the nearest centre when two
Bubbles overlap, because the one the user aimed at is the closest, not the first listed.

A file dropped on **empty board** becomes loose rather than being routed to the nearest
Bubble. The earlier rule — every drop attaches to something — left no way to put an asset
loose at all.

## Proven by

`tests/board-model.test.mjs` — the document round-trip in both directions, the older
document, and the circular hit-test.
