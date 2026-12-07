# Asset tether

A hairline runs from each hanging asset back to the Bubble it belongs to.

## Why the line exists

An asset is placed by a polar anchor (`docs/board/bubble-placement/`): an `angle` and a
`distance` from the conversation's centre. That is enough to *draw* an asset, but not
enough to *read* one: two Bubbles whose rings overlap put their assets in the same
neighbourhood on the plane, and a card with several neighbours leaves the viewer guessing
which asset hangs on which. The tether answers that with the shape the anchor already has
— a ray out of the centre — by drawing the same ray back inward.

## The tether is the placement ray, reversed

`app/src/board/geometry.ts#assetTether` returns the two numbers a hairline needs
(`app/src/board/geometry.ts#Tether`): a direction and a length. It is
`app/src/board/geometry.ts#assetPosition` turned end for end. The asset sits at
`centre + (cos a, sin a) · distance`, so the centre lies `distance` away in the direction
`a + 180`. The direction is normalised into `[0, 360)` and measured clockwise from east —
the convention `Asset.angle` already uses, and the one CSS `rotate()` takes — so the
renderer passes it straight through.

Two consequences fall out of that, and both are the point:

- **No centre is needed.** Because the anchor is polar, the tether depends on the asset
  alone. The renderer never has to measure the conversation card to draw the line, so the
  tether cannot drift from the placement it mirrors.
- **The line meets the centre by construction.** Walk the tether from the asset's anchor
  and it lands on the Bubble's centre exactly, for every angle; the tests prove that over
  a spread of angles rather than trusting the arithmetic.

## What the user sees

`app/src/board/AssetView.tsx#AssetView` renders the tether as the asset's first child and
gives it the length and the direction inline; the rule that ships in `app/src/styles.css`
(`.asset__tether`) fixes only what is constant — the pivot, at the asset's own centre, so
`rotate()` swings the line about the anchor rather than its far end.

Painting does the rest of the work. The tether element comes before the asset's body, and
the card is a *later* sibling of the assets, so both the body and the card paint over the
line. What stays visible is the span between the two — which is exactly the tether: a line
from the asset to the conversation, not a scratch across the card.

## Guarantees

- **The tether points at the centre**, whatever the angle, including one past a full turn.
- **Its length is the anchor distance**, so a dragged or reflowed asset keeps a line that
  still reaches its Bubble.
- **An asset on the centre has no line**, because there is nothing left to connect.
- **The line never captures pointer events**, so it cannot make its asset undraggable.

## Proven by

`tests/board-model.test.mjs`.
