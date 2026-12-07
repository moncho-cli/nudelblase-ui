# Bubble interaction

What the user can do to a Bubble with a pointer. The interaction is written directly
against the document: every gesture ends as an action dispatched to
`app/src/board/store.ts#boardReducer`.

## The gestures

| Gesture | Effect |
| --- | --- |
| Drag empty board | Pan the camera. |
| Wheel / trackpad | Zoom about the cursor. |
| Drag a Bubble's title bar | Move that Bubble in board space. |
| Drag an asset | Move that asset around its Bubble, on its own. |
| Click a Bubble | Select it; show its toolbar. |
| Drag a file onto a Bubble | Hang it as an asset (see the drop capability). |
| Type and send | Append a user message to that Bubble's conversation. |

`app/src/board/BubbleView.tsx#BubbleView` is the node that carries these; it is memoised
because a board can hold many Bubbles and a pan must not re-render every one of them.

## The grab surface

A Bubble is moved by its **conversation title bar** — the whole bar, spanning the card — and
not by the card's body. The body holds the transcript and the composer, where a press belongs
to the text; the title belongs to the Bubble, so it is the surface that answers the pointer.
It carries the `grab` cursor and inverts its colours on hover and for as long as the drag is
held, which is what tells the user which surface is about to move.

The press selects the Bubble as well, because clicking a Bubble selects it wherever on it the
click landed, and it ends in the same `dragStart` gesture as any other: a locked Bubble is
refused by the reducer, so no surface can move one the document says is fixed.

## The two drags are independent

A Bubble moves and its assets come along, because they are tiles inside its card. The reverse
does not hold: an asset is dragged **alone**, and the Bubble stays where it was. Nothing in the
reducer can move a Bubble while moving an asset — there is no asset action that touches `x` or
`y` — so the two gestures cannot interfere by accident.

The two surfaces are kept apart at the pointer rather than by position. The asset's handler
stops the event before it reaches the card, so a press on an asset never becomes a Bubble
drag, and the asset's body wears the same `grab` / `grabbing` grip as the title bar. The two
gestures feel alike on purpose — they are the same act on different objects — and what
distinguishes them is which object answers.

## The one conversion that matters

A pointer arrives in screen space; the document lives in board space. Each gesture
converts once, at its edge, via `app/src/board/geometry.ts#screenToBoard`, and applies
the delta in board space. Doing it the other way — moving a node by screen pixels — is
what makes a drag drift away from the cursor as the camera zooms, so the conversion is
always at the boundary and never in the middle of a gesture.

A drag records its origin and applies the *total* delta from that origin, rather than
accumulating per-move deltas. Accumulation drifts by rounding and cannot be cancelled;
a total delta can be discarded, so releasing a drag outside the board still lands the
Bubble where the pointer was.

## Selection and the toolbar

Selection is ephemeral state (`app/src/board/store.ts#BoardState`), not part of the
document — a saved board should not record what happened to be selected.
`app/src/board/BubbleToolbar.tsx#BubbleToolbar` is shown for the selected Bubble only,
so the board does not become a wall of controls.

## Where the panel sits

The editing panel sits just to the **right of the selected Bubble's card**, vertically
centred on it, with a 10px gap. The placement is expressed entirely in CSS, in the
`.toolbar` rule, and the panel is rendered *inside* the card so the percentages resolve
against the card: `left: 100%` is the card's right edge, `top: 50%` its vertical middle,
and `translateY(-50%)` centres the panel on that middle whatever its height. Being
anchored to the card, no JavaScript has to know the card's size, and expanding the agent
settings cannot displace the panel.

The panel is free to overlap **other** Bubbles, which is why the selected Bubble is lifted
in paint order rather than the panel being clamped to an empty spot. That lift has to sit
on the Bubble (`.bubble.is-selected`), not on the panel: every `.bubble` carries a
transform, so each is its own stacking context and a `z-index` inside one could never rise
above a neighbour.

## What a gesture must never do

- **Move a locked Bubble.** The reducer refuses it, so lock holds regardless of which
  gesture tried.
- **Move the camera while dragging a Bubble.** Panning is bound to empty board only,
  otherwise repositioning a Bubble would drag the world with it.
- **Leave a Bubble in a half-moved state.** A gesture that ends anywhere commits or
  cancels; there is no state where a Bubble is mid-drag after the pointer is up.

## Proven by

The camera and reducer suites — the gestures decompose into `zoomAbout`, `boardToScreen`
and reducer actions, each covered by `tests/board-camera.test.mjs` and
`tests/board-model.test.mjs`.
