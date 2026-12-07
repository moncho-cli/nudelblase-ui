# The mock path catalogue

A **mock path** is a scripted agent: a name, an accent, the lines it says and the asset it
produces. The board is a demo of the *protocol*, not of a model, and the catalogue is what
lets that demo be convincing with no key, no model and no second process to start — a
Bubble is born behaving like one served by a real agent, because on the wire it is one.

## What the catalogue is, and what it is not

It is data: ten paths, each describing *what it produces* rather than how to produce it
(`app/src/board/mockPaths.ts#MOCK_PATHS`). A path's asset is stated as a figure — a style,
a caption and a series of numbers (`app/src/board/mockPaths.ts#MockFigure`) — or as the
markdown a document is made of (`app/src/board/mockPaths.ts#MockAssetSpec`), and the
drawing of that data is the server's (`api/mock-assets.js#renderMockAsset`).

What it is **not** is part of the nudelblase protocol. The protocol carries what was
*said*, not how it was produced, so a mock path is simply one producer among others. Every
part of the demo is therefore expressed in ordinary protocol terms, and a Bubble assigned a
path is indistinguishable — to the view, the poll loop and the merge — from one pointed at
a real agent. A mock the board had to know about would be a worse demo, because it would
prove nothing.

## Why the name is the indicator

A path carries a `title` that is written straight onto the Bubble's `label`
(`app/src/board/mockPaths.ts#mockBubbleInput`), and on a demo board the label is the only
affordance there is: glancing across a board tells you which script each Bubble runs —
"Metrics" wants a trend, "Incident review" wants a write-up. That is why a path is defined
by a human-readable name and a one-line `blurb` rather than by an opaque id, and why the
catalogue's names are distinct.

## The ten, and why they are a spread

Seven draw a figure and three write a document, and the tints come from the same six the
Bubble toolbar offers (`app/src/board/BubbleToolbar.tsx`) so an assigned path is also a
colour a user could have chosen themselves. The `thinkMs` of each path is deliberately not
the same: the board shows a Bubble as working for as long as its request is open
(`app/src/board/useAgentPolling.ts`), so the spread in thinking time is what makes two
Bubbles feel like two agents rather than one script run twice.

Every path stays inside **2–3s**, and that band is the demo rather than a detail. Below it
the thinking is over before it registers, and a Bubble that answers instantly does not look
like an agent thinking — it looks like a script. Above it a Bubble reads as wedged, which is
the failure this whole pass exists to fix. The spread within the band keeps the ten from
being one agent run ten times.

## Assignment

Adding a Bubble is the only moment a path is chosen. There is **one** way to add one — the
HUD's **+ bubble** button — and it builds the Bubble with
`app/src/board/mockPaths.ts#mockBubbleInput`, which names it, tints it and points
`config.agentUri` at the mock's route for that path
(`app/src/board/mockPaths.ts#mockAgentUri`). Choosing itself is
`app/src/board/mockPaths.ts#pickMockPath`, which takes its randomness as a parameter so the
choice can be pinned in a test.

Assignment happens only while the demo is being served, and **the demo is off by default**:
it is opt-in, because a board pointed at real agents must not be handed scripted ones
(`docs/agent/mock-agent/behaviour.md`). With the demo off a new Bubble is created blank
rather than attached to a path. The catalogue itself is unchanged by that: the switch
decides whether a path is *chosen*, never what a path is.

Nothing re-assigns a path afterwards. A Bubble loaded from a saved board carries its own
label and its own agent, and the catalogue only ever *reads* one back out of a URI
(`app/src/board/mockPaths.ts#mockPathForAgentUri`) — it never rewrites a document it did not
create.

## The asset's address carries the question

An asset *is* its URI as far as the merge is concerned
(`nudelblase/exchange.ts#mergeAssets`), and the route that serves a mock's bytes is
stateless — it is asked for an address and nothing else. So the turn and the user's words
travel inside the URI (`app/src/board/mockPaths.ts#mockAssetUri`), which gives the identity
two properties for free: a second question is a second asset, and the *same* question polled
twice is the same asset rather than a twin on the ring.

The variation in a drawn figure is a function of those words
(`app/src/board/mockPaths.ts#seedFrom`), never of `Math.random`: a chart about your message
must look like it, and a repaint or a reload must not shuffle the picture under you.

## Proven by

`tests/mock-agent.test.mjs` — the catalogue's shape, the pure helpers, and the decision a
new Bubble is born with.
