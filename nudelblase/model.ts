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
export type AssetKind =
  | 'image'
  | 'video'
  | 'audio'
  | 'iframe'
  | 'text'
  | 'file'
  | 'capability'
  | 'unknown';

/**
 * Whether a kind is one this view has a way to draw.
 *
 * `PROTOCOL.md` §5 keeps the vocabulary **open** — a peer MUST NOT refuse an asset for an
 * unrecognised `kind` — so the union above names the kinds with a rendering and its last
 * member covers the rest. §5.4's `capability` is the case that proved the point: it is a
 * well-formed asset, and what a view does with it is *declare* it rather than draw it, so it
 * is named here for the view to special-case and not because the list is closed.
 */
export function knownAssetKind(kind: unknown): kind is AssetKind {
  return typeof kind === 'string' && ASSET_KIND_NAMES.has(kind);
}

/** The named kinds, for the check above and for anything that has to enumerate them. */
export const ASSET_KIND_NAMES: ReadonlySet<string> = new Set([
  'image',
  'video',
  'audio',
  'iframe',
  'text',
  'file',
  'capability',
  'unknown',
]);

/**
 * Who put an asset there — the **holder** that owns the node, or an **agent** pushing a URI.
 *
 * `PROTOCOL.md` §5 names exactly these two, because they are the only two peers that can
 * create an asset: whoever creates one is responsible for serving it. `holder` replaced the
 * earlier `user`, which named the human rather than the peer.
 */
export type AssetSource = 'holder' | 'agent';

/**
 * How large an asset is drawn, in multiples of the view's base tile.
 *
 * Three discrete steps rather than a free size, because a ring of assets has to be laid
 * out *around* each other: a view can solve "how much room does this need" for three
 * known sizes and grow the circle to match, where an arbitrary pixel size turns every
 * layout into a packing problem. It is the difference between a ring that reflows and one
 * that overlaps itself.
 *
 * `scale` is a view hint in the same sense the view keys of `config` are: the protocol
 * carries it so a peer can round-trip it, and a view may ignore it and draw everything at
 * 1. It sits on the asset rather than in `config` because it is a fact about *one* asset —
 * a chart wants to be big while the note beside it does not.
 */
export type AssetScale = 1 | 2 | 4;

/** The scales a view may show, smallest first, so a control can step through them. */
export const ASSET_SCALES: ReadonlyArray<AssetScale> = [1, 2, 4];
/** The scale as the number it is, falling back to `1` for anything unrecognised. */
export function normalizeAssetScale(value: unknown): AssetScale {
  const scale = Number(value);
  return scale === 2 || scale === 4 ? scale : 1;
}

/**
 * An asset's presentation, as `PROTOCOL.md` §5 nests it under `view`.
 *
 * Presentation only, and a view MAY ignore it (§1.2): a different view may place the asset
 * wherever its own layout says. It is typed here rather than left implicit because the
 * protocol now names the object, so a producer can write the shape the document describes.
 */
export interface AssetView {
  /** Degrees clockwise from east; the angle of the ray from the centre. */
  angle: number;
  /** Pixels from the centre at zoom 1. */
  distance: number;
  /** Intrinsic size hint in px; 0 means "unknown, let the view decide". */
  width: number;
  height: number;
}

/**
 * An asset's presentation, read from wherever the document keeps it.
 *
 * §5 nests it under `view`; this board stores the same four numbers flat, because they are
 * what its own layout reads on every frame and a nested lookup buys nothing there. The two
 * spellings are therefore both live, and `view` wins when both are present: a document that
 * carries the protocol's shape is saying it deliberately.
 *
 * `fallback` is the asset being updated, when there is one. A reply is a patch, so a candidate
 * that says nothing about the angle must inherit the one already there rather than reset it —
 * which is why this takes the whole pair rather than one side of it.
 */
export function assetViewOf(
  asset: Partial<Asset> & { view?: Partial<AssetView> },
  fallback?: Partial<Asset> & { view?: Partial<AssetView> },
): AssetView {
  const view = asset.view ?? {};
  const prior = fallback?.view ?? {};
  return {
    angle: Number(view.angle ?? asset.angle ?? prior.angle ?? fallback?.angle ?? 0),
    distance: Number(view.distance ?? asset.distance ?? prior.distance ?? fallback?.distance ?? 0),
    width: Number(view.width ?? asset.width ?? prior.width ?? fallback?.width ?? 0),
    height: Number(view.height ?? asset.height ?? prior.height ?? fallback?.height ?? 0),
  };
}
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
  /** SHA-256 of the bytes, when the producer knows it (§5: optional integrity). */
  sha256?: string;
  /**
   * How large to draw it, as a multiple of the view's base tile. Absent means `1`.
   *
   * A hint, not an instruction: `AssetScale` explains why it is discrete, and a view that
   * ignores it is still conforming.
   */
  scale?: AssetScale;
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

