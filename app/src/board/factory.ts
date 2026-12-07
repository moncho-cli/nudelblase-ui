/**
 * Construction and normalisation of board documents.
 *
 * `normalize*` matters at every boundary the document crosses — a file on disk
 * written by an older build, an agent's reply, a hand-edited JSON export — so a
 * partial document is filled up to the current shape instead of crashing the
 * renderer on a missing field.
 *
 * An asset is normalised from `uri`. A document written before the protocol
 * settled on `uri` recorded `url` (and, for a dropped file, a browser-side
 * `blobId`); both are read so an older board still opens, and both are dropped on
 * the way out. Carrying the old spelling forever would mean the field the protocol
 * The same treatment applies to the node geometry. It is JSON Canvas's now
 * (`type`, `width`, `height`, `color`, `label`) but a board saved before that
 * adoption kept `width`, `tint` and `title` inside `config`. Those are read as the
 * fallback for the node fields, so opening an old board does not lose a size, an
 * accent or a name — and the geometry is written in one place, on the node.
 */
import {
  BOARD_VERSION,
  DEFAULT_BOARD_CONFIG,
  EMPTY_AGENT_STATE,
  NUDELBLASE_NODE_TYPE,
  type NudelblaseState,
  assetViewOf,
  clamp,
  defaultBubbleConfig,
  inferAssetKind,
  normalizeAssetScale,
  type Asset,
  type AssetSource,
  type Board,
  type Bubble,
  type BubbleConfig,
  type Camera,
  type ConversationMessage,
  type LooseAsset,
  type MessageRole,
  type NudelblaseQuery,
  type QueryContent,
  type QueryMatch,
} from './model.ts';
import { PROTOCOL_VERSION_STRING } from '../../../nudelblase/protocol.ts';

/** A short, collision-resistant id. Prefixed so ids are readable in a dump. */
export function newId(prefix: string): string {
  const random =
    typeof globalThis.crypto?.randomUUID === 'function'
      ? globalThis.crypto.randomUUID().slice(0, 8)
      : Math.random().toString(36).slice(2, 10);
  return `${prefix}_${random}`;
}

export function createMessage(role: MessageRole, text: string): ConversationMessage {
  return { id: newId('msg'), role, text, createdAt: new Date().toISOString() };
}

export interface CreateAssetInput {
  uri: string;
  label?: string;
  kind?: Asset['kind'];
  angle?: number;
  distance?: number;
  width?: number;
  height?: number;
  source?: AssetSource;
  note?: string;
  mediaType?: string;
  bytes?: number;
  scale?: Asset['scale'];
}

export function createAsset(input: CreateAssetInput): Asset {
  const label = input.label ?? input.uri.split('/').pop()?.split('?')[0] ?? 'asset';
  return {
    id: newId('ast'),
    kind: input.kind ?? inferAssetKind(input.uri, input.mediaType ?? ''),
    uri: input.uri,
    label,
    angle: input.angle ?? 0,
    distance: input.distance ?? defaultBubbleConfig().radius,
    width: input.width ?? 0,
    height: input.height ?? 0,
    source: input.source ?? 'holder',
    createdAt: new Date().toISOString(),
    ...(input.note ? { note: input.note } : {}),
    ...(input.mediaType ? { mediaType: input.mediaType } : {}),
    ...(typeof input.bytes === 'number' ? { bytes: input.bytes } : {}),
    ...(input.scale && input.scale !== 1 ? { scale: input.scale } : {}),
  };
}

export interface CreateBubbleInput {
  x: number;
  y: number;
  title?: string;
  /** The JSON Canvas accent. Left off, a Bubble takes the default tint. */
  color?: string;
  config?: Partial<BubbleConfig>;
}

export function createBubble(input: CreateBubbleInput): Bubble {
  const config = defaultBubbleConfig();
  return {
    id: newId('bub'),
    version: PROTOCOL_VERSION_STRING,
    type: NUDELBLASE_NODE_TYPE,
    x: input.x,
    y: input.y,
    width: DEFAULT_NODE_WIDTH,
    height: DEFAULT_NODE_HEIGHT,
    color: input.color ?? DEFAULT_NODE_COLOR,
    label: input.title ?? DEFAULT_NODE_LABEL,
    conversation: { messages: [] },
    assets: [],
    config: {
      ...config,
      ...input.config,
    },
    agent: { ...EMPTY_AGENT_STATE },
  };
}

