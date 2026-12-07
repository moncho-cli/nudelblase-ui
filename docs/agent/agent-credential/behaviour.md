# The agent credential

An agent that exposes `agentUri` beyond loopback is a prompt-injection endpoint, and
`PROTOCOL.md` §9 lets it require authentication. This capability is the holder's half: a token
the user enters on the Bubble's agent card, and the one place it is spent.

## Why the token cannot live in the document

The obvious home for a token — a `config` key on the Bubble — is the one place it must not go,
and the reasons are properties of this board rather than preferences:

- **The document is the payload.** Every poll POSTs the whole nudelblase to the agent
  (`api/server.js#handleAgent`), so a token in `config` would be mailed to the very peer it
  authenticates, and into whatever log or model context that peer keeps.
- **The document is served whole and saved in plaintext.** `GET /api/board` hands it to
  anything that can load the board, and `api/board-store.js#writeBoard` persists it to
  `data/board.json` on every autosave, so the secret would land on disk and in every copy.
- **The protocol says so.** §1.2 fixes the protocol config keys as `agentUri`, `pollMs`,
  `autoPoll` and `branchOf`. A credential is not one of them, so it would have to be a *view*
  key — and a view key is carried and round-tripped, which is exactly what a secret must not be.

So the credential belongs to the **holder**, and the half of the holder that can keep a secret
is the server.

## Where it is kept, and what the view may know

`api/agent-tokens.js` stores one token per Bubble, keyed by the Bubble's `id`, one small JSON
file per id so two writes cannot race. The view writes a token through
`app/src/board/agentTokenStore.ts#saveAgentToken` and can ask which Bubbles have one
(`app/src/board/agentTokenStore.ts#loadAgentTokenIds`) — but nothing in the view can read a
value back. That absence is the design, not an oversight: it is what makes "the token never
enters the document" true by construction rather than by care.

`GET /api/agent-token` answers with **ids, never values** (`api/server.js#handleAgentTokens`),
and the card uses that only to say *set* or *none* beside the field. Blank clears the stored
credential rather than storing an empty string, so "no token" and "a token that is the empty
string" are not two states the card would have to tell apart (`api/agent-tokens.js#setToken`).

## Where it is spent, and where it is refused

The proxy attaches `Authorization: Bearer <token>` on `api/server.js#handleAgent`, server-side,
from the store — so the view is never the thing that decides to send it. A falsy token stays
absent rather than becoming an empty header an agent could read as a credential.

§12 decides the other half: a credential MUST NOT cross an untrusted network in the clear.
`api/server.js#credentialSafeFor` is that rule — `https` is safe by definition, and a loopback
address is safe because the request never reaches a network. That second case is load-bearing
rather than lenient: it is what keeps the ordinary `http://localhost:9001/agent` a reader
copies out of the skill working. A Bubble whose token is set and whose `agentUri` is a plaintext
host on the network is **refused with a 400 that names the reason**, on that one Bubble, because
a leaked token is not undone by the later refusal — and it is better to say so than to send it.

## The development hatch, and why it is loud

That rule also makes an ordinary development setup impossible. An agent on the host beside the
board, reached by a gateway name over plaintext http, is neither loopback nor TLS, so its token
is refused and there is no way to test a token against it at all.
`BLACKBOARD_ALLOW_INSECURE_AGENT_AUTH` (`api/server.js#insecureAgentAuthAllowed`) is the way
round — and every choice about it is made in the direction of being **loud**, because a silent
escape hatch is worse than none: its failure is a real credential on a real wire, and the person
who set it months ago is not the one reading the log today.

So it is off unless explicitly set (`envYes`, the same spelling rule as every other switch); it
announces itself in the server's startup output; it is published on `GET /api/config`; the board
draws a standing ⚠ chip in its HUD for as long as the server runs; and each hop that uses it is
logged with the host it is exposing. The refusal it lifts also names the variable, so the way
round is discoverable from the failure itself.

It is a **named exception to §12, not a redefinition of it**. §12 stays true as written; this
records that the guarantee is currently off, in four places a person can see. It is checked at
exactly one point — the branch that would otherwise refuse — so it can excuse a token on an
insecure hop and can do nothing else.

## The card

`app/src/board/BubbleToolbar.tsx#BubbleToolbar` carries the field, beside the URL it belongs
to: a password input that starts empty every time (there is nothing to seed it with) and a
`clear token` control for removing one. Neither the field nor any other part of the view ever
holds the stored value.

