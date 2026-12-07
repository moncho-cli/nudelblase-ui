# The nudelblase protocol

**nudelblase** (noodle + bubble) is a protocol for handing a small unit of work to an
agent and getting it back changed. This document is the entry point: what the object is,
how it travels, and what a peer must honour to speak the protocol.

The reference implementation of the *protocol* lives in `nudelblase/`. The board in
`app/` is one implementation of a *view* — a program that holds nudelblases and draws
them. The distinction matters: an agent is written against `nudelblase/`, never against
the board.

## The object

A nudelblase is a positioned node with three parts:

```jsonc
{
  "id": "nud_3f9a1c",
  "version": "1.1.0",          // the project semver this was written against

  "type": "group",             // JSON Canvas: a nudelblase is a container node
  "x": -120, "y": 480,         // JSON Canvas: where it sits on an infinite plane
  "width": 320, "height": 220, // JSON Canvas: the node's extent, in integers
  "color": "#6f8cff",          // JSON Canvas: the accent a view paints it with
  "label": "Chart room",       // JSON Canvas: the group's name

  "conversation": {            // the centre: what was said
    "messages": [
      { "id": "m1", "role": "user",  "text": "chart the revenue", "createdAt": "…" },
      { "id": "m2", "role": "agent", "text": "working on it",     "createdAt": "…" }
    ]
  },

  "assets": [                  // things hanging around the centre
    { "id": "a1", "kind": "image", "uri": "http://localhost:9001/chart.svg",
      "label": "chart.svg", "angle": 0, "distance": 210,
      "width": 240, "height": 160, "source": "agent", "createdAt": "…" }
  ],

  "config": {                  // how it reaches its agent, and how a view draws it
    "agentUri": "http://localhost:9001/agent",   // protocol
    "pollMs": 3000,                              // protocol
    "autoPoll": true,                            // protocol

    "radius": 210, "layout": "ring",             // view — a board may ignore all of these
    "collapsed": false, "locked": false, "opacity": 1
  }
}
```

### The geometry is JSON Canvas's, not ours

The node's geometry and colour — `type`, `x`, `y`, `width`, `height`, `color`, with
z-order by array position — are **adopted from JSON Canvas 1.0**, not invented here.
JSON Canvas already defines a positioned node on an infinite plane, it is MIT-licensed
and it is small, so a second spelling of the same fields would buy no interoperability
and cost every reader a translation.

What JSON Canvas does **not** define is what this protocol exists for: it has no
document version, no exchange, no patch or merge semantics, and no notion of an actor,
and its `file` node is a path inside a local vault. So the *object* is borrowed and the
*exchange* is ours. A nudelblase is a JSON Canvas `group` — the container type — which
is exactly what it is: a conversation with assets hanging off it.

The shape is defined once, in `nudelblase/model.ts` (`Nudelblase`). Prose for it is in
[`docs/protocol/nudelblase-object/`](docs/protocol/nudelblase-object/behaviour.md).

### `config` is split, and the split is normative

`config` carries two kinds of key, and the difference is not cosmetic:

| | Keys | Who must honour it |
| --- | --- | --- |
| **protocol** | `agentUri`, `pollMs`, `autoPoll` | Every implementation. These are what make an agent work at all. |
| **view** | `radius`, `layout`, `collapsed`, `locked`, `opacity` | Only the view that wrote them. A different view may ignore or replace them. |

`nudelblase/model.ts#PROTOCOL_CONFIG_KEYS` and
`nudelblase/model.ts#VIEW_CONFIG_KEYS` name the two sets, and the validator enforces the
protocol side only — a peer is never failed for ignoring `tint`.

Position (`x`, `y`) is **protocol**, not view: a nudelblase is a *positioned* node, so
where it sits is part of what it is.

## The two channels

The protocol is not only a data shape. Two peers also have to agree on how a nudelblase
travels, so the channels are part of the protocol
(`nudelblase/protocol.ts#CHANNELS`).

### 1. The exchange channel — pull, not push

The **holder** (the peer that currently owns the nudelblase) POSTs the whole thing to its
`config.agentUri` and receives a **partial** nudelblase back, which it merges.

```
holder  ──── POST  whole nudelblase ────▶  agent
holder  ◀─── 200  partial reply     ────  agent
        ◀─── 204  no change         ────
```

The holder always initiates. That one decision is what makes an agent trivial to write:
it needs no inbound endpoint, no discovery, no address the holder can resolve, and no
CORS headers — and it may keep no state about any board, because it is handed everything
it needs in the request.

**Reply rules** (`nudelblase/exchange.ts`):

- A reply is a **patch**. It may carry new `conversation.messages`, new or changed
  `assets`, and a `config` patch; anything it omits is left alone.
- **Merging is idempotent.** An agent may answer with the same reply on consecutive
  polls; applying it twice changes nothing, so a repeat is a no-op rather than a growing
  conversation.
- **Reserved fields survive.** The holder owns position and identity; an agent cannot
  move a nudelblase or renumber it. `nudelblase/exchange.ts#REPLY_RESERVED_CONFIG_KEYS`
  lists the config keys a reply may not set.
- **`204` means "nothing to add"**, so an agent that has nothing to say need not invent
  a patch.

### 2. The asset channel — assets are URIs

