# Tests realm

Executable proof that the code honours the documents under `docs/`.

## What lives here

Only tests that must run on every change. A one-off probe belongs in `agent/utils/`
instead — it is untracked and costs the project nothing.

```
tests/
  README.md                     <- you are here
  docs-realm.test.js            <- the enforcer: keeps docs, code and tests linked
  board-model.test.mjs          <- document shape, geometry, agent merge, the reducer
  board-camera.test.mjs         <- pan/zoom, culling, screen-space maths
  board-persistence.test.mjs    <- GET/PUT /api/board, disk, normalisation
  agent-roundtrip.test.mjs      <- the agent wire protocol over real HTTP
  agent-scheduling.test.mjs     <- which Bubble is due to be pinged
  mock-agent.test.mjs           <- the scripted mock paths and the agent that serves them
    static-serving.test.mjs       <- the shell, its assets and the SPA fallback
    server-supervisor.test.mjs    <- the server is restarted if it exits
  nudelblase-protocol.test.mjs  <- the protocol: version, the config split, channels
  nudelblase-exchange.test.mjs  <- the reply shape and the merge rules
  nudelblase-validate.test.mjs  <- the shipped validator: what conforms, what does not
  content-store.test.mjs        <- publishing a dropped file at a fetchable URI
```

## Conventions

- **`node:test` + `node:assert/strict`**, no third-party runner. Run everything with
  `npm test`.
- **Import the real source.** Tests import the `.ts` modules directly — Node 22 strips
  the types — so a test exercises what actually ships, not a copy. Paths are relative
  from `tests/` (`../app/src/board/...`).
- **Name the case after the capability it proves.** `it('grows the ring only once
  assets would crowd')` says what is guaranteed. `it('works')` proves nothing and
  cannot be referenced by a spec.
- **Bind to ephemeral ports.** A test that needs a server calls `listen(0)` and reads
  the assigned port, so two runs never collide and no test can hang waiting on a stale
  process.
- **No fixed sleeps.** Drive time by passing `now` into the code under test, the way
  `agent-scheduling.test.mjs` does, rather than waiting for a real clock.

## The link to `docs/`

Every test file is referenced by at least one spec under `docs/`, as
`tests/<file>#<exact case name>`. That reference is a link, not decoration:
`tests/docs-realm.test.js` fails if a case name is renamed without updating the spec,
so the documents cannot drift away from the proof.

## The enforcer's own exemptions

`docs-realm.test.js` cannot reference itself without circularity, so it is exempt from
the "every test file is referenced" rule. That exemption is the only one, and it is
listed explicitly in the test.