## Set once in the environment

Pasting the same URL and token into every card is the friction of a board pointed at one real
agent, so both can be set once. `BLACKBOARD_AGENT_URL` is a **default for a new Bubble**
(`api/server.js#agentUrlDefault`): the view reads it off `GET /api/config` when it builds one,
and a saved Bubble keeps its own `agentUri` — the default fills a blank, it does not rewrite a
document. The URL is published on that route because a URL is not a secret.

`BLACKBOARD_AGENT_TOKEN` is the credential half (`api/agent-tokens.js#envAgentToken`), and it
is a **fallback rather than a copy**: it is read at the hop and spent there
(`api/server.js#handleAgent`), so it never enters a document at all. A token stored for one
Bubble wins over it, which is what lets a single Bubble point at a different agent with its
own credential. The route publishes only *whether* the environment has a token — a boolean,
never the value — for the same reason the card can only ever say *set*. The §12 rule binds
both alike: an environment token over an insecure hop is refused exactly as a stored one is,
because a token set once for the whole board leaks further than one card's, not less far.

The card says `env — type to override` when a Bubble has no token of its own but the
environment covers it, so a credential that is present does not read as absent.

## The asset channel is where the credential earns its keep

§5.2 names the problem the token creates: `<img src>` cannot send an `Authorization` header,
so an agent that guards its own asset bytes — §5.1 says it MAY — is unreadable from a browser
view. `app/src/board/assetFetch.ts` is the way through, and it is the only place asset bytes
are resolved.

`app/src/board/assetFetch.ts#resolveAssetUrl` is §5's first rule. An asset URI is resolved
against the origin of the peer named by `source` — the agent's, for `source: 'agent'`, this
board's for `source: 'holder'`. Handing `asset.uri` straight to the media, which is what the
tile used to do, resolves a relative URI against **the board**, so an agent's `/asset/a1` was
looked for on the board and never found.

`app/src/board/assetFetch.ts#useAssetBytes` is the second. A public asset keeps the browser's
own streaming. An agent asset **with a token set** is fetched here instead, and the media is
handed a `blob:` URL of the reply — which is what gets the credential onto the request without
a query parameter, the thing §5.2 warns must never carry a long-lived token. The object URL is
revoked when the asset, its URL or the token changes, so a board that polls does not leak one
per tick.

A `401` or an unreachable route is `unreachable`, per §5.2 — never drawn as present. That is
`app/src/board/AssetView.tsx#AssetView`'s badge, now raised by the fetch's own failure as well
as by the media's.

## Fetched once, and fetched again only when the bytes changed

§5.3 makes a `sha256:` URI **a name and a cache key**, so the board keeps the bytes it fetched
rather than pulling them on every poll. `app/src/board/assetCache.ts#cacheKeyFor` is the whole
of that rule: the key is the digest when the document names one, and the resolved URL otherwise.
A producer that republishes the file names a new digest, which is a key nobody has stored,
which is a miss, which is a fetch — so the stale-vs-fresh decision is made by looking up a key
rather than by a comparison someone has to remember to write. `assetBytes` computes the wanted
key from the document **as it is now**, which is what keeps that true.

`app/src/board/assetCache.ts#byteSource` is the same rule as a pure function, so "a changed
digest does not get the old bytes" is proved with no network, no disk and no DOM. The store
itself is the browser's IndexedDB — a React state field would die on the next tick of a polling
board — and `assetCache.ts#memoryCache` is the fallback for a platform without one, which keeps
the rules identical and loses only persistence.

Bytes that fail their own digest are **never** cached, which is the one thing that must not be
bent: a blob written under a digest it does not hash to would be served as that asset for ever.

The **download** uses the same path. `app/src/Board.tsx#downloadAsset` saves the cached bytes
rather than pointing an anchor at `asset.uri`: a relative URI resolved against the board's own
origin, so the board saved its own single-page-app shell under the asset's name — the "file not
found" page. A digest that changed since the last look is a miss here too, so the file a user
saves is the one the document currently names.

## Proven by

`tests/agent-credential.test.mjs` — the store's none-versus-set rule, the safe-hop decision on
its own, the bearer token over a real agent hop, the routes, and the refusal on an insecure one.