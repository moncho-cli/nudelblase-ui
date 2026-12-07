# Blackboard

An infinite 2D board of **Bubbles**. A Bubble is a positioned JSON-canvas-like object
whose centre is a `conversation` and whose `assets` hang around it, plus a `config`:

```jsonc
{
  "id": "bub_3f9a1c",
  "x": -120, "y": 480,          // where the Bubble sits on the board
  "conversation": { "messages": [ { "id": "m1", "role": "user", "text": "hi" } ] },
  "assets": [ { "id": "a1", "url": "http://localhost:9001/chart.svg", "angle": 0, "distance": 260 } ],
  "config": { "title": "Analysis", "agentUrl": "http://localhost:9001/", "pollMs": 3000, "autoPoll": true }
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

## Talking to an agent

The view POSTs each Bubble to its own `config.agentUrl` every `config.pollMs` and merges
the reply back into that Bubble alone. A reply may append a conversation message, add an
asset, or both:

```jsonc
{
  "conversation": { "messages": [ { "role": "agent", "text": "added the chart" } ] },
  "assets": [ { "url": "http://localhost:9001/chart.svg", "kind": "image" } ]
}
```

Position, lock state and selection are the view's, and survive a merge: an agent cannot
move a Bubble. Run the reference agent with `node examples/agent.js` and point a Bubble's
agent url at it.
