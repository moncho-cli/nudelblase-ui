# nudelblase-ui

![The board: a Bubble in conversation with its agent, and a document the agent wrote rendered as an asset](./nudelblase.png)

The reference board for the **nudelblase protocol** — a small unit of work you hand to an
agent and get back changed.

A **nudelblase** is a place, a conversation, some assets, and a pointer to the agent that
serves it. This board is the *holder*: it draws them as **Bubbles** on an infinite 2D canvas,
polls each one's agent on its own interval, and merges the reply back into that Bubble alone.

```jsonc
{
  "id": "bub_3f9a1c", "version": "0.1.1", "type": "group",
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
- **The agent asks for what it needs in its reply.** There is no second channel and no port
  opened for it: an agent that needs a file asks on a poll, and the board answers on the next
  one it was already making. That is how an agent reads a file the user dropped on the board.

## Moncho, and other agents

This protocol grew out of **Moncho**, the agent that runs in this container. Nudelblase was
designed alongside it, and Moncho is its first implementation and, today, the only one.

`PROTOCOL.md` exists so that stops being true. It is normative, versioned and self-contained,
which is the whole point: an agent implemented from that document alone — any language, any
host, no shared code — is a first-class peer. Nothing in this board assumes Moncho. A Bubble is
pointed at a URL, and whatever answers there is asked exactly the same questions.

So to bring another agent in, the seed is the document, not this repository.

## What's in the box

| Path | Role |
| ---- | ---- |
| `PROTOCOL.md` | **The protocol.** The normative document; the code follows it. |
| `nudelblase/` | The protocol realm: model, exchange, validation, digests, versioning. Imports nothing from `app/` — a test enforces that. |
| `nudelblase/nudelblase-agent/runner.ts` | A complete agent in one file — no dependency, no build step. The smallest working example, and the conformance subject the tests drive. |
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

**`PROTOCOL.md` is the seed.** It is normative and self-contained, and an agent written from it
alone is a first-class peer — that is the intended way to integrate a new one, and the reason
the document is a document rather than a library.

It also ships as an **agent skill**, so a coding agent can pick it up the way it picks up any
other capability:

```bash
npx skills add moncho-cli/nudelblase-ui
```

That installs `nudelblase-agent` — the frontmatter in
`nudelblase/nudelblase-agent/SKILL.md` is what makes it discoverable, and
`skills.sh.json` names the container the CLI should search. The skill is the same contract as
`PROTOCOL.md`, addressed to a reader that is about to write an agent rather than one reading
the spec end to end.

Two worked examples, both small:

- `nudelblase/nudelblase-agent/runner.ts` — a complete agent in about forty lines, no dependency, no build
  step. The tests hold it to `PROTOCOL.md`, so it is the closest thing to an executable reading
  of the spec.
- `examples/agent.js` — the smallest thing that answers a poll.

Then point a Bubble's `config.agentUri` at yours. If it is not a Node project, ignore both
files: nothing they contain is required by the protocol, and neither is imported by this board.

## Contributing

**Pull requests are closed for now** — the protocol is still moving, and the shape of a change is
easier to agree on before there is a patch to review. Please **open an issue** instead: a bug, a
question, or a case the protocol does not cover is genuinely useful, and a good issue is the
fastest way to influence where this goes.

## License

MIT — see [LICENSE](./LICENSE).

The software is provided **as is**, without warranty of any kind. That is not a formality worth
skipping past: this board is a demo implementation of a protocol that is still at `0.x`, it polls
whatever URL you point it at, and it is **not** hardened for untrusted input or for production.
You run it at your own risk.

The protocol document (`PROTOCOL.md`) and the code here are one project's implementation of an
open idea. Nothing in the licence grants rights to anyone's trademarks, and a peer that
implements the protocol is an independent work — see "Moncho, and other agents" above.
