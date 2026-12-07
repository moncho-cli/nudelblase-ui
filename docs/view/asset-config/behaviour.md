# Asset config

The panel for the selected **asset**, the counterpart of the Bubble's own toolbar in
`docs/view/conversation-panel/`.

## It is shown for the selected asset only

`app/src/board/BubbleView.tsx#BubbleView` renders the panel for the one asset whose id
the board has selected, so a Bubble with a dozen assets is not a dozen panels. The
board builds the panel (`app/src/Board.tsx#downloadAsset` is what its download button
calls) and hands it *down* to the Bubble as `assetPanel`, because the panel is rendered
inside the Bubble's rim: it inherits that Bubble's tint and its place in the paint
order, which is what makes a panel read as belonging to the asset's own Bubble.

Two placement decisions are worth stating, because both were bugs before they were
rules:

- **It is not rendered inside the card.** The card clips its own overflow so a long
  transcript cannot escape it, which would hide the panel entirely. It sits beside the
  card instead, inside the rim.
- **The Bubble's panel keeps `position: relative` on the card.** `.toolbar` is anchored
  to the card with `left: 100%` / `top: 50%`; with the card's positioning context gone
  those percentages resolve against the clipping container and the panel vanishes. The
  anchor is the card, so the card has to establish it.

## Placeholders are labelled, not faked

The fields that would edit the asset's document — its label, its kind, the note an
agent may attach — are **disabled inputs** marked as not built yet
(`placeholder="soon"`, with the intended behaviour in the `title`). A live-looking
input that does nothing is worse than an absent one: it tells the user their edit was
recorded when it was not. What ships as real is the one thing an asset can actually do
to itself today — offer its bytes for download — and `app/src/board/AssetToolbar.tsx#formatBytes`
so its size is readable rather than a byte count.

## Proven by

`tests/board-model.test.mjs` — the panel's presence for the selected asset, the real
download, and the placeholders being disabled rather than live.
