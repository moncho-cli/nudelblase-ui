# The agent skill

A **skill** is how an agent is attached to a nudelblase. It is three files, and
together they are the whole answer to "what do I have to do to be an agent here?":

| File | What it is |
| ---- | ---------- |
| `nudelblase/skill/manifest.json` | The machine-readable contract: version range, the exchange, what a reply may not change, and a `path#symbol` for every rule. |
| `nudelblase/skill/SKILL.md` | The same contract for a reader — human or model — that is about to write an agent. |
| `nudelblase/skill/runner.ts` | A complete agent built from the other two, with no dependency and no build step. It is the skill's conformance subject. |

## Why a skill rather than an endpoint

This is where the protocol differs from the standards it borrows from. A2A's
`AgentSkill` is explicitly *a description, not an endpoint* — no A2A operation
selects a skill, and the fields it carries are name, description, tags, examples and
media types. Useful for a reader judging an agent, insufficient to *be* one.

So this skill is deliberately more than a description. The manifest carries the
**exchange contract** — the direction, the trigger, the request and response shape —
and every rule in it is a `path#symbol` reference into the realm rather than a
paraphrase. `nudelblase/exchange.ts#mergeReply` is the merge; the manifest does not
restate it, it points at it. That is what keeps the prose from becoming a second,
staler copy of the protocol, and a test
(`points at the realm for every rule rather than restating it`) holds every reference
to the `path#symbol` form.

## What the skill fixes, and what it leaves open

The skill fixes three things, because they are the ones a naive agent gets wrong:

- **The patch is partial.** An agent answers with what changed, not a whole
  nudelblase (`nudelblase/exchange.ts#ReplyPatch`).
- **Idempotence is required.** The holder polls, so the same answer will be sent
  repeatedly; the merge is written so that is a no-op
  (`nudelblase/exchange.ts#mergeMessages`, `#mergeAssets`).
- **Validation is the agent's job.** The holder merges leniently and drops a
  malformed reply silently, so `nudelblase/validate.ts#validateReply` before
  answering is the only place a defect becomes visible. This is the settled division:
  the holder is one layer up and does not police the agent; the skill hands the agent
  the means to police itself.

Everything else is left to the agent — what it computes, how long it takes, what it
answers with. The protocol carries what was said, not how it was produced.

## The minimum shape

An agent is a route that takes `{ bubble }` and answers with a `ReplyPatch` or a
`204`. `nudelblase/skill/runner.ts` is that, in full, and its `answer` function is the
only part a real agent replaces. `nudelblase/skill/runner.ts#handle` is the exchange
as one function of the body — read, decide, validate, answer — kept separate from the
socket so the whole protocol can be proven without a port.

## Assets

An asset is its `uri`, and whoever creates one serves it. An agent that names
`/skill/echo.svg` must answer a `GET` for it, which the runner does; a test fetches
it, so the rule is proven rather than asserted. `blob:` URIs are refused
(`nudelblase/validate.ts#validateAsset`).
