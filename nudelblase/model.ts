/**
 * The nudelblase object — the protocol's data definition.
 *
 * A **nudelblase** is a positioned node with three parts: a `conversation` at its
 * centre, `assets` hanging around that centre, and a `config`. Any agent, board or
 * tool that reads and writes this shape speaks the protocol; the board in `app/`
 * is one implementation that happens to draw them as bubbles.
 *
 * This realm is standalone by design: it imports **nothing** from `app/`, so an
 * agent can be written against it in plain JavaScript with no build step and no
 * dependency on any particular board. The dependency runs one way only — `app/`
 * imports the protocol, never the reverse.
 *
 * ## What belongs to the protocol, and what belongs to a view
 *
 * `config` is split deliberately. The **protocol** keys say how a nudelblase
 * reaches its agent and how often it is asked; every implementation must honour
 * them, because they are what makes the thing work at all. The **view** keys
 * (`radius`, `layout`, `collapsed`, `locked`, `opacity`) say how one particular
 * board draws and handles it. A different view may ignore those entirely; none of
 * them may be enforced by the protocol.
 *
 * ## The geometry is JSON Canvas's, not ours
 *
 * The node's geometry and colour — `type`, `x`, `y`, `width`, `height`, `color`,
 * with z-order by array position — are **JSON Canvas 1.0's**, adopted rather than
 * reinvented. JSON Canvas already defines a positioned node on an infinite plane as
 * an existing, MIT-licensed standard, so a second spelling of the same five fields
 * would buy no interoperability and cost every reader a translation.
 *
 * What JSON Canvas does *not* define is what this protocol exists for: it has no
 * document version, no exchange, no patch or merge semantics, and no notion of an
 * actor, and its `file` node is a path inside a local vault. So the *object* is
 * borrowed and the *exchange* is ours. A nudelblase is a JSON Canvas `group` — the
 * container type — which is exactly what it is: a conversation with assets hanging
 * off it, and a `label`.
 */

/** A protocol version, so two peers can tell whether they can talk. */
export interface ProtocolVersion {
  major: number;
  minor: number;
  patch: number;
}

/**
 * The node type, per JSON Canvas: `text`, `file`, `link` or `group`. A nudelblase
 * is always a `group`, because it is a container rather than a leaf.
 */
export type CanvasNodeType = 'text' | 'file' | 'link' | 'group';

/** The JSON Canvas type every nudelblase takes. */
export const NUDELBLASE_NODE_TYPE: CanvasNodeType = 'group';

/**
 * A JSON Canvas colour: a hex string, or one of the presets "1"…"6" whose concrete
 * values JSON Canvas deliberately leaves to each application, so a view may map them
 * onto its own palette. Kept as a bare string for that reason.
 */
export type CanvasColor = string;

/** The JSON Canvas presets, in their conventional order. */
export const CANVAS_COLOR_PRESETS = ['1', '2', '3', '4', '5', '6'] as const;

/** What an asset is, as far as any view cares. */
export type AssetKind = 'image' | 'video' | 'audio' | 'iframe' | 'text' | 'file' | 'unknown';

/** Who put an asset there — a human drop or an agent pushing a URI. */
export type AssetSource = 'user' | 'agent';

/** An agent is not a model; it is whatever answers on the other end of the channel. */
export type MessageRole = 'user' | 'agent' | 'system';

/**
 * Something hanging off a nudelblase's centre.
 *
 * `uri` is the whole story of where the bytes live: whoever creates an asset is
 * responsible for serving it, and a consumer only has to be able to resolve the
 * URI. That is what lets one peer hand another a picture without either owning the
 * storage — and why a board that drops a local file must publish it at a URI
 * rather than record a browser-scoped `blob:` URL, which no other peer could fetch.
 */
export interface Asset {
  id: string;
  kind: AssetKind;
  /** Where the bytes are. Absolute, or relative to the serving peer's origin. */
  uri: string;
  label: string;
  /** Degrees clockwise from east; the angle of the ray from the centre. */
  angle: number;
  /** Pixels from the centre at zoom 1. */
  distance: number;
  /** Intrinsic size hint in px; 0 means "unknown, let the view decide". */
  width: number;
  height: number;
  source: AssetSource;
  createdAt: string;
  /** Free-form provenance an agent may attach, e.g. why it added this. */
  note?: string;
  /** Media type, when the producer knows it. */
  mediaType?: string;
  /** Byte length, when the producer knows it. */
  bytes?: number;
}

