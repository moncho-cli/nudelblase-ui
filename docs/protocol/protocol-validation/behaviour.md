# Protocol validation

A definition nobody can check is an aspiration. `nudelblase/validate.ts` is the check:
a dependency-free validator that runs in plain Node, so an agent author can verify what
they receive and what they return **without adopting a board, a framework or a build step**.

It is exported from the protocol realm beside the definition, and imports nothing outside it.

## Two things are validated, by different rules

**A nudelblase**, as a holder sends it — `validateNudelblase`. Every part must be present and
well formed: an id, a readable `version`, a numeric position, a `conversation` with messages,
an `assets` list, and a `config` whose *protocol* keys are sound.

**A reply**, as an agent returns it — `validateReply`. This is a far weaker shape and must be:
every field is optional, because a patch carries only what changed. `validateReply(null)` is
**valid** — that is how an agent says it has nothing to add, and an empty `204` body parses to
it.

Sharing one set of rules between the two would be wrong in both directions:

- A reply asset with **no `id`** is correct — an agent adding something new has none to give,
  and the holder assigns one when it merges. Requiring an id there would refuse the protocol's
  own reference reply.
- A reply that sets **`x`, `y`, `id` or `version`** is a mistake, because the merge discards
  them: position and identity belong to the holder. That is a *warning*, not a refusal — the
  reply is harmless, but its author has misunderstood the protocol.

## Errors and warnings are different things

- An **error** means the document cannot be used, and `ok` is false.
- A **warning** means it is usable but suspect — a `blob:` URI no peer can fetch, a duplicated
  id a merge would collapse, a declared `kind` that contradicts the URI.

An unrecognised asset `kind` is a **warning**, never an error. The vocabulary is open
(`PROTOCOL.md` §5 puts a SHOULD on the producer and forbids the reader from refusing), so a
peer that cannot place an asset must still accept it: a view that does not know the kind draws
its own stand-in rather than dropping what it was handed. An error here would make a second
implementation illegal for naming a kind this one never heard of.

Every issue carries a `path` (`assets[2].uri`, `config.pollMs`) and a `message`, so a caller
can print something a human can act on and a test can assert on the specific defect rather than
on "it failed". `assertValid` throws a message naming *every* error, not just the first;
`describeResult` renders a one-line summary plus the issues.

## The view keys are never enforced

Only `PROTOCOL_CONFIG_KEYS` are validated. A view may put anything it likes in `config` — the
protocol has no opinion on how one board draws a nudelblase, and a validator that enforced
the view keys would make a second implementation illegal for changing a colour.

## Proven by

`tests/nudelblase-validate.test.mjs` — both directions, including that the reference agent's
two-beat reply validates, that a reply asset needs no id, and that the paths and severities are
what a caller can act on.