An asset is addressed by `uri`, and **whoever creates an asset is responsible for
serving it**. The protocol never requires bytes to be copied into the document, so
handing over a picture costs a URI, not a payload.

- A consumer resolves the URI as given, relative to the serving peer when it is not
  absolute.
- **`blob:` URIs are not valid assets.** They are scoped to the document that created
  them, so no other peer can fetch one. A peer that holds local bytes must publish them
  at a real URI. (The board does this at its `/api/content/:id` route.)
- An asset that cannot be fetched must be reported **unreachable**, never rendered as if
  present — a reader cannot tell a broken asset from an empty one otherwise.

## The skill: how an agent attaches

A **skill** is the whole answer to "what do I have to do to be an agent here?", and it
lives with the protocol rather than in a document about it (`nudelblase/skill/`):

| File | What it is |
| --- | --- |
| `nudelblase/skill/manifest.json` | The machine-readable contract: the version range, the exchange, what a reply may not change, and a `path#symbol` for every rule. |
| `nudelblase/skill/SKILL.md` | The same contract for a reader that is about to write an agent. |
| `nudelblase/skill/runner.ts` | A complete agent built from the other two — no dependency, no build step. The skill's conformance subject. |

This is where the protocol differs from the standards it borrows from. A2A's `AgentSkill`
is explicitly *a description, not an endpoint*: no A2A operation selects a skill, and its
fields are a name, a description, tags, examples and media types — useful for a reader
judging an agent, insufficient to *be* one. So this skill carries the **exchange
contract**, and every rule in it is a `path#symbol` reference into the realm rather than
a paraphrase: the manifest points at `nudelblase/exchange.ts#mergeReply` instead of
restating the merge. A rule copied into the manifest is a rule that can go stale.

What the skill fixes is short, because it is the list a naive agent gets wrong:

- **The patch is partial** — an agent answers with what changed, not a whole nudelblase.
- **Idempotence is required** — the holder polls, so the same reply will arrive again and
  applying it twice must be a no-op.
- **Validation is the agent's job.** The holder merges leniently, so
  `nudelblase/validate.ts#validateReply` before answering is the only place a defect
  becomes visible.

Everything else is left to the agent: what it computes, how long it takes, what it
answers with. Prose for the skill is in
[`docs/protocol/agent-skill/`](docs/protocol/agent-skill/behaviour.md).

## Versioning

Every nudelblase carries `version`: the **project** semver it was written against, so a
peer knows which protocol it is dealing with before it parses a single field.

- The reference version is `nudelblase/protocol.ts#PROTOCOL_VERSION_STRING`, and
  `package.json` must agree with it — a test enforces that, because the two drifting
  apart would stamp documents with a version the project does not claim.
- **Compatibility is decided on the major alone.** A minor or patch bump is additive: a
  new optional field, another asset kind, an extra guarantee — all ignorable by an older
  peer. Only a major mismatch is a refusal
  (`nudelblase/protocol.ts#isCompatible`).
- An **unreadable** version is refused rather than guessed at.
- A document with **no** version is accepted and stamped on arrival, so a peer that
  predates versioning stays usable instead of becoming unreadable.

## Validating and conforming

The protocol ships its own suite, so "any agent can implement this" is checkable rather
than aspirational (`nudelblase/validate.ts`):

```js
import { validateNudelblase, validateReply, assertValid, describeResult } from '../nudelblase/validate.ts';

const result = validateNudelblase(JSON.parse(text));
if (!result.ok) console.error(describeResult(result, 'nudelblase'));
```

- `validateNudelblase` — a whole object, including the version check.
- `validateReply` — an agent's answer, before sending it.
- `validateAssets`, `validateOneMessage` — the pieces, for checking one thing.
- `assertValid` / `describeResult` — throwing and printing forms.

Issues carry a `path` (`assets[2].uri`) and a `severity`: **error** fails, **warning**
reports something suspicious (a duplicate id, a `blob:` URI, a `kind` that contradicts
the URI) without refusing the document.

The realm is standalone: `nudelblase/` imports nothing from `app/`, and a test enforces
that. Depend on it in plain JavaScript with no build step.

## Implementing a peer

1. Import `nudelblase/` (or copy it — it is plain ESM with no dependencies).
2. To act as an **agent**: attach the skill (`nudelblase/skill/manifest.json` plus
   `SKILL.md`). `nudelblase/skill/runner.ts` is a complete agent you can run, and
   `examples/agent.js` is a second reference. Answer a POST with a partial nudelblase or
   `204`, and validate the patch with `validateReply` before you send it.
3. To act as a **holder**: send the whole nudelblase, merge the reply with
   `nudelblase/exchange.ts#mergeReply`, and serve your own assets at real URIs.
4. Validate what you produce and what you receive: `validateNudelblase` and
   `validateReply`.

## Layout of the realm

```
nudelblase/
  model.ts      the object: Nudelblase, Asset, Conversation, and the config split
  protocol.ts   version, compatibility, the channels, agent endpoint
  exchange.ts   the reply shape and the merge rules
  validate.ts   the conformance suite
  skill/        the skill: manifest.json, SKILL.md, and a runnable agent
```

Specs for each capability are under `docs/protocol/`, and the tests that prove them under
`tests/nudelblase-*.test.*`.
