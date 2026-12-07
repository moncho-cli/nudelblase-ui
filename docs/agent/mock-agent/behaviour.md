# The mock agent

`api/mock-agent.js` serves one scripted path as if it were a real agent, and
`api/mock-assets.js` serves the bytes it names. This is the server half of the demo
described by the mock-path catalogue (`docs/board/mock-path-catalogue/behaviour.md`).

## An ordinary agent, in the same process

The mock is not special-cased anywhere in the board. It is reached through the ordinary
proxy like any other agent (`api/server.js#createBlackboardServer`), a Bubble points at it
with an ordinary `config.agentUri`, the view polls it on the ordinary schedule and merges
the reply by the ordinary rules. The only thing unusual about it is that the cheapest honest
place for a demo agent is the server the board is already talking to — so it is mounted
there, under the prefix the catalogue owns (`api/mock-agent.js#matchMockRoute`), and a
router of its own (`api/mock-agent.js#createMockRouter`) so a test can mount the very same
thing on a bare server.

## The beats, and why the timing is the demo

The shape is the one the reference agents already use — an acknowledgement, then a result
with an asset (`examples/agent.js`) — stretched across the polling loop
(`api/mock-agent.js#beatFor`):

1. nothing has been asked, or the turn is answered → `204`, nothing to add;
2. the user's word is the newest → *think*, then the acknowledgement line;
3. the acknowledgement is the newest → *think*, then the result and its asset.

Which beat comes next is read **from the transcript that arrived**, not from a count of the
agent's own lines. That distinction is load-bearing: the holder's merge dedupes agent
messages by role *and* text (`nudelblase/exchange.ts#mergeMessages`), so a user who asks the
same question twice has the second acknowledgement folded into the first — and a count would
read "no acknowledgement yet" for ever, leaving the Bubble working without end. Asking the
transcript two direct questions instead gives an answer the merge cannot lose, because a
replay of an already-present line is exactly the case the merge makes a no-op of.

The pauses are what make it read as an agent rather than an echo. The board shows a Bubble
as working for as long as its request is open (`app/src/board/useAgentPolling.ts#useAgentPolling`),
so a reply that arrived instantly would never be *seen* to think. The path's `thinkMs` is
therefore served as a real delay (`api/mock-agent.js#answerMock`), and the answer beat is
half of it, because work that is nearly done should read as almost finished.

Every path's `thinkMs` sits inside **2–3s**
(`app/src/board/mockPaths.ts#MockPath`), which is the band a Bubble reads as working rather
than stalled: below it the thinking is over before it registers, and above it the Bubble
looks wedged. A path outside that band would give the demo the exact failure it exists to
avoid, so the catalogue test asserts the band rather than a bare floor.

## No state, and why that is not a shortcut

The agent holds nothing between polls. It decides from the nudelblase it was handed, which
is just what the skill says an agent does ("an agent holds no state about the board",
`nudelblase/skill/SKILL.md`). That is also what makes it idempotent for free: the same
question produces the same two lines, so a repeated poll merges as a repeat rather than
growing the conversation.

## The asset channel is the agent's own side

An asset **is** its URI, and whoever names one serves it
(`nudelblase/protocol.ts#CHANNELS`). So the mock serves its own bytes
(`api/mock-agent.js#createMockRouter`), which is the protocol rule honoured rather than a
convenience — and the reason a URI it did not resolve would show as an *unreachable* tile
rather than a missing one. The drawing is a function of the seed, and the seed of the
message, so the picture is about what was asked and never shuffles under a reload
(`api/mock-assets.js#renderFigure`).

A text asset is served as markdown with the asked words substituted
(`api/mock-assets.js#renderDocument`), because a review that did not say what was reported
would be a blank form. The media type and the bytes are decided together
(`api/mock-assets.js#renderMockAsset`) so a route cannot serve one path's document as an
image by guessing from the other.

## The switch, for a board pointed at a real agent

The demo is **off by default**, because the board is for talking to real agents and a mock
path that answers on its own is a silent second opinion nobody asked for. It is opt-in for
the case it exists for — showing what a served agent looks like with no key, no model and no
second process. `BLACKBOARD_MOCKS` is the switch (`api/server.js#mocksEnabled`), and any
spelling of "yes" (`1`, `true`, `on`, `yes`, `enabled`) turns it on.

Off means **not mounted**, and that is the substance of the rule rather than an
implementation detail: `/api/mock/*` then falls through to the ordinary unknown-endpoint
`404` instead of answering. A Bubble still pointed at a mock therefore *fails loudly on its
own* — which is honest, and the alternative, quietly answering as if it were the user's
agent, is the failure this switch exists to remove. Nothing rewrites a saved document to
achieve it; a board keeps whatever `agentUri` it already had.

**The server owns the switch, and the view reads it.** The variable is parsed in one place
and published on `GET /api/config` (`api/server.js#createBlackboardServer`), because the
server is what actually mounts the routes: a view that decided for itself could assign a
new Bubble a mock path the server refuses to serve, and the Bubble would sit answering
nothing. A new Bubble is therefore built from that answer — a scripted path when the demo is
on, and a blank Bubble with no agent when it is off (`app/src/Board.tsx#Board`).

## A catalogue defect must be loud

The reply is validated before it is returned (`nudelblase/validate.ts#validateReply`),
because the skill makes validating the agent's job and because the holder merges leniently:
a malformed patch is dropped silently, so a typo in a path's asset would surface as a Bubble
that quietly never gets its chart. Here it comes back as a `500` naming the field
(`api/mock-agent.js#exchange`).

## Proven by

`tests/mock-agent.test.mjs` — the beats, the pace, the assets over real HTTP, and the mount
reached through the blackboard server's own proxy.
