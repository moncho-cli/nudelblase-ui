# nudelblase — hand this to an agent

You are being asked to implement the **agent** side of the nudelblase protocol. This one
file is the whole contract: the channel, the session header, and a complete service you can
run as-is. Nothing here needs this repository.

---

## 1. What is happening

A **nudelblase** is a small unit of work — a conversation with assets hanging off it — that
sits on a board. Somebody attaches you to it, and then the board asks you, over and over,
whether you have anything to add.

You do **not** connect to the board. **The board connects to you.** You open an HTTP port
and the board POSTs to it. That inversion is the single most important thing in this
document, because everything else follows from it:

- You need no discovery, no handshake, no registration, and **no CORS headers**.
- You can be a script on the same laptop or a service across a network; the board does not
  know or care which.
- You may hold no state about any board. Every request carries everything you need.

### The two channels

**The exchange channel** — how work reaches you. The board POSTs the whole nudelblase and
you answer with a **patch**: a partial object carrying only what changed. Everything else is
left alone.

```
board  ──── POST  { "bubble": <whole nudelblase> } ────▶  you
board  ◀─── 200   { <partial nudelblase> }          ────  you
       ◀─── 204   (nothing to add)                  ────  you
```

**The asset channel** — how you hand things over. An asset **is** its `uri`, and whoever
creates an asset serves it. You do not upload bytes anywhere: you name a URL, and you must
answer a `GET` for that URL **on this same port**. Never send a `blob:` URI — it is
browser-scoped and nobody else can fetch it.

---

## 2. The session header — how one port serves many

One agent process serves **many nudelblases at once**, because a board may attach you to
dozens of Bubbles that all point at the same `agentUri`.

Every request therefore carries the session id:

```
x-nudelblase-id: bub_a1b2c3d4
```

**Route on the header, not the body.** That is the entire reason it exists: you must decide
*which session* a request belongs to before you parse anything. The same `id` is also inside
the body (as `bubble.id`), which is your **fallback** — a peer that does not send the header
is still speaking the protocol, so never refuse a request for lack of it:

```js
const sessionId = req.headers['x-nudelblase-id'] || body.bubble.id;   // header first, body as fallback
```

What this buys you: per-session memory (a cache, a queue, a background job) keyed by an id
you have before reading the body, and one process that can be restarted or scaled without
knowing anything about the boards talking to it.

---

## 3. What arrives

```jsonc
{
  "bubble": {
    "id": "bub_a1b2c3d4",
    "version": "0.1.0",          // the protocol version the board speaks
    "type": "group",
    "x": -120, "y": 480,         // position, on the board
    "width": 320, "height": 220,
    "color": "#6f8cff",
    "label": "Chart room",
    "conversation": { "messages": [
      { "id": "m1", "role": "user",  "text": "chart the revenue", "createdAt": "…" },
      { "id": "m2", "role": "agent", "text": "working on it",     "createdAt": "…" }
    ] },
    "assets": [
      { "id": "a1", "kind": "image", "uri": "http://localhost:9001/chart.svg", "label": "chart.svg" }
    ],
    "config": { "agentUri": "http://localhost:9001/agent", "pollMs": 3000, "autoPoll": true }
  }
}
```

`message.role` is `"user"` (the human) or `"agent"` (you). The newest message is the one to
act on — **and if it is already yours, answer `204` and do nothing.** That is the single
most common way an agent misbehaves: it answers itself forever.

## 4. What you answer

A **partial** object. Only what changed:

```jsonc
{
  "conversation": { "messages": [{ "id": "m3", "role": "agent", "text": "done — 12% up" }] },
  "assets": [{ "id": "a2", "kind": "image", "uri": "http://localhost:9001/rev.svg", "label": "rev.svg" }],
  "config": { "pollMs": 10000 }
}
```

`204`, or `{}`, means **"nothing to add"**. It is always valid and always better than
inventing a patch.

### The four rules

1. **You do not own identity or position.** `id`, `version`, `x` and `y` survive whatever you
   send. Do not try to move the bubble.
2. **Be idempotent.** You *will* be asked again — on every poll, and again after a restart.
   Sending the same message twice must not duplicate it. **Send a stable `id`** for a given
   sentence (derive it from the content, or store it) rather than a fresh random one per
   tick; that is what lets the merge treat a repeat as a no-op. Stable ids are equally what
   makes re-sending an asset *update* it instead of adding a twin.
3. **Validation is your job.** The board merges leniently: a malformed reply is dropped
   **silently, with no error anywhere**. So check before you send, or you will be debugging
   an agent that appears to do nothing.
4. **Poll politely.** `config.pollMs` is the board's timetable, not yours to abuse; 250ms is
   a floor. A request already in flight blocks the next one, so a slow agent is not piled on.

---

## 5. The service — copy this, replace `answer`

A complete agent. No dependencies, no build step. `node agent.mjs` and point a bubble's
`agentUri` at `http://localhost:9001/agent`.

