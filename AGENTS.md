# Blackboard — project rules

The board is a static view (`dist/`) served by `api/server.js` on port **34001**. Two
facts govern everything about running it, and both are consequences of how the container
is built rather than of anything in this repository.

## The container has no boot hook, so nothing starts on its own

`moncho-cli` appends the agent's own entrypoint (`node /opt/moncho-cli/main.js`) to the
project image *after* the Monchofile's instructions, and a Monchofile may not declare a
`CMD` or `ENTRYPOINT`. So **nothing in this project is started when the container boots**,
and everything a previous session started dies with a restart. `EXPOSE 34001` only records
a port in the image metadata — Docker never launches anything.

The consequence to remember: **after a container restart the board is down.** Nothing
failed; it was never started.

## Boot sequence

Nothing starts on its own (above), so each session walks this list. It is idempotent end to
end: run it as written against a fresh container or one that has been up for hours.

1. **Install.** `npm ci` — after a fresh container or image rebuild `node_modules/` is
   empty, and nothing below works until it is not. Safe to re-run.
2. **The API server, on 34001.** `npm run ensure-serving` starts it detached and supervised,
   and does nothing if it is already up. Dev mode needs this too: Vite proxies `/api` here,
   so the board cannot load or save its document without it.
3. **The view.**
   - **Dev:** `npm run dev` — Vite serves `app/` on **5173** with hot reload, proxying `/api`
     to `localhost:34001` (per `vite.config.ts`). Open <http://localhost:5173>. No build step:
     `dist/` is not read in dev, and edits to `app/` reload in place.
   - **Production:** `npm run build` once, then `npm run ensure-serving` serves `dist/` on
     34001. Open <http://localhost:34001>. The build must have run at least once, because
     `dist/` is a build artifact and is gitignored — a fresh clone or rebuilt image has no
     view to serve until it has.
4. **From the host, publish the port you opened** — see below. Vite binds loopback only, so
   reaching dev from the host is `npm run dev -- --host 0.0.0.0` with
   `MONCHO_PUBLISH=5173:5173`; the built board needs `MONCHO_PUBLISH=34001:34001`.

`api/ensure-serving.js` checks the port before it acts, then starts `api/supervise.js`
detached, which restarts `api/server.js` if it ever exits. Do not start a second server by
hand — two bindings of one port is how a request ends up waiting out its timeout.
`npm run serve` is the bare foreground server, useful when you want to watch its log;
`npm run ensure-serving` is the one to leave behind.

## Reaching it from the host

The port must also be **published**, and `moncho-cli` publishes only what `MONCHO_PUBLISH`
names (put it in `.env.moncho`, which the runner sources):

```bash
MONCHO_PUBLISH=34001
```

Ports are fixed when the container is **created**, so an existing container only gains one
after `moncho-cli stop` and a fresh run — `docker start` replays the original argv.

## The realms, and how a change is finished

- **`app/`** is the React view; **`api/`** is the server; **`nudelblase/`** is the protocol
  realm (standalone, imports nothing from `app/`, and a test enforces that).
- **`docs/<domain>/<capability>/`** is the behavioural contract, and **`tests/`** proves it.
  A capability is finished only when a spec describes it and a test proves it;
  `tests/docs-realm.test.js` fails on any broken link between the three realms.
- Add or remove a spec → update `docs/index.yaml`. Reference code as `path#symbol` and
  tests as `path#case name`, both by exact name.
- Run `npm test` before calling anything done, and `node --check` on every JS file touched.

## Scratch work

`agent/` is gitignored and is the place for throwaway probes and helpers; the repository
root and the supported directories stay clean. A script that earned its place ships in
`api/` or `app/`; one that answered a single question is deleted.

## Writing

Prose in `docs/` and in code comments explains *why*, not *what* — the code already says
what. Match the surrounding voice: a comment that restates the next line is noise, and one
that explains a decision is the reason the file is readable in a year.
