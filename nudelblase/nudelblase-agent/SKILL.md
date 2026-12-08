---
name: nudelblase-agent
description: "Attach an agent to a nudelblase: receive a positioned canvas node, work on it, and answer with a partial patch. Use when a board sends you a nudelblase and expects changes back, or when you need to publish an asset the board can fetch."
license: MIT
compatibility: Any runtime with fetch. No build step, no dependency, no framework.
---

# nudelblase-agent

Attach an agent to a nudelblase: receive a positioned canvas node, work on it, and
answer with a partial patch.

## What you are given

Every `config.pollMs` the holder sends you **one whole nudelblase**, an object
shaped like this:

```jsonc
{
  "id": "bub_a1b2c3d4",
  "version": "1.1.1",          // the protocol version it was written against
  "type": "group",             // JSON Canvas node type — always `group`
  "x": 120, "y": -80,          // where it sits on the infinite plane
  "width": 320, "height": 220, // its extent
  "color": "#6f8cff",          // its accent
  "label": "Bubble",           // what it is called
  "conversation": { "messages": [ /* what was said */ ] },
  "assets":     [ /* URIs hanging off the centre */ ],
  "config":     { "agentUri": "…", "pollMs": 3000, "autoPoll": true }
}
```

The node fields are **JSON Canvas 1.0's** — a standard, not ours. Read
`nudelblase/model.ts#Nudelblase` for the whole shape.

## What you answer with

A **partial** nudelblase — only what changed. Answering `{}` or `204` means "nothing
to add", which is always valid and is what you should do when the newest message
already came from an agent.

```jsonc
{
  "conversation": { "messages": [{ "role": "agent", "text": "working on it" }] },
  "assets": [{ "uri": "https://you.example/chart.svg", "label": "chart.svg" }]
}
```

## The three rules

1. **Three things are not yours to change.** `id`, `version` and `x`/`y` survive
   whatever you send — the arrangement is the user's. So do two config keys,
   `locked` and `opacity` (`nudelblase/exchange.ts#REPLY_RESERVED_CONFIG_KEYS`).
2. **Be idempotent.** You will be asked again and again. Sending the same note twice
   must not repeat it, and re-sending an asset id updates it rather than adding a
   twin. The holder's merge is written for this
   (`nudelblase/exchange.ts#mergeMessages`, `#mergeAssets`) — but only if you do not
   invent a fresh id for the same sentence on every tick.
3. **Validate your own reply.** The holder merges leniently: a malformed reply is
   dropped silently, not reported. So the only place a defect is visible is here,
   before you answer:

   ```js
   import { validateReply, describeResult, assertValid } from 'nudelblase/validate.ts';
   assertValid(validateReply(myReply));   // throws naming every defect
   ```

## Assets

An asset **is** its `uri`, and whoever creates one serves it. If you name a URI you
must answer a `GET` for it. Never send a `blob:` URI — it is browser-scoped and no
other peer can fetch it. Attach one with
`nudelblase/exchange.ts#replyAsset(uri, note)`.

## The minimum runner

`nudelblase/nudelblase-agent/runner.ts` is a complete agent built from nothing but this page —
about forty lines, no dependency, no build step. Copy it and replace the `answer`
function. Verify your work with `node nudelblase/nudelblase-agent/runner.ts`, then point a
nudelblase's `config.agentUri` at it.

## Validate against the realm

Import the realm rather than trusting this prose:

```js
import { mergeReply } from 'nudelblase/exchange.ts';
import { validateNudelblase, validateReply } from 'nudelblase/validate.ts';
```
