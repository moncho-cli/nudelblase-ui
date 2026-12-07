# The board's environment

There are two environment files in this project and they are not the same thing. `.env.moncho`
belongs to `moncho-cli` — *the agent*: the provider key, the model, the context window. The
runner sources it, it is gitignored, and nothing in this project reads it. **`.env`** belongs
to *the board*: the port it binds, the agent a new Bubble points at, and where its data lives.
This capability is that second file, and the example that documents it.

## The example is a promise, so a test holds it to the code

`.env.example` exists to be copied (`cp .env.example .env`) and every variable in it has a
working default, so an empty `.env` is a working board. What makes it worth having is that it
can be trusted, and the only thing that keeps an example from rotting into a lie is a check:
`tests/env-file.test.mjs` compares the set of variables `api/` actually reads against the set
`.env.example` sets, and fails when they differ — a new variable in the code without a line in
the example is a failing test, not a stale document.

Node's own `NODE_*` variables are excluded from that comparison. They are Node's contract, not
the board's; the one the code reads (`NODE_TEST_CONTEXT`, in `api/env.js`) is a guard against
a developer's `.env` leaking into a test, and a user never sets it by hand.

## Loading it, and the two rules that make it safe

`api/env.js#loadEnvFile` reads the file, and the three entry points import it **first** —
`api/server.js`, `api/supervise.js`, `api/ensure-serving.js` — so the file is read before
anything reads a variable.

Two properties are deliberate, and both were established by probe rather than assumed:

- **A real environment variable wins.** `process.loadEnvFile` does not overwrite a variable
  that is already set, so `docker -e BLACKBOARD_AGENT_TOKEN=…` is never silently replaced by a
  stale value on disk. That is the safe direction: the file fills gaps, it does not overrule
  the person who started the process.
- **A missing file is not an error.** The board is expected to run with no `.env` at all, so
  absence is a return value rather than a throw.

The loading is skipped while tests run (`NODE_TEST_CONTEXT`), so a developer's local `.env`
cannot leak a real token into an assertion that expects none.

## The .env never ships

`.env` may hold `BLACKBOARD_AGENT_TOKEN`, so `.gitignore` ignores it while the example beside
it stays committed. A `.env` that could be committed is a token that eventually is — the same
reasoning `docs/agent/agent-credential/behaviour.md` gives for keeping a token out of the
board document, applied to the file instead of the payload.

## Proven by

`tests/env-file.test.mjs` — the example agrees with the code, the loading fills gaps without
overriding, a missing file is harmless, and the real file stays out of git.