export function normalizeCamera(input: Partial<Camera> | undefined): Camera {
  return {
    x: Number(input?.x ?? 0),
    y: Number(input?.y ?? 0),
    zoom: clamp(Number(input?.zoom ?? 1), DEFAULT_BOARD_CONFIG.minZoom, DEFAULT_BOARD_CONFIG.maxZoom),
  };
}

/** A nudelblase as it may arrive off disk: JSON Canvas geometry optional, since a
 * document saved before the adoption carried it inside `config` instead. */
type LegacyBubble = Partial<Bubble> & {
  config?: Partial<BubbleConfig> & { tint?: string; title?: string };
};

/** The height given to a node whose size nothing has stated yet. */
export const DEFAULT_NODE_HEIGHT = 220;

/** The label given to a node that was never named. */
export const DEFAULT_NODE_LABEL = 'Bubble';

/** The width given to a node whose size nothing has stated yet. */
export const DEFAULT_NODE_WIDTH = 320;

/** The colour given to a node that was never tinted. */
export const DEFAULT_NODE_COLOR = '#6f8cff';

/**
 * Drop the three keys the node absorbed when JSON Canvas geometry was adopted.
 *
 * An old document wrote `title`, `tint` and `width` inside `config`; the node
 * carries them now as `label`, `color` and `width`. Reading them above keeps their
 * *values*, and removing them here keeps them from also lingering in `config` —
 * otherwise the same fact would live in two places and a reader could not tell
 * which one won. Only these three are dropped: every other view key (and every
 * key a future view invents) passes through untouched, which is the protocol's
 * promise to a view.
 */
function withoutMigratedKeys(
  config: (Partial<BubbleConfig> & { tint?: string; title?: string; width?: number }) | undefined,
): Partial<BubbleConfig> {
  const { tint: _tint, title: _title, width: _width, ...rest } = config ?? {};
  return rest as Partial<BubbleConfig>;
}

/** An asset as it may arrive off disk, including the pre-protocol spelling. */
type LegacyAsset = Partial<Asset> & { url?: string; blobId?: string };
export function normalizeAsset(input: LegacyAsset): Asset {
  // `uri` is the protocol's field; `url` is what an older board wrote.
  const uri = String(input.uri ?? input.url ?? '');
  const defaults = defaultBubbleConfig();
  const view = assetViewOf(input);
  return {
    id: input.id ?? newId('ast'),
    kind: input.kind ?? inferAssetKind(uri, input.mediaType ?? ''),
    uri,
    label: input.label ?? (uri.split('/').pop() ?? 'asset'),
    // §5 nests presentation under `view`; this board stores the same four numbers flat. Both
    // spellings are read, and `view` wins — see `nudelblase/model.ts#assetViewOf`.
    // The board's default placement is on the ring at the bubble's radius, so an asset that
    // says nothing about distance lands there rather than at the centre.
    ...view,
    distance: view.distance || defaults.radius,
    // Anything that is not the agent's came from this board — the holder (`PROTOCOL.md` §5).
    // A legacy `user` reads the same way, so an older document opens unchanged.
    source: input.source === 'agent' ? 'agent' : 'holder',
    createdAt: input.createdAt ?? new Date().toISOString(),
    ...(input.note ? { note: input.note } : {}),
    ...(input.mediaType ? { mediaType: input.mediaType } : {}),
    ...(typeof input.bytes === 'number' ? { bytes: input.bytes } : {}),
    ...(typeof input.sha256 === 'string' ? { sha256: input.sha256 } : {}),
    // A scale of 1 is the default and is left off, so an asset that never grows beyond its
    // base size carries no key saying so — the document stays as small as its meaning.
    ...(input.scale && normalizeAssetScale(input.scale) !== 1
      ? { scale: normalizeAssetScale(input.scale) }
      : {}),
  };
}

