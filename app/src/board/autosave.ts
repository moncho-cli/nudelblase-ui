/**
 * When the board is allowed to write itself back.
 *
 * The autosave is what makes the board feel like a document rather than a form, and it is
 * also the one thing here that can lose work: a `PUT /api/board` carries the *whole*
 * document, so writing at the wrong moment replaces what is on disk with whatever happens to
 * be in memory. After a load that failed, what is in memory is the empty starting board —
 * nothing was read — so one refused document plus one later edit destroyed the good one.
 * That is the path that emptied `data/board.json` when a stored `1.2.0` nudelblase met a
 * build that had become `0.1.0`.
 *
 * So the licence to write is not "the view is mounted" but "the stored document was read".
 * Keeping the decision here, pure and free of React, is what lets it be proved: the condition
 * that matters is a fact about the load, and a fact needs no DOM to be a fact.
 */

/** How the attempt to read the stored document ended. */
export type LoadOutcome =
  /** Still in flight, or not started. Nothing is known, so nothing may be overwritten. */
  | 'pending'
  /** The stored document was read. Writing is now safe: what is in memory came from disk. */
  | 'loaded'
  /** The read failed or was refused. The in-memory board is a blank, not the user's. */
  | 'refused';

/**
 * Whether the autosave may PUT the board in memory over the one on disk.
 *
 * Only a completed read grants it. Both other outcomes deny it, and for the same reason:
 * the board in memory is not the user's document, so writing it would be a loss dressed up
 * as a save. Denying is also the recoverable direction — an unsaved board is still on
 * screen and the error is shown, while an overwritten one is gone.
 */
export function loadGrantsWrite(outcome: LoadOutcome): boolean {
  return outcome === 'loaded';
}

/**
 * Whether this render is a change worth saving.
 *
 * Two no-ops are skipped. The first render after a load is not a change: the document was
 * just read, so saving it would be a write that says nothing. And a board identical to the
 * last saved one is not a change either — `state.board` is replaced by identity, so this is
 * a reference comparison, and the reducer returning the same object is already the board
 * saying nothing moved.
 */
export function isSaveableChange(lastSaved: unknown, next: unknown): boolean {
  if (lastSaved === null || lastSaved === undefined) return false;
  return lastSaved !== next;
}
