# Board persistence

The board outlives the tab. `GET /api/board` reads it, `PUT /api/board` writes it, and
the disk copy at `data/board.json` is what actually persists.

## The shape of the contract

- `GET /api/board` returns the whole document, normalised.
- `PUT /api/board` accepts a whole document and returns what was stored.
- `app/src/board/useBoard.ts#useBoard` loads on start and autosaves after edits, so the
  user never presses Save and never loses a Bubble to a refresh.

Whole-document rather than per-Bubble endpoints: the document is small, and the board is
the unit the user thinks in. A per-Bubble API would need the client to reconcile partial
writes against a server that has no idea about the camera or the selection.

## Why the server normalises

`api/board-store.js#readBoard` puts everything off disk through
`app/src/board/factory.ts#normalizeBoard`, and `api/board-store.js#writeBoard` does the
same on the way in. Two consequences, both deliberate:

**A cold start and a saved board are the same shape.** The empty document comes from
`api/board-store.js#emptyBoardDocument`, which derives it from the model rather than
restating it. There is exactly one definition of the document shape in the project, so a
field added to the model cannot be missing from a fresh board.

**A stale or hand-edited file is served in the current shape.** A file written by an
older build meets the current model and is repaired at the boundary, rather than handing
a partial document to the view and betting the view is defensive.

## Failure behaviour

- **A missing file is a cold start**, not an error: an empty board is returned and the
  first write creates the directory.
- **A corrupt file is a cold start too.** Invalid JSON logs a line and yields an empty
  board rather than failing to serve. Losing the board is bad; refusing to start is
  worse, and the log is what tells the user what happened.
- **An oversized payload is rejected** rather than buffered without bound, so a runaway
  client cannot exhaust the server's memory.

## Proven by

`tests/board-persistence.test.mjs`.