/**
 * The version to record on a nudelblase that arrived without one.
 *
 * A nudelblase must always state which protocol it was written against, so that a
 * peer can tell whether it can work on it at all. An older or hand-made document
 * carries no version; leaving it empty would make `version` an unreadable string
 * and report a well-formed document as malformed, so the current protocol version
 * is stamped on instead. An explicit version is never rewritten — that would hide a
 * genuine incompatibility behind a plausible-looking one.
 */
export function stampVersion(version: unknown): string {
  const text = String(version ?? '').trim();
  return text || PROTOCOL_VERSION_STRING;
}

/**
 * The agent's own `state` block, made renderable without inventing anything.
 *
 * This is the one member the board normalises and never authors: `state` is agent-owned
 * (`PROTOCOL.md` §2), so there is no default phase to supply — a missing report must stay
 * missing rather than becoming a board-supplied `idle` the agent would read back. The
 * normaliser only makes a present block safe to draw: an unreadable phase falls to
 * `unknown`, which is exactly what "the agent has not reported a phase" means.
 */
export function normalizeState(input: Partial<NudelblaseState> | undefined): NudelblaseState {
  const phase = input?.phase;
  return {
    phase: phase === 'idle' || phase === 'working' || phase === 'error' ? phase : 'unknown',
    ...(typeof input?.since === 'string' ? { since: input.since } : {}),
    ...(typeof input?.detail === 'string' ? { detail: input.detail } : {}),
  };
}

/**
 * A query off disk, as the protocol defines it (§6).
 *
 * Read leniently, like every other boundary: a query missing a part is filled to a workable
 * one rather than dropped, because dropping it would leave an agent waiting for something the
 * holder silently threw away. `kind` and `state` fall back to the protocol's starting point —
 * a `fetch` the holder has not acted on yet.
 *
 * An *id* is the one thing that cannot be defaulted: it is the merge key, so a query without
 * one is discarded rather than given a fresh id on every load.
 */
export function normalizeQuery(input: Partial<NudelblaseQuery>): NudelblaseQuery | null {
  const id = typeof input?.id === 'string' ? input.id.trim() : '';
  if (!id) return null;

  const kind = input.kind === 'branch' ? 'branch' : input.kind === 'match' ? 'match' : 'fetch';
  const state =
    input.state === 'fulfilled' || input.state === 'refused' || input.state === 'unreachable'
      ? input.state
      : 'requested';
  const deliver =
    input.deliver === 'upload' || input.deliver === 'content' ? input.deliver : undefined;

  return {
    id,
    kind,
    state,
    ...(typeof input.why === 'string' ? { why: input.why } : {}),
    ...(typeof input.uri === 'string' ? { uri: input.uri } : {}),
    ...(typeof input.pattern === 'string' ? { pattern: input.pattern } : {}),
    // §6.1's default is `asset`, so leaving it out is the same as naming it. Only the two
    // spellings that actually change what the holder does are recorded.
    ...(deliver ? { deliver } : {}),
    ...(typeof input.uploadUri === 'string' ? { uploadUri: input.uploadUri } : {}),
    ...(input.content ? { content: normalizeQueryContent(input.content) } : {}),
    ...(typeof input.detail === 'string' ? { detail: input.detail } : {}),
  };
}

/**
 * A §6.3 `content`, carried through with only its own members kept.
 *
 * Rebuilt rather than spread, and every member checked for the type §6.3 gives it: this is
 * the holder's answer, and an answer that survives a save/load round trip has to be the same
 * answer. An unrecognised key is dropped rather than carried, so a hand-edited document cannot
 * smuggle something arbitrary into what a view treats as an answer.
 */
export function normalizeQueryContent(input: QueryContent): QueryContent {
  const matches = Array.isArray(input.matches)
    ? input.matches
        .filter(
          (match): match is QueryMatch =>
            Boolean(match) && typeof match.uri === 'string' && match.uri.length > 0,
        )
        .map((match) => ({
          uri: match.uri,
          ...(typeof match.label === 'string' ? { label: match.label } : {}),
          ...(typeof match.kind === 'string' ? { kind: match.kind } : {}),
          ...(Number.isFinite(match.bytes) ? { bytes: match.bytes } : {}),
          ...(typeof match.line === 'string' ? { line: match.line } : {}),
        }))
    : undefined;

  return {
    ...(typeof input.contentType === 'string' ? { contentType: input.contentType } : {}),
    ...(typeof input.base64 === 'string' ? { base64: input.base64 } : {}),
    ...(Number.isFinite(input.bytes) ? { bytes: input.bytes } : {}),
    ...(typeof input.text === 'string' ? { text: input.text } : {}),
    ...(matches ? { matches } : {}),
  };
}

