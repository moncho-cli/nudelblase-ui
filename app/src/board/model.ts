/**
 * The board's UI model.
 *
 * Everything the protocol defines — `Asset`, `Conversation`, the config split,
 * `Nudelblase` — comes from the `nudelblase/` realm and is re-exported here. That
 * is deliberate: there is exactly one definition of an asset, one of a
 * conversation, and one statement of which config keys the protocol owns. The
 * board cannot drift from the protocol it implements, and a field renamed in the
 * protocol cannot stay stale here.
 *
 * What belongs in this file is only what is *this board's*:
 *
 *   - how much of a nudelblase to draw (`LevelOfDetail` and the zoom thresholds);
 *   - the document that holds many of them (`Board`, `Camera`, `BoardConfig`);
 *   - the small amount of state that belongs to talking to an agent (`BubbleAgentState`);
 *   - `Bubble`, the board's word for *how a nudelblase is drawn*, never a second
 *     definition of what one is.
 *
 * The dependency runs one way: this file imports the protocol, never the reverse.
 */
import {
  DEFAULT_PROTOCOL_CONFIG,
  ASSET_KIND_NAMES,
  type Asset,
  type AssetKind,
  type Nudelblase,
  type ProtocolConfig,
  type ViewConfig,
  inferAssetKind,
} from '../../../nudelblase/model.ts';

export type {
  AgentPhase,
  Asset,
  AssetKind,
  AssetLayout,
  AssetScale,
  AssetSource,
  AssetView,
  Conversation,
  ConversationMessage,
  MessageRole,
  Nudelblase,
  NudelblaseConfig,
  NudelblaseRequest,
  NudelblaseState,
  ProtocolConfig,
  ProtocolVersion,
  ViewConfig,
} from '../../../nudelblase/model.ts';
export {
  ASSET_SCALES,
  DEFAULT_PROTOCOL_CONFIG,
  NUDELBLASE_NODE_TYPE,
  POLL_FLOOR_MS,
  PROTOCOL_CONFIG_KEYS,
  VIEW_CONFIG_KEYS,
  assetViewOf,
  clamp,
  inferAssetKind,
  normalizeAssetScale,
} from '../../../nudelblase/model.ts';

/** How much of a nudelblase to draw, chosen from the camera zoom. */
export type LevelOfDetail = 'dots' | 'compact' | 'full';

/**
 * The kind to **draw** an asset as, which is not always the `kind` it declares.
 *
 * `PROTOCOL.md` §5 keeps the vocabulary open and a peer MUST NOT refuse an unrecognised kind,
 * so a producer may well send one no view has heard of — a live agent sent `document` for a
 * `.txt` file. The declared kind is still the producer's word and is never thrown away; it
 * simply cannot decide what to draw, and the URI can:
 *
 *   - a kind the view knows is drawn as itself;
 *   - anything else falls back to `inferAssetKind` on the URI, so `list.txt` is shown as text
 *     rather than as a three-letter glyph, and a `.png` advertised as `picture` still draws;
 *   - an unknown kind on an extensionless URI stays `unknown`, which is honest.
 *
 * `capability` (§5.4) is deliberately *not* in that fallback: it is a declaration to be
 * loaded and invoked, and re-reading it as its URI's media type would draw a tile the
 * protocol says is not drawn.
 */
export function drawableKind(asset: Pick<Asset, 'kind' | 'uri'>): AssetKind {
  // §5 keeps the vocabulary open, so `kind` can be a word outside the union — a live agent
  // sent `document` for a `.txt` file. A value this view cannot place cannot decide what to
  // draw, so the URI does; a kind it *does* know is respected as the producer's word, `file`
  // and `unknown` included, since second-guessing those would overrule a stated media type.
  if (ASSET_KIND_NAMES.has(String(asset.kind))) return asset.kind;
  return inferAssetKind(String(asset.uri ?? ''));
}

/** What the board knows about its last exchange with an agent. */
export type AgentStatus = 'idle' | 'ok' | 'error';

