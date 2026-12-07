# Blackboard

An infinite 2D board of **Bubbles**. A Bubble is a positioned JSON-canvas-like object
whose centre is a `conversation` and whose `assets` hang around it, plus a `config`:

```jsonc
{
  "id": "bub_3f9a1c", "version": "1.2.0", "type": "group",
  "x": -120, "y": 480,          // where the Bubble sits on the board
  "width": 320, "height": 220, "color": "#6f8cff", "label": "Analysis",
  "conversation": { "messages": [ { "id": "m1", "role": "user", "text": "hi" } ] },
  "assets": [ { "id": "a1", "kind": "image", "uri": "http://localhost:9001/chart.svg", "angle": 0, "distance": 260 } ],
  "config": { "agentUri": "http://localhost:9001/", "pollMs": 3000, "autoPoll": true }
}
```

The board holds many Bubbles, each pointed at its own agent — local or remote — and each
polled on its own interval, so a slow one never blocks the others. Zoom runs `0.02x`–`20x`
with viewport culling and level-of-detail, so a large board stays cheap.

## Layout

| Path | Role |
| ---- | ---- |
| `app/src/board/` | The model, geometry, reducer, polling and layout |
| `app/src/` | The React view: `Board.tsx`, `App.tsx`, styles |
| `api/` | The Node server: `server.js` (static + `/api/board` + `/api/agent`), `board-store.js` |
| `examples/agent.js` | A reference agent to poll against |
| `tests/` | Executable proofs, run with `npm test` |
| `docs/` | The behavioural contract, one directory per capability |

## Development

```bash
npm ci            # install from the lockfile
npm run build     # write the view into dist/
npm test          # run the suite
npm run typecheck # tsc --noEmit
node api/server.js  # serve dist/ and the API on $PORT (default 34001)
```

`npm run dev` starts Vite with `/api` proxied to `http://localhost:34001`, so the app
server must be running beside it for the board to load and save.

## Viewing the board

Two things have to be true and **neither is automatic**:

1. **The server must be running.** `EXPOSE 34001` in the `Monchofile` only records the
   port in the image metadata — Docker never launches anything, and this project's
   `Monchofile` may not declare a `CMD`, so nothing starts `api/server.js` for you.
2. **The port must be published to the host.** `moncho-cli` runs the agent's container
   without `-p`, so port 34001 is not mapped to the host by default.

### Start the server

Detached, inside the already-running container, **supervised** so it stays up:

```bash
docker exec -d $(docker ps -q --filter label=moncho.workspace) sh -c 'cd /app && npm run build && npm run supervise'
```

`npm run build` is included because `dist/` is gitignored: after a fresh clone or a
rebuild of the image there is no view to serve until it has been built once.

`npm run supervise` runs `api/supervise.js`, which starts `api/server.js` and starts it
again if it ever exits — so a crash, a stray signal or an accidental `kill` does not leave
the board dark. `npm run serve` is the plain foreground server, right for `npm run dev`;
`npm run supervise` is the one to leave running in the container.

### Reach it from the host

**Publish the port from the start** — the cleanest route, and the one the runner provides.
`moncho-cli` reads `MONCHO_PUBLISH` from the environment it is launched with (so it can live
in `.env.moncho`, which the runner sources). A bare port publishes on loopback:

```bash
echo 'MONCHO_PUBLISH=34001' >> .env.moncho
moncho-cli stop && moncho-cli        # ports are fixed at container creation — a restart alone will not add one
# then open http://localhost:34001
```

The value may be `PORT`, `HOST:CONTAINER` or `IP:HOST:CONTAINER` (each with an optional
`/tcp|/udp`). Anything else is refused by name rather than silently dropped. **Ports are
fixed when the container is created**, so an existing container that was created without
`-p` only gains one after `moncho-cli stop` and a fresh run.

**If the host can route to the Docker bridge** (Linux), the container IP is reachable
directly and no publishing is needed:

```bash
docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' \
  $(docker ps -q --filter label=moncho.workspace)
# then open http://<that-ip>:34001
```

**Otherwise** (Docker Desktop on macOS or Windows), run a forwarder as its own container,
which gets a real published port and reaches the agent container over the bridge:

```bash
docker run --rm -d -p 34001:34001 alpine/socat \
  tcp-listen:34001,fork,reuseaddr \
  tcp:$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' \
        $(docker ps -q --filter label=moncho.workspace)):34001
# then open http://localhost:34001
```

Stop the forwarder with `docker stop` on the container it created, or find it by the
published port with `docker ps --filter publish=34001`.

## The mock demo, and turning it on

The board ships with ten **scripted agents** ("mock paths") so a board can show a Bubble
thinking and answering within seconds — no key, no model, no second process. They are
ordinary agents on the wire and the board never special-cases them.

