# Camera

The camera is what turns the infinite plane into the finite viewport. It is a point in
board space plus a zoom (`app/src/board/model.ts#Camera`), and nothing else — there is no
rotation and no bounds, because the plane is infinite.

## The zoom range

`app/src/board/model.ts#ZOOM_MIN` (0.02) to `app/src/board/model.ts#ZOOM_MAX` (20). At
the far end, one screen pixel covers 50 board pixels, which is what makes "zoom out a
lot" real: a board of thousands of Bubbles is surveyable in one view. At the near end,
20x is enough to read an asset without opening it.

`app/src/board/camera.ts#zoomAbout` is the core operation: it changes the zoom while
holding one board point under one screen point. **A zoom is always anchored to
something** — the cursor for a wheel event, the viewport centre for a button — because a
zoom that is not anchored feels like the board is sliding away.

## Framing

`app/src/board/camera.ts#fitCamera` frames every Bubble inside the viewport with a
margin. It deliberately **never magnifies past 100%** for a small board: fitting one
Bubble should not blow it up to fill the screen, which would be disorienting on a mostly
empty board. Fit *out* to show everything, never *in* past 1:1.

Framing an empty board, or one in a zero-sized viewport, returns the neutral camera
rather than dividing by zero.

## Level of detail

Zoom drives how much of a Bubble is drawn (`app/src/board/model.ts#lodFor`):

| Zoom | Level | What is drawn |
| --- | --- | --- |
| `< 0.15` | `dots` | Assets collapse to coloured dots. |
| `< 0.45` | `compact` | Assets become labelled chips. |
| `>= 0.45` | `full` | Assets render at their real size. |

This exists because of the zoom range. At 0.02x, every Bubble on a busy board is on
screen at once, and rendering hundreds of full media elements would be the difference
between a responsive board and a dead tab. So the threshold is a performance contract as
much as a visual one: **cost per Bubble must fall as the camera pulls back**.

## Culling

`app/src/board/geometry.ts#isVisible` and
`app/src/board/geometry.ts#viewportBounds` decide which Bubbles are in view, and
`app/src/board/store.ts#visibleBubbles` filters the document down to them. Only visible
Bubbles are mounted, so a board with thousands of Bubbles costs what the viewport
contains and not what the document contains.

A culled Bubble keeps its place in the document; it is simply not drawn.
`app/src/board/camera.ts#layerTransform` then places the surviving ones with a single CSS
transform on one layer, so panning and zooming move the whole board as one composited
surface rather than re-positioning every node.

## Panning

`app/src/board/camera.ts#panBy` is the pan: it takes a **screen-space** delta and divides it
by the zoom, because the camera is a point in board space. At 2x a 100 px drag crosses
50 board px, and a pan that ignored the zoom would slide the board at a different speed
than the pointer dragging it — the one thing that makes a pan feel broken rather than
responsive. The sign is the dragging hand's: the pointer moves right, the board follows,
so the camera moves left.

What *starts* a pan is `app/src/board/panning.ts#panStart`, and it is a function of the
button **and** what the press landed on:

| Press | On the empty surface | On a Bubble, asset or panel |
| --- | --- | --- |
| Left / primary | pan (and deselect) | the thing's own gesture — never a pan |
| Middle | pan | pan |
| Right / other | nothing | nothing |

**The middle button is pure navigation**, so it drags the space from anywhere. That
asymmetry is the point: left is how a Bubble or one of its assets is grabbed, so a left
press on one must reach that thing and not also drag the board out from under it.

Making the middle button work from anywhere needs two things the rule alone does not
say, and both live in `app/src/Board.tsx`: the press is handled in the **capture phase**
on the board root, because a Bubble, an asset and every panel stop their own
`pointerdown` and a handler on the surface would never see a press that landed on
anything; and a middle press is **stopped** before it reaches the pointer's target, or
the Bubble under it would begin dragging itself instead of the space.

## The grid

`app/src/board/camera.ts#gridStyle` sizes the background grid in board units so it
scales with the camera. A grid fixed in screen pixels would visibly shimmer while
zooming, which makes a large zoom range feel broken even when the geometry is correct.

## Proven by

`tests/board-camera.test.mjs` — the zoom anchoring, the framing, the pan maths and the
rule that decides which press pans where.
