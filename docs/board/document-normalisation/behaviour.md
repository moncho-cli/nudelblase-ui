# Document normalisation

Whatever arrives at the board — a saved file, a hand-edited one, an agent's reply, a
document written by an older build — is put through
`app/src/board/factory.ts#normalizeBoard` before anything reads it.

## Why this exists

The board document is the one thing that outlives a build. A file written last week
meets code that has moved on since. Without a normaliser, every consumer would need its
own defensive `??` chain, and the first one that forgot would be a crash on load rather
than a degraded load.

So the rule is: **a document is normalised at the boundary, and the rest of the code
trusts the type.** `app/src/board/model.ts` states the shape; the normaliser is the only
place that tolerates it being wrong.

## Guarantees

- **Never throws on document input.** `normalizeBoard` accepts `unknown` and always
  returns a usable `Board` (`app/src/board/factory.ts#emptyBoard` supplies the fallback).
  Feeding it `null`, a string, a number or an empty object yields an empty board rather
  than an exception — a hostile file must not take the app down.
- **Missing collections become empty ones.** Absent `objects` becomes `[]`; absent
  `camera` becomes the neutral camera; absent `config` becomes
  `app/src/board/model.ts#DEFAULT_BOARD_CONFIG`.
- **Every nested Bubble, Asset and message is normalised too**, so a single malformed
  object in an otherwise fine document is repaired rather than rejecting the whole file.
- **Unrecognised input is dropped, not invented.** A non-array `objects`, or an entry
  that is not an object, is discarded. The normaliser completes what is missing; it does
  not fabricate content the user never wrote.
- **The result is a value the model's types describe honestly** — which is what lets the
  server (`api/board-store.js#readBoard`) and the view call one function each and share
  it.

## Where it is applied

- `api/board-store.js#readBoard` — on everything read off disk.
- `api/board-store.js#writeBoard` — so a bad in-memory board cannot be persisted.
- `app/src/board/useBoard.ts#useBoard` — on the document fetched from the API.

## Proven by

`tests/board-model.test.mjs` for the partial and hostile cases, and
`tests/board-persistence.test.mjs` for the disk path.
