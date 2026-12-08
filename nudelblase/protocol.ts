/**
 * The nudelblase protocol: version, compatibility, and the two channels.
 *
 * The protocol is more than a data shape. A shape alone does not let two peers work
 * together — they also have to agree on *how* a nudelblase travels. There are two
 * channels, and both are part of the protocol:
 *
 *   1. **The exchange channel.** A nudelblase is sent to an agent and comes back
 *      changed. Whoever holds it POSTs the whole thing and receives a partial one,
 *      which is merged by the rules in `exchange.ts`. This direction is what makes
 *      an agent reachable whether it is a script on the same machine or a service
 *      across a network: the holder connects out, so the agent needs no inbound
 *      address, no discovery and no CORS.
 *
 *   2. **The asset channel.** Assets are URIs, and the peer that creates an asset
 *      is responsible for serving it. Nobody has to copy bytes to hand one over;
 *      they only have to be able to resolve the URI. A consumer that cannot fetch
 *      an asset must degrade visibly rather than silently.
 *
 * ## Versioning
 *
 * Every nudelblase carries `version`, the **project** semver it was written
 * against, so a peer can tell at a glance which protocol it is dealing with. The
 * reference version lives here, in the protocol realm, because it is the protocol
 * that changes when the shape or the channels change.
 *
 * Compatibility is decided on the **major** alone from `1.0.0` on: a minor or patch
 * bump is additive and old peers keep working, so only a major mismatch is a refusal.
 * Treating a minor bump as breaking would make every additive field a flag day.
 *
 * **While the major is `0`, compatibility is decided on `major.minor` instead**
 * (`PROTOCOL.md` §10). Before `1.0.0` nothing is frozen, so a minor bump is allowed to
 * break a peer, and `0.1.0` and `0.2.0` are genuinely different protocols. Only a patch
 * bump is additive. The rule is the ordinary pre-1.0 convention, and it is the one
 * exception to the major-only rule above.
 */
import { type Nudelblase, type NudelblaseConfig, type ProtocolVersion } from './model.ts';

/**
 * The protocol version this realm defines.
 *
 * Kept as a literal string as well as a parsed form so a nudelblase can be stamped
 * from it without formatting, and so the release process has one place to change.
 */
export const PROTOCOL_VERSION_STRING = '0.1.1';

/** Parse a semver string into its parts. Returns null when it is not a version. */
export function parseVersion(text: string): ProtocolVersion | null {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/.exec(String(text ?? '').trim());
  if (!match) return null;
  return { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]) };
}

/** The protocol version this realm defines, parsed. */
export const PROTOCOL_VERSION: ProtocolVersion = parseVersion(PROTOCOL_VERSION_STRING)!;

/** Whether `candidate` may be worked on by an implementation at `against`. */
export function isCompatible(candidate: string, against: ProtocolVersion = PROTOCOL_VERSION): boolean {
  const parsed = parseVersion(candidate);
  // An unreadable version is not compatible: silently accepting it would mean
  // guessing at a shape nobody declared.
  if (!parsed) return false;
  // Pre-1.0 the minor is part of the contract: while the major is `0`, nothing is frozen
  // and a minor bump may break a peer (`PROTOCOL.md` §10). Comparing majors alone here
  // would accept `0.2.0` as if it were this build's `0.1.0`, which is the guess the
  // version field exists to prevent.
  if (against.major === 0) return parsed.major === 0 && parsed.minor === against.minor;
  return parsed.major === against.major;
}

/** Why a version was refused, for a message a human can act on. */
export function describeIncompatibility(candidate: string): string {
  const parsed = parseVersion(candidate);
  if (!parsed) return `"${candidate}" is not a version`;
  // Naming what was compared, not just this build's number: pre-1.0 the refusal is on
  // `major.minor`, so "(major 0)" would send an operator looking at the wrong half.
  const scale = PROTOCOL_VERSION.major === 0 ? 'major.minor' : 'major';
  return `nudelblase is version ${candidate}; this peer speaks ${PROTOCOL_VERSION_STRING} (compared on ${scale})`;
}

/**
 * Whether a document that arrived over a channel may be worked on here.
 *
 * This is the receipt check the protocol requires, kept as one place to call so a
 * holder cannot accept a foreign major by forgetting to look. An empty or missing
 * version is *not* a refusal: a document from a peer that predates versioning is
 * still readable, and the holder stamps the current version on it when normalising.
 * Refusing it would make an unversioned document unusable rather than upgraded.
 *
 * A foreign major, by contrast, is a refusal — the shape may have changed in a way
 * this implementation would misread, and guessing is worse than declining.
 */
export function acceptableVersion(
  version: unknown,
  against: ProtocolVersion = PROTOCOL_VERSION,
): { ok: boolean; reason: string | null } {
  const text = String(version ?? '').trim();
  if (!text) return { ok: true, reason: null };
  if (isCompatible(text, against)) return { ok: true, reason: null };
  return { ok: false, reason: describeIncompatibility(text) };
}

/** The channel a nudelblase travels on. Both are part of the protocol. */
export type Channel = 'exchange' | 'asset';

export interface ChannelDescription {
  name: Channel;
  /** One line on what it is for. */
  summary: string;
  /** What the protocol guarantees about it. */
  guarantees: string[];
}

export const CHANNELS: ReadonlyArray<ChannelDescription> = [
  {
    name: 'exchange',
    summary: 'A nudelblase is sent to its agent and comes back changed.',
    guarantees: [
      'The holder sends the whole nudelblase and receives a partial one.',
      'The agent connects nothing: the holder always initiates.',
      'A reply is a patch, so an answer may change part of a nudelblase and leave the rest.',
      'Merging the same reply twice changes nothing.',
      'Fields the agent does not own — position and lock — survive a merge.',
      'A peer must refuse a nudelblase whose major version it does not speak.',
    ],
  },
  {
    name: 'asset',
    summary: 'Assets are URIs, and whoever creates one serves it.',
    guarantees: [
      'An asset is addressed by `uri`; the protocol never requires bytes to be copied inline.',
      'The creating peer is responsible for its asset remaining fetchable.',
      'A consumer resolves the URI as given, relative to the serving peer when it is not absolute.',
      'An asset that cannot be fetched is reported as unreachable, never rendered as if present.',
    ],
  },
];

/**
 * The header carrying the nudelblase's id on every exchange request.
 *
 * The `id` is already inside the body, so this is not new information — it is the same
 * fact in the place a server can route on **without parsing anything**. That is the whole
 * point: an agent serving many nudelblases on one port must decide which session a request
 * belongs to before it reads the body, and a header is what lets it. A JSON body is not
 * available until it has been read and parsed, which makes it useless as a routing key.
 *
 * One name, defined here, because the holder sends it and the recipient reads it: a
 * receiver guessing at a spelling would silently route every session to one bucket.
 *
 * **Optional, and additive.** A peer that does not send it is still speaking the protocol —
 * the body carries the `id` — and a recipient must fall back to reading the body rather
 * than refusing the request. That is why this is a minor bump and not a major one.
 */
export const SESSION_HEADER = 'x-nudelblase-id';

/** Where an agent may be reached, or null when the config carries no usable URI. */
export function agentEndpoint(config: Pick<NudelblaseConfig, 'agentUri'>): URL | null {
  const raw = String(config?.agentUri ?? '').trim();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url : null;
  } catch {
    return null;
  }
}

/** Whether a nudelblase has an agent attached and reachable. */
export function hasAgent(nudelblase: Nudelblase): boolean {
  return agentEndpoint(nudelblase.config) !== null;
}