export function normalizeBubble(input: LegacyBubble): Bubble {
  const messages = Array.isArray(input.conversation?.messages) ? input.conversation.messages : [];
  // A board saved before the JSON Canvas adoption kept these three in `config`.
  const legacy = (input.config ?? {}) as Partial<BubbleConfig> & { tint?: string; title?: string };
  return {
    id: input.id ?? newId('bub'),
    version: stampVersion(input.version),
    type: input.type ?? NUDELBLASE_NODE_TYPE,
    x: Number(input.x ?? 0),
    y: Number(input.y ?? 0),
    width: Math.round(Number(input.width ?? DEFAULT_NODE_WIDTH)),
    height: Math.round(Number(input.height ?? DEFAULT_NODE_HEIGHT)),
    color: String(input.color ?? legacy.tint ?? DEFAULT_NODE_COLOR),
    label: String(input.label ?? legacy.title ?? DEFAULT_NODE_LABEL),
    conversation: {
      messages: messages.filter((m) => m && typeof m.text === 'string').map((m) => ({
        id: m.id ?? newId('msg'),
        role: m.role === 'agent' || m.role === 'system' ? m.role : 'user',
        text: m.text,
        createdAt: m.createdAt ?? new Date().toISOString(),
      })),
    },
    assets: Array.isArray(input.assets) ? input.assets.map(normalizeAsset) : [],
    // The agent's own report, carried through untouched: the holder never writes it, so
    // there is nothing here to default — absent means no agent has said anything yet.
    ...(input.state ? { state: normalizeState(input.state) } : {}),
    // Absent rather than an empty array, so a board where nothing has been asked carries no
    // `query` key at all — the same rule `mergeReply` keeps (`nudelblase/exchange.ts`).
    ...(Array.isArray(input.query) && input.query.length > 0
      ? { query: input.query.map(normalizeQuery).filter((query): query is NudelblaseQuery => Boolean(query)) }
      : {}),
    config: {
      ...defaultBubbleConfig(),
      ...withoutMigratedKeys(input.config as Partial<BubbleConfig> | undefined),
    },
    agent: { ...EMPTY_AGENT_STATE, ...(input.agent ?? {}), inFlight: false },
  };
}

export function emptyBoard(): Board {
  return {
    version: BOARD_VERSION,
    camera: { x: 0, y: 0, zoom: 1 },
    config: { ...DEFAULT_BOARD_CONFIG },
    objects: [],
    looseAssets: [],
  };
}

/** Coerce anything that claims to be a board document into one we can render. */
export function normalizeBoard(input: unknown): Board {
  const source = (input ?? {}) as Partial<Board>;
  return {
    version: BOARD_VERSION,
    camera: normalizeCamera(source.camera),
    config: { ...DEFAULT_BOARD_CONFIG, ...(source.config ?? {}) },
    objects: Array.isArray(source.objects) ? source.objects.map(normalizeBubble) : [],
    // A document written before loose assets existed simply has none. Reading a missing
    // array as empty is what lets an older board open without a migration step.
    looseAssets: Array.isArray(source.looseAssets)
      ? source.looseAssets.map(normalizeLooseAsset)
      : [],
  };
}

/**
 * A loose asset off disk: the protocol's fields plus the board position it gained.
 *
 * Position is defaulted rather than required, because an asset is only loose once the
 * board says so — a document that listed one without a position would otherwise place it
 * at the origin, which is a real spot on the plane and not obviously wrong.
 */
export function normalizeLooseAsset(input: Partial<LooseAsset>): LooseAsset {
  return {
    ...normalizeAsset(input),
    x: Number(input.x ?? 0),
    y: Number(input.y ?? 0),
  };
}
