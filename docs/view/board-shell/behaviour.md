# Board shell and app root

The React surface that mounts the board and keeps the document in step with the server.

## Composition

- `app/src/main.tsx` mounts `app/src/App.tsx#App` into the page. It exports nothing,
  by design: it is the entry point, not a module anyone imports.
- `app/src/App.tsx#App` is the app root: it renders the board and the board-level
  chrome.
- `app/src/Board.tsx#Board` is the board itself — the viewport element, the transformed
  layer, the Bubbles, and the event handlers for pan and zoom.

## Measuring the viewport

`app/src/board/useElementSize.ts#useElementSize` observes the viewport's real size rather
than assuming a window size. The board must work in a pane, not only full-window, and
every screen-space computation — cursor anchoring, culling, framing — needs the true
rectangle. A `ResizeObserver` is what keeps that honest across a window resize or a
layout change.

## Level of detail keeping the board cheap

A Bubble is drawn by `app/src/board/BubbleView.tsx#BubbleView`, memoised so that panning
the camera does not re-render every Bubble, and culled by
`app/src/board/store.ts#visibleBubbles` so that off-screen Bubbles are not mounted at all.
Combined with the transform on a single layer
(`app/src/board/camera.ts#layerTransform`), a pan is one composited transform plus the
handful of Bubbles actually in view — which is what keeps a board with many Bubbles
feeling like one surface rather than a thousand DOM nodes being nudged.

## The bottom bar and its Bubble tabs

`app/src/board/BoardHud.tsx#BoardHud` is the board's chrome: the stats, the zoom controls, the
save status, and the **tab strip**. It sits in its own file rather than inside `Board.tsx`
because it is a different concern from the gesture surface — it reads the controller and
dispatches only what the board already dispatches.

The strip is one tab per Bubble, in board order (`app/src/board/store.ts#bubbleTabs`), and
clicking one **frames that Bubble**: it selects it and fills the viewport with it. That is a
second kind of fit, so it is a second camera operation —
`app/src/board/camera.ts#focusCamera`. The two differ in exactly one way, and it is the
reason both exist: framing *everything* never magnifies past 100%, because blowing a lone
Bubble up to fill the screen is disorienting when the user asked to see the whole board;
framing *one* does magnify, because the user named that Bubble and the only useful answer is
to fill the view with it.

### The bar must not re-flow

The status chips sit in the same flex row as the strip, and the strip is the item that yields
(`flex: 1 1 auto`) — so **any width change to the left of it re-flows every tab**. That made a
flicker out of a chip being *mounted* while an agent worked: the chip appeared, the stats
grew, and the row of tabs jumped twice per beat.

The fix is an invariant rather than a style: **a chip whose text changes on its own is always
in the layout, and its width is reserved.** `app/src/board/BoardHud.tsx#BoardHud` therefore
mounts the working chip unconditionally and hides it with `visibility` (which keeps the box)
rather than removing it, and `app/src/styles/hud.css` gives both that chip and the save status
a `min-width`. The strip additionally reserves the scrollbar's track
(`scrollbar-gutter: stable`), so overflowing it does not change the bar's height.

Two consequences of listing the document rather than the viewport, both deliberate:

- **No culling.** Every other derived list is filtered to what is visible, because mounting a
  Bubble costs a DOM subtree. A tab costs a button, and a strip that hid the Bubbles you were
  not looking at would defeat its only purpose — reaching the ones you cannot see.
- **The current tab follows the selection**, not the reverse, so panning away does not clear
  the strip's idea of where you are; only selecting does. The active tab is scrolled into
  view, so a long strip never hides the Bubble it is describing.

## Guarantees

- **The board works in any sized container**, not just a full window.
- **Panning does not re-render invisible Bubbles**, nor visible ones that did not change.
- **The document is the single source of truth for what is on screen**; the React tree
  follows it rather than duplicating it.
- **Every Bubble on the board has a tab**, whatever the camera is showing.
- **The bar does not re-flow while you watch it**: a chip that appears and disappears leaves
  its width behind.

## The board is dragged, not read

The board surface is where a drag pans the camera, so the browser's own text selection is
switched off on the document (`app/src/styles/tokens.css`). Left on, a pan would sweep a highlight
through every Bubble's transcript as the pointer crossed it, which fights the gesture the
surface exists for. Text fields opt back in, so the composer and the toolbar's inputs stay
editable — the rule is on the whole document, and only the controls that are meant to be
typed into undo it.

## Proven by

The culling and framing cases in `tests/board-camera.test.mjs`; the tab projection in
`tests/board-model.test.mjs`; the shell itself is proven by the build and by the served-page
smoke check; the unselectable surface by `tests/board-model.test.mjs`.
