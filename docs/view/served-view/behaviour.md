# Served view

The Node server owns one job the board cannot do for itself: handing the browser a
runnable application. `api/server.js#createBlackboardServer` serves the built view out of
`dist/` and answers `/api/board` and `/api/agent` beside it, from the same origin.

## The contract

- `GET /` returns the built shell as `text/html`.
- Every asset the shell references resolves through the same server, with a content type
  matching its extension — the bundle as `text/javascript`, the stylesheet as `text/css`.
- **Any other path falls back to the shell.** The board is a single-page app, so a deep
  link must reach the application and let it route, rather than meeting a 404 from a
  server that only knows about one HTML file.
- A path that tries to climb out of the served directory is clamped back inside it, so a
  traversal cannot read a file the board was never meant to expose.
- A missing build is reported as `404` with a message naming `npm run build`, instead of a
  crash or an unreadable empty page.

## Why the served directory is a parameter

`api/server.js#createBlackboardServer` takes an optional `distDir`, defaulting to `dist/`
under the working directory. `dist/` is a build artifact and is not in the repository, so a
constant would make the serving logic untestable on a clean checkout — the test would have
to run `npm run build` first, and a broken build would then surface as a failing serving
test rather than as itself. The parameter lets the proof serve a temporary directory that
mirrors a real build's shape.

Same reasoning as the wire protocol: the behaviour that matters is what the caller may rely
on, and it should not require a particular machine state to observe.

## Why this is worth a spec of its own

Every other capability in this project is proved by an assertion about a value. This one is
different: it is the difference between a working board and a blank page, it depends on
files that are not in the repository, and it is the thing most likely to break when the
build changes. A board whose API answers perfectly while the shell never arrives looks
entirely healthy to the rest of the suite.

## Proven by

`tests/static-serving.test.mjs`.