They are **off by default**, because the board is for talking to real agents: a mock path
that answers on its own is a silent second opinion nobody asked for. Turn the demo **on**
with `BLACKBOARD_MOCKS` when you want it:

```bash
BLACKBOARD_MOCKS=1 npm run ensure-serving   # or put it in the board's own .env
```

Any spelling of yes (`1`, `true`, `on`, `yes`, `enabled`) counts; anything else, including
unset, leaves the demo off. Off means the `/api/mock/*` routes are **not mounted**, so a
Bubble still pointed at one fails loudly on its own instead of being quietly served — no
saved document is rewritten. A new Bubble is then created blank, with no agent, ready for you
to point `config.agentUri` at your own agent.

### Agent tokens

A Bubble may need a credential. Set it in the Bubble's **agent** card, beside the URL; it is
stored on the server (`data/agent-tokens/`), never in the board document — the document is
POSTed to the agent and saved to disk, so a token in it would be mailed to the very peer it
authenticates and written in plaintext on every autosave. The proxy attaches it as
`Authorization: Bearer <token>` on the agent hop (`PROTOCOL.md` §9), and the view can only
learn *whether* a token is set, never read it back.

A credential is refused rather than sent over a **plaintext** hop to a host on the network:
use `https`, or a loopback `agentUri` such as `http://localhost:9000/`. The refusal is loud,
on that one Bubble, naming the reason.

### Set the agent once, in the environment

Pointing every Bubble at one agent by hand is friction. Set both once instead:

```bash
BLACKBOARD_AGENT_URL=http://localhost:9001/agent   # a new Bubble points here
BLACKBOARD_AGENT_TOKEN=your-token                  # spent on the agent hop
```

The URL is a **default for a new Bubble** — a saved Bubble keeps its own `agentUri`, and the
card still overrides it. The token is a **fallback**: it is read server-side at the hop and
never enters a document, and a token set on one Bubble's card wins over it. The `§12` rule
binds both alike, so an environment token is refused over a plaintext non-loopback hop too.

### The board's .env

There are two environment files here and they are not the same thing. `.env.moncho` belongs to
`moncho-cli` — *the agent*: the provider key, the model, the context window. The runner sources
it and nothing in this project reads it.

The board's own knobs — `PORT`, `RESTART_MS`, `BLACKBOARD_MOCKS`, `BLACKBOARD_AGENT_URL`,
`BLACKBOARD_AGENT_TOKEN`, the two data paths — live in **`.env`**, which `npm run ensure-serving`
and the other entry points load for you. `cp .env.example .env` is the whole setup:

```bash
cp .env.example .env   # every variable is documented inside, with its default
```

A real environment variable always wins over the file, so something passed with `docker -e` is
never overridden by a stale line. The file is gitignored (it may hold a token); the example
beside it is committed, and a test fails if the two drift apart.

## Talking to an agent

The view POSTs each Bubble to its own `config.agentUri` every `config.pollMs` and merges
the reply back into that Bubble alone. A reply may append a conversation message, add an
asset, or both:

```jsonc
{
  "conversation": { "messages": [ { "role": "agent", "text": "added the chart" } ] },
  "assets": [ { "uri": "http://localhost:9001/chart.svg", "kind": "image" } ]
}
```

Position, lock state and selection are the view's, and survive a merge: an agent cannot
move a Bubble. Run the reference agent with `node examples/agent.js` and point a Bubble's
agent url at it.

### Where the agent request is made, and why `localhost` is not the host

The board never fetches the agent from the page. `app/src/board/merge.ts#pingAgent` POSTs the
Bubble to `/api/agent` **on the board's own origin** — so no agent needs CORS — and the
container's server makes the real request to the `agentUrl` in the body
(`api/server.js#handleAgent`). The fetch therefore happens **inside this container**, which
decides what `agentUrl` has to say:

| The agent runs… | `agentUrl` that works |
| --- | --- |
| in this container | `http://localhost:<port>/` |
| on the host, over TLS | `https://host.docker.internal:<port>/` |
| on the host, plaintext | `http://host.docker.internal:<port>/`, **with no token** |

- **`localhost` is the container's own loopback**, not the host's. A server you started on your
  machine is not at `localhost` from here. Use `host.docker.internal` (it resolves to the
  Docker bridge gateway, `172.17.0.1`), and have the agent bind `0.0.0.0` rather than
  `127.0.0.1` on the host, or it will refuse the gateway just as it refuses anything else.
- **A token cannot ride a plaintext hop to `host.docker.internal`.** `PROTOCOL.md` §12 says a
  credential MUST NOT cross an untrusted network in the clear, and
  `api/server.js#credentialSafeFor` enforces it: that URL is refused with a 400 naming the
  reason. So a host agent either speaks `https`, or carries no `BLACKBOARD_AGENT_TOKEN`.
- **The reference agent is the easy case** — `node examples/agent.js` inside this container
  answers on `http://localhost:9001/`, where the token is allowed.