export interface BubbleAgentState {
  lastPingAt: string | null;
  lastStatus: AgentStatus;
  lastError: string | null;
  /** Set while a ping is in flight so a slow agent is not pinged twice. */
  inFlight: boolean;
  /**
   * Set when something the agent has not seen has just happened — a user line.
   *
   * Without it a Bubble only looks again once `pollMs` has elapsed, so a message typed a
   * moment after a poll would sit unanswered for nearly a whole interval, which reads as an
   * agent that did not notice
   * (`app/src/board/scheduling.ts#isDue`). Cleared when the exchange completes, whether it
   * answered or failed, so a dead agent is not retried faster than its own interval.
   */
  needsPing: boolean;
}

/**
 * The board's config: the protocol's keys plus the view keys, all resolved.
 *
 * The protocol types the view keys as optional, because a view is free to invent
 * its own; this board requires them, because it is the view that has to have a
 * width and a tint to draw with. Borrowing the protocol's key *meanings* while
 * requiring them is the point — the protocol decides what a key is, the board
 * decides that it is always there.
 */
export type BubbleConfig = ProtocolConfig & ViewConfig;

/**
 * The board's word for a nudelblase it is drawing: the protocol object, plus the
 * local state of the exchange with its agent. The agent state is not part of the
 * protocol — it is this board's record of what happened when it called — so it is
 * added here rather than defined in the realm.
 */
export type Bubble = Omit<Nudelblase, 'config'> & {
  config: BubbleConfig;
  agent: BubbleAgentState;
};

/**
 * A fresh config. A function, not a shared constant, so two Bubbles can never be
 * handed the same mutable object.
 */
export function defaultBubbleConfig(): BubbleConfig {
  return {
    ...DEFAULT_PROTOCOL_CONFIG,
    radius: 210,
    layout: 'ring',
    collapsed: false,
    locked: false,
    opacity: 1,
  };
}

export const EMPTY_AGENT_STATE: BubbleAgentState = {
  lastPingAt: null,
  lastStatus: 'idle',
  lastError: null,
  inFlight: false,
  needsPing: false,
};

export interface Camera {
  /** Board coordinate shown at the viewport origin. */
  x: number;
  y: number;
  zoom: number;
}

export interface BoardConfig {
  minZoom: number;
  maxZoom: number;
  showGrid: boolean;
  gridSize: number;
  background: string;
}

/**
 * An asset that belongs to no Bubble: it sits on the board itself.
 *
 * The protocol's `Asset` is positioned *relative* — an `angle` and a `distance` from a
 * nudelblase's centre — so it has nowhere to be once there is no centre to be relative
 * to. A loose asset therefore states its own position, and `x`/`y` are what make it a
 * different thing from an `Asset` rather than an `Asset` with unused fields.
 *
 * The relative fields are still carried, untouched. An asset keeps its whole shape
 * when it moves between the board and a Bubble, so attaching one is never a translation
 * that could lose a field the protocol defined.
 */
export type LooseAsset = Asset & {
  /** Position on the plane, in board px — the tile's centre. */
  x: number;
  y: number;
};

/** The board document: many nudelblases on one infinite plane. Not protocol. */
export interface Board {
  version: number;
  camera: Camera;
  config: BoardConfig;
  /**
   * The nudelblases, and the assets that belong to none of them.
   *
   * `objects` is the protocol's array and stays Bubbles only; loose assets are the
   * board's own idea of a thing on the plane that is not a nudelblase, so they live
   * beside it rather than in it. Keeping them out is what lets a document validate as
   * protocol-shaped while the board still has somewhere to put a dropped file.
   */
  objects: Bubble[];
  looseAssets: LooseAsset[];
}

/** The document version this build writes. */
export const BOARD_VERSION = 1;

/** The zoom range: far enough out to survey thousands of Bubbles. */
export const ZOOM_MIN = 0.02;
export const ZOOM_MAX = 20;

/** Zoom below which assets collapse to dots, then to compact rows. */
export const LOD_DOT_ZOOM = 0.15;
export const LOD_COMPACT_ZOOM = 0.45;

export const DEFAULT_BOARD_CONFIG: BoardConfig = {
  minZoom: ZOOM_MIN,
  maxZoom: ZOOM_MAX,
  showGrid: true,
  gridSize: 48,
  background: '#14151a',
};

/** The level of detail to draw at a given camera zoom. */
export function lodFor(zoom: number): LevelOfDetail {
  if (zoom < LOD_DOT_ZOOM) return 'dots';
  if (zoom < LOD_COMPACT_ZOOM) return 'compact';
  return 'full';
}
