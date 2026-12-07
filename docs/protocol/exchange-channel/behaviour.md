# The exchange channel

How a nudelblase travels to an agent and comes back changed. This is the half of the
protocol that a shape alone cannot express: two peers can agree on what a nudelblase *is*
and still be unable to work on one together without agreeing on how it moves.

`nudelblase/exchange.ts` holds the rules. They live in the protocol realm, not in the
board, because an agent has to be written against them — and an agent implementer should
be able to read this contract, and run its tests, without installing a board.

## Send the whole thing, receive a patch

The holder POSTs the **whole** nudelblase. The agent answers with a **partial** one
(`nudelblase/exchange.ts#ReplyPatch`), and the holder merges it
(`nudelblase/exchange.ts#mergeReply`).

A patch, rather than a whole updated nudelblase, is what makes the channel cheap to
implement: an agent that only has one sentence to add sends `conversation` and nothing
else. Requiring a whole object back would force every agent to echo the assets and config
it never touched, and every new protocol field would break every agent that did not know
to echo it.

## What a reply may not change

A reply is merged, never applied. Three things survive even when the reply sets them,
because they belong to the holder:

| Held by the holder | Why |
| --- | --- |
| `x`, `y` | The user's arrangement is not the agent's to rearrange. An agent that could teleport a nudelblase would be unusable. |
| `id`, `version` | A reply answers about the thing that was sent. It cannot claim to be something else, nor restate which protocol it speaks. |
| `locked`, `opacity` (`nudelblase/exchange.ts#REPLY_RESERVED_CONFIG_KEYS`) | How the holder has chosen to keep and draw it. An agent able to clear `locked` could make itself impossible to put down. |

Everything else is the agent's to write: new `conversation.messages`, new or changed
`assets`, and the protocol config keys it may legitimately want to change (`pollMs`, for
instance, to ask less often while it is busy).

## `state` replaces, and it is the agent's

A reply may carry `state`, the agent's own account of what it is doing
(`nudelblase/exchange.ts#mergeReply`). It is the one merged member that **replaces
wholesale** rather than merging key by key, and the reason is the phase: an agent legitimately
moves `working` → `idle`, and a key-by-key merge would leave the old `detail` sitting beside
the new phase. A reply that says nothing about `state` leaves the held one untouched.

This is the only member the agent sets that the holder never writes. Everything positional
and identifying is held by the holder; `state` runs the other way, which is why it is
merged off a reply and never authored by the board.

## Idempotence, which is what makes polling safe

Merging the same reply twice must change nothing. This is not tidiness — it is required by
the way the channel is used. The holder polls, so an agent *will* repeat itself, and the
reference agent re-sends its note on every tick. Two rules carry it:

- **Messages** dedupe by id *and* by `role` plus `text`
  (`nudelblase/exchange.ts#mergeMessages`). An agent is not obliged to mint stable ids,
  and one that re-sent an unkeyed sentence every poll would grow the conversation without
  bound.
- **Assets** update in place when the reply names an id the holder already has
  (`nudelblase/exchange.ts#mergeAssets`). That is also how an agent says "the thing I hung
  is now ready": same id, new `note` or `uri`.

A partial update keeps what it left out. A reply that changes only the `note` must not
blank the `uri` or reset the angle, because the reply describes what *changed*.

## The protocol merges; it does not lay anything out

`nudelblase/exchange.ts#mergeReply` returns assets exactly as the reply placed them —
`distance: 0` when it said nothing. Arranging assets around the centre is a **view**
concern: it depends on the ring radius, the asset count and the board's own idea of
spacing, none of which the protocol knows about. A board re-lays-out after merging; the
protocol must not require a layout to merge, or every non-graphical agent implementation
would have to carry one.

## Failure is a no-op, not an error

A null, empty or unreadable reply returns the nudelblase unchanged. A peer that answers
`204`, or with nonsense, has nothing to add — and the next poll asks again. Raising here
would turn a quiet agent into a broken board.

## Proven by

`tests/nudelblase-exchange.test.mjs`, which imports nothing from `app/`.