/**
 * The agent's own account of what it is doing, from `PROTOCOL.md` §2.
 *
 * `unknown` means the agent has not reported a phase yet, which is why it is a phase rather
 * than the absence of `state`: a holder can tell "no report" from "reported unknown".
 */
export type AgentPhase = 'idle' | 'working' | 'error' | 'unknown';

/**
 * `state` — the agent-owned member of a nudelblase.
 *
 * **The holder MUST NOT write this.** It is the agent's report about itself, and a holder
 * that filled it in would hand the agent the holder's opinion of it on the next poll —
 * "agent said idle" and "we could not reach the agent" are different facts, and only the
 * first belongs in the document. A holder reads it and renders it, and that is all.
 */
export interface NudelblaseState {
  /** REQUIRED whenever `state` is present. */
  phase: AgentPhase;
  /** When the current phase began, ISO 8601. Informational, like a message's `createdAt`. */
  since?: string;
  /** Prose a person can read — what the agent is doing, or why it failed. */
  detail?: string;
}

/**
 * What an agent is asking the holder for, from `PROTOCOL.md` §6.
 *
 * `fetch` retrieves the bytes at `uri`; `match` searches what the holder holds and reports
 * what matched; `branch` creates a child nudelblase. The vocabulary is closed because the
 * holder has to know which action to take.
 */
export type QueryKind = 'fetch' | 'match' | 'branch';

/**
 * How a `fetch`'s bytes should reach the agent (§6.1).
 *
 * The agent states a preference and **MUST accept any method the holder uses**: `asset` adds
 * an asset to the next poll, `upload` POSTs to the agent's own `uploadUri`, and `content`
 * rides the poll itself. The last is the method that works when there is no network path
 * between the peers at all, which is the whole reason it exists.
 */
export type QueryDeliver = 'asset' | 'upload' | 'content';

/**
 * Where a query is in its life. The agent issues `requested`; the holder moves it on, and
 * the agent sees the outcome on the next poll.
 *
 * `refused` and `unreachable` are the holder saying it could not do it — and it MUST say so
 * rather than drop the query, because a silently dropped query leaves the agent waiting for
 * something that will never arrive.
 */
export type QueryState = 'requested' | 'fulfilled' | 'refused' | 'unreachable';

/**
 * What a `match` found (§6.2).
 *
 * A match is a **hint, not the bytes**: it says where something is, and an agent that wants
 * them follows up with a `fetch` naming the `uri` it was given. `line` is the excerpt when the
 * holder can give one, so an agent can often skip the fetch entirely.
 */
export interface QueryMatch {
  /** REQUIRED. What matched, addressed as an asset `uri` (§5). */
  uri: string;
  /** SHOULD. What a person would call it. */
  label?: string;
  /** OPTIONAL. The media type, when the holder knows it. */
  kind?: string;
  /** OPTIONAL. The size, so the agent can decide before fetching. */
  bytes?: number;
  /** OPTIONAL. The matching line or a short excerpt. */
  line?: string;
}

/**
 * The holder's answer, when it is information rather than a file (§6.3).
 *
 * One member for both kinds, so a peer reads the answer in one place: the bytes of a `fetch`
 * (base64, or `text` when they are text) and the matches of a `match`.
 *
 * §6.3 makes it **delivered once** — the holder keeps the query's `state` and drops the
 * `content`, because re-sending the bytes on every poll would turn an inline answer back into
 * the payload problem §5.3 exists to solve.
 */
export interface QueryContent {
  /** SHOULD. The media type of `base64`. */
  contentType?: string;
  /** The bytes, base64-encoded (`kind: "fetch"`). */
  base64?: string;
  /** SHOULD. The decoded length, so the agent can check what it received. */
  bytes?: number;
  /** OPTIONAL. The answer as text, when the bytes are text and base64 would be noise. */
  text?: string;
  /** What a `match` found (`kind: "match"`, §6.2). */
  matches?: QueryMatch[];
}

/**
 * `query` — the reply's other half, and the holder's work list (§6).
 *
 * This is the piggyback: the holder polls, the reply says what the agent needs, the holder
 * answers, and the next poll carries the result back. No second channel and no callback
 * address are needed, because the reply the holder already sends is the channel.
 */
