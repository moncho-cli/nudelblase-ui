# The nudelblase object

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
