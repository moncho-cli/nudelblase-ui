# Agent wire protocol

Each Bubble may name an agent in `config.agentUri`
(`app/src/board/model.ts#BubbleConfig`), and the view POSTs that Bubble to it on a
schedule, merging whatever comes back.

## The decision that shapes this: pull, not push

The agent does **not** connect to the board. The board connects to the agent.

That inverts the obvious design, and it is deliberate. A push model needs the agent to
reach the browser: it needs an inbound endpoint, an address the browser can resolve, and
CORS negotiated. A local agent on `localhost:9000` behind a remote board cannot do that
at all. Under pull, the agent is a plain HTTP server that answers a POST — no discovery,
no handshake, no CORS — and the same code works whether the agent is on the same laptop
or across a network. The board does not need to know which it is.

It also means an agent holds no state about the board. It receives a Bubble, returns a
patch, and forgets. Two boards can share one agent, and an agent that is restarted loses
nothing.

## The exchange

The board sends the whole Bubble as JSON to `config.agentUri` and expects a patch
(`app/src/board/merge.ts#AgentBubblePatch`) — partial by design, merged by the rules in
the agent-merge capability. `app/src/board/merge.ts#pingAgent` performs the call.

Everything an agent can do follows from the patch: it can talk into the conversation
(`messages`), hang assets (`assets`), and adjust its own configuration (`config`). It
cannot move the Bubble, because the merge drops position.

## The session header — one port, many Bubbles

The board sends the Bubble's own id with every request, in a header
(`nudelblase/protocol.ts#SESSION_HEADER`, `x-nudelblase-id`), and the proxy forwards it
untouched.

The `id` is already in the body, so this is not new information — it is the same fact placed
where an agent can act on it **without parsing anything**. That is the whole reason it
exists: an agent attached to a dozen Bubbles serves them all from one port, and it has to
decide *which session* a request belongs to before it can read the body. A JSON body is not
available until it has been read and parsed, which makes it useless as a routing key.

The header is **optional**, and the body's `id` stays the fallback: a peer that omits it is
still speaking the protocol, so a recipient must never refuse a request for lack of it. That
is why adding it was a minor version bump and not a major one.

## The proxy

`app/src/board/merge.ts#pingAgent` posts to `/api/agent`, and the server forwards to the
real `agentUri` (`api/server.js#createBlackboardServer`). The extra hop exists so that an
agent which does not send CORS headers — the normal case for a plain local server — is
still reachable from the page.

`app/src/board/merge.ts#agentEndpoint` validates the URL first and returns `null` for
anything that is not a usable http/https URL, so a typo in a config field is a Bubble
with no agent rather than a request to somewhere unintended. The proxy enforces the same
rule, so the client is not the only gate.

## Failure is per-Bubble and quiet

- **An unreachable agent is reported as a proxy failure**, not as a broken board.
- **An agent error status is surfaced rather than hung on** — the request ends and the
  Bubble records the error.
- **An empty `204` answer means "no change"**, which is how an agent says it has nothing
  to add without inventing a patch.
- **A malformed reply changes nothing**, and the next poll asks again.
- **A request already in flight blocks the next ping** (see the polling-schedule
  capability), so a slow agent is never piled on top of.

None of this stops the other Bubbles: each has its own agent, own URL and own timetable,
so one dead agent is one Bubble with an error, not a board that stalls.

## The reference agent

`examples/agent.js` is a small agent that attaches and does the two-reply pattern — an
acknowledgement, then a result with an asset. It is the shape to copy.
`tests/agent-roundtrip.test.mjs` drives the real client, the real proxy and a real agent
server, so the protocol is proven end to end and not against a stub.

## Proven by

`tests/agent-roundtrip.test.mjs`.
