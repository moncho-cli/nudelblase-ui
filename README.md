# nudelblase-ui

![The board: a Bubble in conversation with its agent, and a document the agent wrote rendered as an asset](./nudelblase.png)

The reference board for the **nudelblase protocol** — a small unit of work you hand to an
agent and get back changed.

A **nudelblase** is a place, a conversation, some assets, and a pointer to the agent that
serves it. This board is the *holder*: it draws them as **Bubbles** on an infinite 2D canvas,
polls each one's agent on its own interval, and merges the reply back into that Bubble alone.

```jsonc
{
  "id": "bub_3f9a1c", "version": "0.1.0", "type": "group",
  "x": -120, "y": 480,            // where the Bubble sits — the holder's, never the agent's
  "width": 320, "height": 220, "color": "#6f8cff", "label": "Analysis",
  "conversation": { "messages": [ { "id": "m1", "role": "user", "text": "hi" } ] },
  "assets": [ { "id": "a1", "kind": "text", "uri": "/asset/a1", "source": "agent" } ],
  "query": [ { "id": "q1", "kind": "fetch", "state": "requested", "uri": "/asset/a1" } ],
  "config": { "agentUri": "http://localhost:9001/agent", "pollMs": 3000, "autoPoll": true }
}
```

Three ideas carry the whole thing:

- **The holder is the one that polls.** No callback address, no push, no second channel —
  which is what lets an agent run anywhere, including behind a laptop that closes.
- **Assets are URIs, served by whoever created them.** The board resolves a relative URI
  against the *producing peer's* origin, verifies a `sha256:` address before drawing it, and
  caches the bytes under the digest — so a changed file is a miss, not a stale hit.
- **§6 is a piggyback.** When the agent needs something it asks in a *reply*, and the holder
  answers on the next poll it was making anyway. That is how an agent reads a file the user
  dropped on the board without the board opening a port for it.

## What's in the box

| Path | Role |
| ---- | ---- |
| `PROTOCOL.md` | **The protocol.** The normative document; the code follows it. |
| `nudelblase/` | The protocol realm: model, exchange, validation, digests, versioning. Imports nothing from `app/` — a test enforces that. |
| `nudelblase/skill/` | The agent skill: `SKILL.md`, `SERVICE.md`, and `runner.ts`, a complete reference agent with no dependencies and no build step. |
| `app/` | The React view: the canvas, the Bubbles, the asset widgets. |
| `api/` | The Node server: static `dist/`, `/api/board`, the token store, the optional mock demo. |
| `examples/agent.js` | A small agent to poll against. |
| `docs/<domain>/<capability>/` | The behavioural contract — prose plus machine-readable links to code and tests. |
| `tests/` | Executable proof of that contract. `npm test` runs it. |

A capability is finished when a spec under `docs/` describes it **and** a test proves it;
`tests/docs-realm.test.js` fails on any broken link between the three realms.

## Run it

```bash
npm ci                  # after a fresh container: node_modules/ is empty
npm run ensure-serving  # the API + view on :34001. Idempotent; safe to re-run.
```

**Nothing starts on its own.** The image has no boot hook — `EXPOSE 34001` only records a
port — so after a container restart the board is down, and nothing is broken: it was never
started. Run the line above.

Then either:

- **Dev** — `npm run dev` serves `app/` on **:5173** with hot reload, proxying `/api` to
  :34001 (the server above must be running). No build step.
- **Production** — `npm run build` once, and `:34001` serves `dist/`. The build must have run
  at least once, because `dist/` is a build artifact and is not in the repository.

| Command | What it does |
| --- | --- |
| `npm test` | The whole suite |
| `npm run typecheck` | `tsc --noEmit` |
| `npm run build` | Write the view into `dist/` |
| `npm run ensure-serving` | Start the server detached and supervised, or do nothing |
| `npm run serve` | The bare foreground server — right for watching its log |

### Reaching it from the host

Ports are fixed when the container is created, so this is a `MONCHO_PUBLISH` in
`.env.moncho` **plus a fresh run** (`moncho-cli stop && moncho-cli`); a restart will not add
one. Dev also binds loopback only, so `npm run dev -- --host 0.0.0.0`.

```bash
MONCHO_PUBLISH=34001:34001   # then open http://localhost:34001
```

## Point a Bubble at an agent

Set the agent once and a new Bubble inherits it; the card still overrides it.

```bash
cp .env.example .env    # every knob, documented, with its default
```

```bash
BLACKBOARD_AGENT_URL=http://localhost:9001/agent
BLACKBOARD_AGENT_TOKEN=your-token    # spent as Authorization: Bearer on the agent hop
```

**`.env` is the board's; `.env.moncho` is moncho-cli's** (the provider key, the model). The
runner sources the second and nothing here reads it. Every variable has a default, and a test
fails if `.env.example` and the code drift apart.

### `direct` or `proxy` — and what `localhost` means

`BLACKBOARD_AGENT_TRANSPORT` decides who makes the request, and that changes the meaning of
the URL you type:

| | Who fetches | `localhost:9001` means | Needs CORS on the agent | Token |
| --- | --- | --- | --- | --- |
| **`direct`** (default) | your browser | **your machine** — the URL means what you typed | yes | sent by the page |
| `proxy` | the container's server | the **container** (use `BLACKBOARD_HOST_GATEWAY` to remap) | no | stays server-side |

Either way a credential is **refused rather than sent** over plaintext to a host on the
network (§12) — use `https`, or a loopback URL. `BLACKBOARD_ALLOW_INSECURE_AGENT_AUTH` is the
loud development hatch for testing against a host-side plaintext agent; while it is on, the
board says so in the log, on `/api/config` and in the HUD. Never deploy it.

A token never enters a board document: the document is POSTed to the agent and autosaved to
disk, so a token in it would be mailed to the very peer it authenticates.

## The demo, and turning it on

Ten **scripted agents** ("mock paths") can make a board think and answer in seconds — no key,
no model, no second process. They are ordinary agents on the wire and the board never
special-cases them.

They are **off by default**, because a mock that answers on its own is a second opinion nobody
asked for:

```bash
BLACKBOARD_MOCKS=1 npm run ensure-serving
```

Off means the `/api/mock/*` routes are not mounted, so a Bubble pointed at one fails loudly on
its own — no saved document is rewritten.

## Writing an agent

`nudelblase/skill/` is the whole contract for the other side: read `SKILL.md` for the shape,
`SERVICE.md` for the exchange, and run `runner.ts` as a working example. `PROTOCOL.md` is
normative and finer-grained; the skill is the short version. The reference agent in
`examples/agent.js` is the smallest thing that answers a poll.
