# Protocol versioning and channels

The protocol is not only a data shape. Two peers also have to agree on which shape they
are speaking, and on how a nudelblase travels between them. This capability is that
agreement.

## The version a nudelblase carries

Every nudelblase carries `version`: the **project** semver it was written against. A peer
reading one can therefore tell which protocol it is dealing with before it touches any
field, rather than discovering a mismatch halfway through parsing.

The reference version lives in `nudelblase/protocol.ts#PROTOCOL_VERSION_STRING`, in the
protocol realm rather than in the board, because it is the protocol that changes when the
shape or the channels change. A board release that changes nothing about the protocol does
not move it.

## Compatibility is decided on the major, and only the major

`nudelblase/protocol.ts#isCompatible` compares majors. A minor or patch bump is additive:
a new optional field, a new asset kind, another guarantee — all of which an older peer can
ignore and still behave correctly. Treating a minor bump as breaking would make every
additive change a flag day, and the pressure to avoid that is what erodes a version field
until it means nothing.

An **unreadable** version is not compatible. Accepting `"latest"` or `"1"` would mean
guessing at a shape nobody declared, which is exactly the guess the field exists to avoid.
`nudelblase/protocol.ts#describeIncompatibility` exists so the refusal can be reported in
words a peer operator can act on, instead of a boolean that says only "no".

## The two channels

A shape alone does not let two peers work together, so the channels are in the protocol too
(`nudelblase/protocol.ts#CHANNELS`).

**The exchange channel** carries a nudelblase to its agent and back. The holder always
initiates: it sends the whole thing and receives a partial one, which is why an agent needs
no inbound address, no discovery and no CORS, and why an agent may hold no state about any
board. The merge rules that make a reply safe to apply — idempotence, and the fields an
agent does not own surviving — are part of this channel, not a board's private business.

**The asset channel** carries no nudelblase at all: assets are URIs, and whoever creates one
serves it. The protocol requires only that a consumer be able to resolve the URI. An asset
that cannot be fetched must be reported as unreachable — a view that renders a broken asset
as if it were present is worse than one that admits the failure, because the reader cannot
tell the difference.

## Why the channels are documented here rather than in code alone

An agent author needs the guarantees in prose: what may be relied on, and what may not. The
`guarantees` on each channel are the short form, and the exchange and asset capabilities
under `docs/agent/` and `docs/board/` are the long form that the board implements. The
protocol realm states the contract; the board is one implementation that satisfies it.

## Proven by

`tests/nudelblase-protocol.test.mjs`.