export interface NudelblaseQuery {
  /** REQUIRED. Unique within the nudelblase, so a re-issued query merges onto the first. */
  id: string;
  /** REQUIRED. What the holder is being asked for. */
  kind: QueryKind;
  /** REQUIRED. Where the query is in its life. */
  state: QueryState;
  /** Prose a person can read — why the agent wants this. */
  why?: string;
  /** REQUIRED for `kind: 'fetch'`. What the holder retrieves and hands back. */
  uri?: string;
  /** REQUIRED for `kind: 'match'`. What to search for — a plain substring, never a regex (§6.2). */
  pattern?: string;
  /** OPTIONAL for `kind: 'fetch'`. How the bytes should arrive; defaults to `asset` (§6.1). */
  deliver?: QueryDeliver;
  /** OPTIONAL for `deliver: 'upload'`. Where the holder may POST the bytes (§6.1). */
  uploadUri?: string;
  /** The holder's answer, when it is information rather than a file (§6.3). */
  content?: QueryContent;
  /** OPTIONAL. Why a query was refused or unreachable. */
  detail?: string;
}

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
  /**
   * The agent's report about itself. Absent until an agent has said anything — the holder
   * only ever merges it from a reply (`nudelblase/exchange.ts#mergeReply`), never writes it.
   */
  state?: NudelblaseState;
  /**
   * What the agent needs from the holder. Absent until an agent asks for something — the
   * holder merges it from a reply and moves a query's `state` on as it answers it.
   */
  query?: NudelblaseQuery[];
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

/**
 * The lowest `pollMs` any peer may act on, from `PROTOCOL.md` §12.
 *
 * The protocol floors it because a holder that honours a smaller value floods the agent:
 * four requests a second is already abusive, and nothing about the protocol needs to be
 * asked faster. A holder MUST clamp a lower value up to this rather than honour it — the
 * obligation is the holder's, which is why the constant lives where both peers read it.
 */
export const POLL_FLOOR_MS = 250;

/**
 * The `application/*` types whose bytes are text a person reads.
 *
 * A separate list from `text/*` because these are just as viewable and just as commonly
 * mislabelled: `application/json` is a document, not an opaque blob. Types outside this
 * list — `application/pdf`, `application/zip`, `application/octet-stream` — stay `file`,
 * because a view that tried to render them as text would show mojibake.
 */
const TEXTUAL_APPLICATION = /^application\/(json|xml|yaml|x-yaml|toml|sql|javascript|ecmascript|x-ndjson|x-sh|rtf|\w+[.+-]json|\w+[.+-]xml)$/;

/**
 * The media type alone, lowercased and stripped of its parameters.
 *
 * Parameters matter more than they look: `text/plain; charset=utf-8` is what a browser
 * actually sends, and a bare `startsWith('text/')` on that works by luck while
 * `=== 'text/html'` silently fails. Splitting first makes every comparison exact.
 */
function bareMediaType(mediaType: string): string {
  return String(mediaType ?? '')
    .split(';')[0]
    .trim()
    .toLowerCase();
}

/**
 * Guess an asset kind from a media type or a URI, so a dropped file lands right.
 *
 * **The media type wins when there is one**, and that ordering is the whole point. The
 * board stores a dropped file behind an opaque `/api/content/<id>` URI, which carries no
 * extension at all — so a producer that knows the bytes are `text/markdown` and is then
 * overruled by a filename that says nothing gets `file`, and a view that could have shown
 * the document shows a generic icon instead.
 *
 * The URI is the *fallback*, not the first word: an extension is a guess about bytes
 * nobody described, while a media type is what the producer said they are.
 */
export function inferAssetKind(uri: string, mediaType = ''): AssetKind {
  const type = bareMediaType(mediaType);
  if (type) {
    // Before every prefix rule: an HTML document is a *frame*, not text to show, because
    // rendering its markup would be the point of it.
    if (type === 'text/html') return 'iframe';
    if (type.startsWith('image/')) return 'image';
    if (type.startsWith('video/')) return 'video';
    if (type.startsWith('audio/')) return 'audio';
    if (type.startsWith('text/')) return 'text';
    if (TEXTUAL_APPLICATION.test(type)) return 'text';
    // A media type we know, and that tells us the bytes are not a viewable kind. Falling
    // through to the extension here would let `cat.png` called `application/pdf` be drawn
    // as an image, which is exactly the guess the media type was there to prevent.
    return 'file';
  }

  const clean = uri.split('#')[0].split('?')[0].toLowerCase();
  if (/\.(png|jpe?g|gif|webp|avif|svg|bmp)$/.test(clean)) return 'image';
  if (/\.(mp4|webm|mov|m4v|ogv)$/.test(clean)) return 'video';
  if (/\.(mp3|wav|ogg|m4a|flac)$/.test(clean)) return 'audio';
  if (/\.(md|markdown|txt|json|csv|tsv|log|ya?ml|toml|ini)$/.test(clean)) return 'text';
  if (/\.html?$/.test(clean)) return 'iframe';
  if (clean) return 'file';
  return 'unknown';
}

/** Clamp a number into an inclusive range. */
export function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}
