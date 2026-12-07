# Answering the agent's queries

`PROTOCOL.md` §6 is a piggyback. The agent has no address the holder can reach, so when it needs
something it asks in a reply, and the holder answers on the next poll. This capability is the
holder's half of that: what a `match` searches, what a `fetch` hands back, and when a query is
done.

`app/src/board/queryAnswer.ts` holds the rules. They are pure, and the one thing that needs the
network — reading an asset's bytes — is a parameter. That is what lets "a `match` finds the file
the user added in the UI" be proved without a server, and it keeps the decision about *what* to
answer away from the mechanics of fetching.

## The three kinds, and what each is answered with

| Kind | What the holder does | Answer |
| --- | --- | --- |
| `fetch` | Reads the bytes at the query's `uri` | A §6.3 `content` with the bytes, or a refusal |
| `match` | Searches what the board holds for the query's `pattern` | A §6.3 `content` with the `matches` |
| `branch` | — | `refused`, since this holder does not branch from a query yet |

`kind: 'branch'` is refused rather than dropped because §6 forbids the silent drop: a query the
holder cannot answer MUST get a `refused` or `unreachable` with a `detail`
(`app/src/board/queryAnswer.ts#answerFor`). A dropped query leaves the agent waiting for
something that will never arrive — which reads exactly like an agent that hung.

## `match` searches the loose assets too

The case the kind exists for is a file the user added in the UI: dropped on the plane, attached
to no Bubble. Excluding loose assets from the search would make the most obvious thing invisible,
so `app/src/board/queryAnswer.ts#matchSources` takes the Bubble's assets and the board's loose
assets together.

The search itself is a **plain, case-insensitive substring** over the `label`, the `uri` and the
`note` — the fields a reader would recognise (`app/src/board/queryAnswer.ts#matchesFor`). §6.2
forbids treating the pattern as a regular expression, and rightly: a pattern valid in one
implementation and not another is how two peers silently disagree about what matched.

Searching the *bytes* is deliberately not done. It would mean fetching every asset to answer one
query, and §6.2 makes `match` a **hint** precisely so that it can be cheap — an agent that wants
the contents follows up with a `fetch` for the one it chose.

**An empty list is an answer.** §6.2 requires that "nothing matched" be told apart from "I did not
look", so a `match` with no results is `fulfilled` with `matches: []`, never a `content` that
happens to be missing.

## Why this holder answers with `content`

§6.1 gives three delivery methods, and they are not equal for a board behind a container or a
tunnel. `asset` requires the agent to reach the holder's content route; `upload` requires the
holder to reach the agent's. `content` requires **neither** — the bytes ride the poll the holder
is already making.

So `app/src/board/queryAnswer.ts#deliverMethod` answers `content` by default, and refuses an
explicit `asset` or `upload` with a detail saying so. Refusing the method the agent named is more
useful than silently answering a different way: the agent is told exactly what this holder offers.

## `content` is delivered once

`app/src/board/queryAnswer.ts#withoutSentContent` strips the `content` from every answered query,
which is what makes §6.3's "delivered once" true. Re-sending the bytes on every poll would turn an
inline answer back into exactly the payload problem §5.3 exists to solve.

A `requested` query keeps its `content`. That state is the agent asking again — §6.3's recovery
for a poll missed between the holder answering and the agent storing — and clearing it there would
empty the very answer the recovery just produced.

The answers are also **bounded** (`app/src/board/queryAnswer.ts#MAX_INLINE_BYTES`), and bytes past
the limit are refused with a detail naming the size. The bound is the same order as the board's
own request-body cap, because a `content` travels inside exactly such a body on the next poll: an
answer the poll could carry is an answer by definition, and one the poll would be refused for
is not.

## Proven by

`tests/query-answer.test.mjs`, which proves the encoding against the platform's own base64, the
search over labels, uris, notes and loose assets, each refusal, and the delivered-once rule.
