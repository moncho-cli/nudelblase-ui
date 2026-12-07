# The nudelblase object

## What an asset is, and how a view finds out

`nudelblase/model.ts#Asset` carries two fields describing *what the bytes are*:
`mediaType` (the MIME type, when the producer knows it) and `kind` (how a view should
draw it).

`nudelblase/model.ts#inferAssetKind` decides `kind`, and **the media type comes first**.
That ordering is the substance of the rule, not a detail of the implementation: the board
stores a dropped file behind an opaque `/api/content/<id>` URI that carries no extension
at all, so a producer that recorded `text/markdown` and was then overruled by a filename
saying nothing would get `file` — and a view that could have shown the document shows a
generic icon instead. A media type is what the producer *said* the bytes are; an extension
is a guess about bytes nobody described. The URI is the fallback, for assets that arrive
with nothing else.

Three consequences worth stating, because each is a case that was wrong before:

- **Parameters are stripped first.** A browser sends `text/plain; charset=utf-8`, so a
  bare `startsWith('text/')` worked by luck while `=== 'text/html'` silently failed.
- **`text/html` is a frame, not text on show.** It is checked before the `text/` rule,
  because rendering its markup is the whole point of an HTML asset.
- **A known, non-viewable type stays `file`.** `application/pdf` does not fall through to
  a filename that might claim `cat.png`, which is exactly the guess the media type was
  there to prevent.

`application/json`, XML and YAML count as text: they are documents a person reads, not
opaque blobs. `application/octet-stream` does not — rendering it as text would be mojibake.

## Where an asset's presentation lives

`PROTOCOL.md` §5 nests `angle`, `distance`, `width` and `height` under a `view` object, and
`nudelblase/model.ts#AssetView` is that object. This board stores the same four numbers
**flat** on the asset, because they are what its own layout reads on every frame and a
nested lookup buys nothing there.

Both spellings are therefore live, and that is a deliberate read rather than a tolerated
one: `nudelblase/model.ts#assetViewOf` accepts either, and `view` wins when both are
present — a document carrying the protocol's shape is saying so on purpose. The flat form
is the legacy spelling, kept for the documents this board already wrote.

The two entry points that build an asset both go through it: `app/src/board/factory.ts#normalizeAsset`
for what comes off disk, and `nudelblase/exchange.ts#normalizeAssetReply` for what an agent
answers with. The reply case takes the asset it is patching as a fallback, because a reply is
a patch: an update that says nothing about the angle must inherit the one already there
rather than reset it to zero.

`sha256` travels beside `bytes` as §5's optional integrity field, carried and never checked
here — this board draws assets, it does not police their bytes.

## How large an asset is drawn

`nudelblase/model.ts#AssetScale` is `1 | 2 | 4` and travels as `Asset.scale`, absent
meaning `1`.

Discrete steps rather than a free size, and that is a layout constraint rather than a
design preference: the ring has to place assets *around* each other, so a view needs to be
able to solve "how much room does this one need" — which it can do for three known sizes
and not for an arbitrary pixel count. `app/src/board/geometry.ts#radiusForTile` is where a
scale becomes geometry, turning it into the radius at which a tile of that size still
clears the rim corner and all.

`scale` is a **hint**, in the same sense the view keys of `config` are: the protocol
carries it so a peer can round-trip it, and a view may ignore it and draw everything at 1.
It sits on the asset rather than in `config` because it is a fact about *one* asset — a
chart wants to be big while the note beside it does not.

A **nudelblase** is the protocol's unit of work: a positioned node with a
`conversation` at its centre, `assets` hanging around that centre, and a `config`.

```
nudelblase/model.ts     the shape, and which keys belong to whom
```

Any agent, board or tool that reads and writes this shape speaks the protocol. The board
under `app/` is one implementation that renders them as bubbles; it is not the definition,
and a second implementation should be writable without reading a line of it.

## Standalone by construction

`nudelblase/model.ts` imports **nothing** from `app/`. The dependency runs one way only —
`app/` imports the protocol, never the reverse — so an agent can be built against this realm
in plain JavaScript, with no build step and no knowledge of React, of a camera, or of how
any board draws anything. A protocol that can only be consumed by its own implementation is
not a protocol.

## `state` is the agent's, and the holder never writes it

`nudelblase/model.ts#NudelblaseState` is the one member of a nudelblase the **agent** owns:
`phase` is one of `idle`, `working`, `error`, `unknown`
(`nudelblase/model.ts#AgentPhase`), with an informational `since` and `detail`.

The rule is not tidiness. The holder hands the whole object to the agent on every poll
(`PROTOCOL.md` §3), so anything the holder wrote into `state` would come back as the agent's
own words. "The agent said it is idle" and "we could not reach the agent" are different
facts, and only the first belongs in the document — a holder that recorded its own
reachability would be telling the agent the holder's opinion of it.

So the board reads `state` and nothing else: `app/src/board/factory.ts#normalizeState` makes
a present block safe to draw without inventing one, and a missing report stays missing rather
than becoming a board-supplied `idle`.

## `config` is split, and the split is enforced

This is the distinction that makes the protocol usable by a different view. The keys in
`nudelblase/model.ts#PROTOCOL_CONFIG_KEYS` say how a nudelblase reaches its agent and how
often it may be asked. Every implementation must honour them, because they are what makes
the thing work at all: a peer that ignores `pollMs` floods an agent, and one that ignores
`autoPoll` acts without being asked.

The node's geometry and colour are JSON Canvas's and sit on the node, not in `config`:
`type`, `x`, `y`, `width`, `height`, `color` and `label`, with z-order by array position.
They are adopted from JSON Canvas 1.0 rather than reinvented, so a colour a second
implementation spells differently cannot leave a reader unable to find it. A view may still
put anything it likes in `config`, and the protocol never enforces those keys.

Position (`x`, `y`) stays on the protocol side. A nudelblase is a *positioned* node, so
where it sits is part of what it is rather than a rendering detail.

`nudelblase/model.ts#NudelblaseConfig` is the two sides together, because an
implementation needs one object; the split is a fact about the keys, not about the type.

## Assets are URIs

`nudelblase/model.ts#Asset` addresses bytes by `uri`, and the peer that creates an asset is
responsible for serving it. This is what lets one peer hand another a picture without
either owning the other's storage — and it is deliberately *not* an inline byte payload,
which would make every exchange carry every asset.

The protocol does not permit a URI that only its creator can resolve. A board that records
a browser-scoped `blob:` URL has broken this rule: no other peer can fetch it, so the asset
is unreachable in exactly the case the protocol exists for. Such a board must publish the
bytes at a URI instead — see the asset channel capability.

## Proven by

`tests/nudelblase-protocol.test.mjs`.