export interface ConversationMessage {
  id: string;
  role: MessageRole;
  text: string;
  createdAt: string;
}

/**
 * Deliberately slim: a couple of user lines and one or two agent notes. This is
 * not an agentic CLI transcript — no tool trace, no token accounting, no streaming
 * state — because the protocol carries what was *said*, not how it was produced.
 */
export interface Conversation {
  messages: ConversationMessage[];
}

/** How assets arrange themselves around the centre, when a view arranges them. */
export type AssetLayout = 'ring' | 'arc' | 'free';

/**
 * The keys the protocol owns: how this nudelblase talks to its agent. Every
 * implementation must honour these.
 */
export interface ProtocolConfig {
  /** Where this nudelblase's agent lives. Empty means no agent is attached. */
  agentUri: string;
  /** How often the agent may be asked, in ms. */
  pollMs: number;
  /** Whether asking is automatic. False means only an explicit request polls. */
  autoPoll: boolean;
}

/**
 * The keys one *view* owns: how a particular board draws and handles it. The
 * protocol neither requires nor forbids these; a different view may use others.
 */
export interface ViewConfig {
  /** Base ring radius in px. */
  radius: number;
  layout: AssetLayout;
  collapsed: boolean;
  /** A locked nudelblase cannot be dragged. */
  locked: boolean;
  opacity: number;
}

/** A nudelblase's config: the protocol's keys, plus whatever the view adds. */
export type NudelblaseConfig = ProtocolConfig & Partial<ViewConfig>;

/** A nudelblase: the protocol object. */
export interface Nudelblase {
  id: string;
  /** The protocol version this nudelblase was written against. */
  version: string;
  /** JSON Canvas node type. Always `group` — see `NUDELBLASE_NODE_TYPE`. */
  type: CanvasNodeType;
  /** Position of the conversation centre on the plane, in JSON Canvas px. */
  x: number;
  y: number;
  /** The node's extent, in JSON Canvas px. Integers, per the JSON Canvas spec. */
  width: number;
  height: number;
  /** JSON Canvas colour — the accent a view paints it with. */
  color: CanvasColor;
  /** JSON Canvas group label: what this nudelblase is called. */
  label: string;
  conversation: Conversation;
  assets: Asset[];
  config: NudelblaseConfig;
}

/** The keys of `config` that belong to the protocol, in one place to check against. */
export const PROTOCOL_CONFIG_KEYS: ReadonlyArray<keyof ProtocolConfig> = [
  'agentUri',
  'pollMs',
  'autoPoll',
];

/** The keys of `config` that belong to a view, and that the protocol never enforces. */
export const VIEW_CONFIG_KEYS: ReadonlyArray<keyof ViewConfig> = [
  'radius',
  'layout',
  'collapsed',
  'locked',
  'opacity',
];

export const DEFAULT_PROTOCOL_CONFIG: ProtocolConfig = {
  agentUri: '',
  pollMs: 3000,
  autoPoll: true,
};

/** Guess an asset kind from a URI or file name, so a dropped file lands right. */
export function inferAssetKind(uri: string, mediaType = ''): AssetKind {
  if (mediaType.startsWith('image/')) return 'image';
  if (mediaType.startsWith('video/')) return 'video';
  if (mediaType.startsWith('audio/')) return 'audio';
  if (mediaType === 'text/html') return 'iframe';

  const clean = uri.split('#')[0].split('?')[0].toLowerCase();
  if (/\.(png|jpe?g|gif|webp|avif|svg|bmp)$/.test(clean)) return 'image';
  if (/\.(mp4|webm|mov|m4v|ogv)$/.test(clean)) return 'video';
  if (/\.(mp3|wav|ogg|m4a|flac)$/.test(clean)) return 'audio';
  if (/\.(md|txt|json|csv|log|ya?ml)$/.test(clean)) return 'text';
  if (/\.html?$/.test(clean)) return 'iframe';
  if (clean) return 'file';
  return 'unknown';
}

/** Clamp a number into an inclusive range. */
export function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}
