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

## Guarantees

- **The board works in any sized container**, not just a full window.
- **Panning does not re-render invisible Bubbles**, nor visible ones that did not change.
- **The document is the single source of truth for what is on screen**; the React tree
  follows it rather than duplicating it.

## The board is dragged, not read

The board surface is where a drag pans the camera, so the browser's own text selection is
switched off on the document (`app/src/styles/tokens.css`). Left on, a pan would sweep a highlight
through every Bubble's transcript as the pointer crossed it, which fights the gesture the
surface exists for. Text fields opt back in, so the composer and the toolbar's inputs stay
editable — the rule is on the whole document, and only the controls that are meant to be
typed into undo it.

## Proven by

The culling cases in `tests/board-camera.test.mjs`; the shell itself is proven by the
build and by the served-page smoke check; the unselectable surface by
`tests/board-model.test.mjs`.
