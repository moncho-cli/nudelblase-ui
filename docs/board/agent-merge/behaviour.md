# Agent merge

An agent does not replace a Bubble — it sends back *parts* of one, and those parts are
merged into what the user already has (`app/src/board/merge.ts#mergeAgentReply`).

## Why merge instead of replace

The user owns the Bubble. They positioned it, they named it, they may have dragged its
assets to where they want them. An agent that could return a whole Bubble would be able
to undo all of that on its next poll, and a poll happens every few seconds — so a
full-replace protocol is a protocol for losing the user's arrangement.

So the reply is a patch (`app/src/board/merge.ts#AgentBubblePatch`), and the merge is
built to prefer the local document wherever the two disagree about *layout*.

## The merge rules, and why each exists

**Messages are unioned by id.** An agent that repeats its answer — because it has no
memory of having answered, which is normal — does not grow the conversation
(`app/src/board/merge.ts#mergeMessages`). The transcript is the record of what was said,
and a repeat was not said twice.

**An asset with a known id is updated in place.** A second reply that corrects an asset's
URL or note must not leave a twin beside the original. An asset with an unknown id is
appended after the existing ones, keeping board order
(`app/src/board/merge.ts#mergeAssets`).

**Position and lock state are preserved** against an agent that sends its own. If an
agent echoes back an `x`/`y` or a `locked` flag it did not mean to change, the local
values win: an agent has no business moving the user's Bubble.

**An agent-appended asset is laid onto the ring**, never at the origin. An agent sending
`{ url }` with no geometry gets an anchor from the layout
(`app/src/board/geometry.ts#layoutAngle`/`#layoutDistance`), so it hangs like everything
else instead of stacking at the centre.

**A null or malformed reply is ignored silently.** An agent that answers `{}`, or with
something that is not an object, returns the Bubble unchanged. It is not an error
condition worth surfacing: the next poll will ask again, and a Bubble is not broken
because one reply was empty.

**The conversation is bounded.** An agent that keeps talking cannot grow a Bubble's
conversation without limit; the merge drops the oldest beyond a cap. The conversation is
meant to be slim, and an unbounded one would defeat that by accident.

## Helpers an agent is expected to use

- `app/src/board/merge.ts#agentAsset` — build a hanging asset from a URL.
- `app/src/board/merge.ts#agentMessage` — build an agent message.
- `app/src/board/merge.ts#agentEndpoint` — read `config.agentUri`, returning `null` for
  anything that is not a usable http/https URL, so a typo is not a request.

## Proven by

`tests/board-model.test.mjs` ("agent merge" suite) and
`tests/agent-roundtrip.test.mjs`.
