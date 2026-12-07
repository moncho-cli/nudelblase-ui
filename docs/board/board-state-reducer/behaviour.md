# Board state reducer

`app/src/board/store.ts#boardReducer` is the single place the board document changes.
Every interaction — a drag, a drop, an edit, an agent reply — is dispatched as an action
and comes out as a new document.

## Why one reducer

The board is a document with several writers: the user through the pointer, the agent
through polling, the network through autosave. If each wrote to state directly, the last
writer would win and edits would vanish mid-drag. Funnelling every change through one
pure reducer means changes are ordered, and a change that must be refused has exactly one
place to be refused.

`app/src/board/store.ts#BoardState` holds the document plus what is ephemeral: the
selection, and the drag in progress. Ephemeral state stays out of the document
deliberately — a saved board should not record which Bubble happened to be selected.

## Guarantees

- **A locked Bubble cannot be moved.** `app/src/board/store.ts#boardReducer` ignores a
  move for a Bubble with `config.locked`, so a user who has pinned something down is not
  foiled by a stray drag.
  - **Assets change only the list they are in.** Adding appends and removing splices, so
    the circle's size follows the count (`app/src/board/geometry.ts#bubbleDiameter`) and no
    asset action can move the Bubble it belongs to: there is no coordinate to store and
    nothing to keep in step.
- **Messages append with the requested role.** The reducer is the only writer of
  `conversation.messages`, so a user line and an agent line cannot race.
- **Camera zoom is clamped into the configured range** at the reducer, not only in the
  UI, so a programmatic zoom cannot escape `minZoom`/`maxZoom`.
- **Agent lifecycle is tracked on the Bubble it belongs to**
  (`agentStart`/`agentResult`/`agentError`), so one Bubble's agent failing leaves the
  others untouched.
- **An unknown action, or an action naming an unknown Bubble, returns the state
  unchanged** — never a crash and never a stray mutation.

## Proven by

`tests/board-model.test.mjs` ("board reducer" suite).