```js
// agent.mjs — a nudelblase agent. Replace `answer` and you are done.
import { createServer } from 'node:http';

const PORT = Number(process.env.PORT ?? 9001);

// Per-session state, keyed by the id from the header. This is the whole reason the header
// exists: one process, many sessions, and a place to remember something between polls.
// It is a cache, never a source of truth — the board POSTs the entire nudelblase every
// time, so losing this map costs you nothing but a recomputation.
const sessions = new Map();

/** Stable ids: derived from content, so a repeat is a duplicate to be merged, not a new item. */
const messageId = (sessionId, text) => `m_${sessionId}_${text.length}_${hash(text)}`;

function hash(text) {
  let h = 0;
  for (let i = 0; i < text.length; i += 1) h = (h * 31 + text.charCodeAt(i)) | 0;
  return Math.abs(h).toString(36);
}

/**
 * YOUR LOGIC LIVES HERE.
 * Given one nudelblase, return a partial patch, or null for "nothing to add".
 */
async function answer(bubble, { sessionId, state }) {
  const messages = bubble.conversation?.messages ?? [];
  const newest = messages[messages.length - 1];

  // Nothing to do: no conversation, or the newest word is already ours.
  if (!newest || newest.role === 'agent') return null;

  // Remember what we have already answered, so a re-poll is a no-op even before the merge.
  if (state.answered === newest.id) return null;
  state.answered = newest.id;

  const text = `heard you: ${newest.text}`;
  return {
    conversation: {
      messages: [{ id: messageId(sessionId, text), role: 'agent', text, createdAt: new Date().toISOString() }],
    },
  };
}

// ---- the two channels, implemented once ------------------------------------

const readBody = (req) =>
  new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });

const send = (res, status, value) => {
  if (status === 204) return res.writeHead(204).end();
  const body = JSON.stringify(value);
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) });
  res.end(body);
};

const server = createServer(async (req, res) => {
  // --- asset channel: GET /asset/<id> serves the bytes you named -----------------
  if (req.method === 'GET' && req.url.startsWith('/asset/')) {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="240" height="160">
      <rect width="240" height="160" fill="#12141a"/>
      <text x="16" y="88" fill="#e7e9f0" font-family="sans-serif">served by the agent</text>
    </svg>`;
    res.writeHead(200, { 'content-type': 'image/svg+xml' });
    return res.end(svg);
  }

  // --- exchange channel: everything else is a turn ------------------------------
  if (req.method !== 'POST') return send(res, 405, { error: 'use POST' });

  let body;
  try {
    body = JSON.parse(await readBody(req));
  } catch {
    return send(res, 400, { error: 'body must be JSON' });
  }

  const bubble = body?.bubble;
  if (!bubble?.id) return send(res, 400, { error: 'body needs { bubble: { id } }' });

  // THE SESSION: header first, body as the fallback for a peer that omits it.
  const sessionId = String(req.headers['x-nudelblase-id'] || bubble.id);

  // VERSION: while the major is `0` the minor is part of the contract (PROTOCOL.md §10), so
  // this agent pins both halves — it speaks `0.1.x`, and `0.2.0` may break a peer that
  // cannot read it. Comparing majors alone would accept one it would then misparse.
  const asked = String(bubble.version ?? '').trim();
  const read = /^(\d+)\.(\d+)\./.exec(asked);
  if (asked && !(read?.[1] === '0' && read?.[2] === '1')) {
    return send(res, 409, { error: `cannot speak nudelblase ${asked}` });
  }

  const state = sessions.get(sessionId) ?? {};
  sessions.set(sessionId, state);

  try {
    const patch = await answer(bubble, { sessionId, state });
    if (!patch) return send(res, 204, null);          // nothing to add
    return send(res, 200, patch);
  } catch (error) {
    // Answer with a status, never hang: the board surfaces it on that one bubble.
    return send(res, 500, { error: String(error?.message ?? error) });
  }
});

server.listen(PORT, () => console.log(`nudelblase agent on http://localhost:${PORT}/agent`));
```

### Serving an asset

Name a `uri` on **this** server (`http://localhost:9001/asset/rev.svg`), answer the `GET`,
and add it to your patch. `kind` is one of `image`, `video`, `audio`, `text`, `iframe`,
`file`; a wrong `kind` is a warning, not a failure.

---

## 6. Checks worth doing before you call it finished

- **Idempotence.** Send the same request twice; the conversation must not grow and the asset
  must not be duplicated. If it does, your ids are not stable.
- **Self-answer.** Point the agent at a bubble whose newest message is already `agent`; you
  must return `204`.
- **Two sessions at once.** POST two different ids, interleaved, and confirm each keeps its
  own state. This is the header contract working.
- **No header.** POST without `x-nudelblase-id`; you must still serve it, via `bubble.id`.
- **A malformed reply.** The board drops it silently — so validate your own output.

If you have this repository available, import rather than trust this prose:

```js
import { mergeReply } from 'nudelblase/exchange.ts';        // the merge you must survive
import { validateNudelblase, validateReply, assertValid, describeResult } from 'nudelblase/validate.ts';
assertValid(validateReply(myPatch));   // throws naming every defect
```

---

## 7. The shape, for reference

| Field | Meaning |
| --- | --- |
| `id` | The session. Also the header value. You do not change it. |
| `version` | Protocol semver. Compatibility is `major.minor` while the major is `0`, the **major** alone from `1.0.0` on; anything else is a refusal (409). |
| `conversation.messages[]` | `{ id, role: 'user' \| 'agent', text, createdAt }`. The newest is the prompt. |
| `assets[]` | `{ id, kind, uri, label, width?, height? }`. Yours to add; you serve the `uri`. |
| `config.agentUri` | Where you are reachable. |
| `config.pollMs` | How often you will be asked. |
| `config.autoPoll` | Whether the board polls at all. |
| `x`, `y`, `width`, `height`, `color` | Position and paint. Read them, never set them. |

`204` = nothing to add. `200` + partial object = here is what changed. `4xx/5xx` = error,
shown on that one bubble; it never stops the others.
