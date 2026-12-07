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
  type AssetScale,
  type Nudelblase,
  type ProtocolConfig,
  type ViewConfig,
  inferAssetKind,
  normalizeAssetScale,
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
  NudelblaseQuery,
  NudelblaseState,
  ProtocolConfig,
  ProtocolVersion,
  QueryContent,
  QueryDeliver,
  QueryKind,
  QueryMatch,
  QueryState,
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

/** Whether a declared `kind` is shaped like a media type rather than a token. */
function looksLikeMediaType(value: string): boolean {
  return /^\w[\w.+-]*\/[\w.+-]+$/.test(value);
}

/**
 * The kind to **draw** an asset as, which is not always the `kind` it declares.
 *
 * `PROTOCOL.md` §5 says `kind` SHOULD be *a media type* (`text/plain`, `image/svg+xml`) or a short
 * lowercase token (`text`, `image`), and a peer MUST NOT refuse an unrecognised one. Both
 * spellings therefore arrive, and they need different handling:
 *
 *   - a **token** the view knows is the producer's word about what to draw, and is drawn as
 *     itself;
 *   - a **media type** describes the bytes rather than a place to draw them, so it is handed to
 *     `inferAssetKind` as the media type it is;
 *   - a token the view does **not** know (`document`) falls back to the URI, so `.txt` is text;
 *   - and `mediaType`, where a producer states it, is the last word before the URI.
 *
 * Reading a media-type `kind` is what makes a document an agent attaches visible. §5.1 gives the
 * agent's byte route as `/asset/<id>`, which carries **no extension** — so with the media type
 * discarded the URI has nothing to say, the asset draws as `file`, and a `file` is a glyph at
 * every scale. That is why a text file came back as three letters even at 4x.
 *
 * Only a slash-bearing value is read as a media type: `document` is a token, and handing it to
 * `inferAssetKind` would answer `file` — a guess from nothing, which would also stop the URI
 * being consulted at all.
 *
 * `capability` (§5.4) is deliberately unreachable from the media-type path: it is a declaration to
 * be loaded and invoked, and re-reading it as its URI's media type would draw a tile the protocol
 * says is not drawn.
 */
export function drawableKind(
  asset: Pick<Asset, 'kind' | 'uri'> & { mediaType?: string },
): AssetKind {
  const kind = String(asset.kind ?? '');

  // A token the view knows is respected as the producer's word, `file` and `unknown` included,
  // since second-guessing those would overrule a stated media type.
  if (ASSET_KIND_NAMES.has(kind)) return asset.kind;

  // An unknown `kind` shaped like a media type *is* one (§5), and is read as it. This is the case
  // that matters: §5.1's agent route is `/asset/<id>`, so the URI is extensionless and the media
  // type is the only thing that knows the bytes are text.
  const declared = looksLikeMediaType(kind) ? kind : String(asset.mediaType ?? '');
  return inferAssetKind(String(asset.uri ?? ''), declared);
}

/**
 * How large to draw an asset that stated no size of its own.
 *
 * The smallest step a document is legible at. `app/src/board/TextWidget.tsx` shows its contents
 * only from here up, because a 1× tile is an icon whatever it holds — so a document drawn at 1×
 * is a three-letter glyph and says nothing about the file.
 */
export const DOCUMENT_SCALE: AssetScale = 2;

/**
 * The size to **draw** an asset at, which is not always the `scale` it states.
 *
 * A stated step is the producer's own word and is honoured as it stands, because a view has no
 * business overruling it. The gap this closes is the asset that states **nothing**: a document
 * an agent attaches arrives with no `scale`, since `scale` is this board's own vocabulary and an
 * agent has no way to know which steps it offers (§1.2 makes presentation a view concern). Drawn
 * at the 1× default that asset is a glyph — the file the user asked for, fetched and perfectly
 * readable, showing as three letters. A view that knows a document needs room therefore gives it
 * the room, and the ring makes space for it (`app/src/board/geometry.ts#tileScale`).
 *
 * Only `text` is lifted, and deliberately: a picture, a video or an opaque file says what it is
 * at 1×, so growing those would rearrange a board for no gain.
 */
export function readableScale(
  asset: Pick<Asset, 'kind' | 'uri' | 'scale' | 'source'> & { mediaType?: string },
): AssetScale {
  if (asset.scale !== undefined) return normalizeAssetScale(asset.scale);
  if (drawableKind(asset) === 'text') return DOCUMENT_SCALE;
  // An asset whose kind the bytes might still settle gets the room too, because the tile has to
  // be big enough for the document it may turn out to be — a peeked tile that stayed at 1x
  // would show a glyph either way, and the room is what makes looking worth doing.
  if (kindIsProvisional(asset)) return DOCUMENT_SCALE;
  return normalizeAssetScale(undefined);
}

/**
 * Whether the type a peer **served** says the bytes are text this view can show.
 *
 * §5 tolerates any `kind` a peer sends, so a producer may declare one this view cannot place
 * and name a URI that says nothing either — §5.1's agent route is `/asset/<id>`, which carries
 * no extension. The bytes are then the only word left, and the response's `Content-Type` is
 * what carries it: a textual type means a document this view can render as markdown.
 *
 * Deliberately **only** the textual answer. An upgraded `image` would draw bytes the URI never
 * claimed, and an upgraded `iframe` would run a peer's markup on the strength of a guessed type
 * — neither is a thing a view should do on its own initiative. Text is the one case where the
 * worse outcome is merely a tile that shows what the file says.
 */
export function servedAsText(mediaType: string): boolean {
  return inferAssetKind('', mediaType) === 'text';
}

/**
 * Whether a served type tells us **nothing** about the bytes.
 *
 * `application/octet-stream` is the type a server sends when it has no idea what a file is, and
 * an empty one is a server that did not say. Both are an absence of information rather than a
 * claim about the bytes — which is why they are the two cases where reading the bytes is the
 * only way left to find out what they are. A `text/html` or an `image/png` is a claim, and is
 * taken at its word (see `app/src/board/model.ts#servedAsText`).
 */
export function typeSaysNothing(mediaType: string): boolean {
  const type = String(mediaType ?? '').split(';')[0].trim().toLowerCase();
  return type === '' || type === 'application/octet-stream' || type === 'binary/octet-stream';
}

/**
 * Whether these bytes open with text a person could read.
 *
 * The last resort after `kind`, URI **and** served type have all said nothing — the live case of
 * an agent serving a markdown file at section 5.1's extensionless `/asset/<id>` route, where a
 * static server has no extension to guess from and answers `application/octet-stream`. The bytes
 * are then the only witness, and a document is exactly the thing whose contents are the evidence.
 *
 * Two tells, in the order that avoids reading more than needed. A NUL byte in the opening window
 * is the classic binary marker, and no text format contains one. Failing that, the window must
 * decode as UTF-8 — strictly, so a file of arbitrary bytes does not pass as text merely because
 * most byte values are printable.
 *
 * The one exception is a character **cut by the window's own edge**: reading a fixed number of
 * bytes can land inside a multi-byte character, and the fragment left behind is a valid lead byte
 * plus fewer continuations than it expects — not invalid text, just unfinished. Only that tail is
 * forgiven (`utf8IncompleteTail`), because trimming anything else would let a genuinely binary
 * file pass by discarding whatever bytes made it invalid.
 *
 * Deliberately a **narrow** question: it asks whether text could be read, never what the text
 * means. A file that answers yes is shown; one that answers no keeps the glyph it already had.
 */
export function looksLikeText(bytes: Uint8Array | ArrayBuffer): boolean {
  const window = bytes instanceof Uint8Array ? bytes.subarray(0, 4096) : new Uint8Array(bytes, 0, Math.min(4096, bytes.byteLength));
  for (const byte of window) if (byte === 0) return false;

  // How many continuation bytes a lead byte expects, or `0` for something that cannot lead one.
  const continuationsFor = (lead: number): number => {
    if (lead >= 0xc2 && lead <= 0xdf) return 1;
    if (lead >= 0xe0 && lead <= 0xef) return 2;
    if (lead >= 0xf0 && lead <= 0xf4) return 3;
    return 0;
  };

  return utf8IncompleteTail(window) !== 0 || decodes(new TextDecoder('utf-8', { fatal: true }), window);

  /** The length of a trailing byte sequence that is an *unfinished* character, else `0`. */
  function utf8IncompleteTail(window: Uint8Array): number {
    for (let suffix = 2; suffix <= 3 && suffix < window.length; suffix += 1) {
      const lead = window[window.length - suffix];
      const expected = continuationsFor(lead);
      if (expected === 0 || suffix > expected) continue;
      let continuations = 0;
      for (let at = window.length - suffix + 1; at < window.length; at += 1) {
        if (window[at] < 0x80 || window[at] > 0xbf) break;
        continuations += 1;
      }
      if (continuations === suffix - 1 && decodes(new TextDecoder('utf-8', { fatal: true }), window.subarray(0, window.length - suffix))) {
        return suffix;
      }
    }
    return 0;
  }

  function decodes(decoder: TextDecoder, subject: Uint8Array): boolean {
    try {
      decoder.decode(subject);
      return true;
    } catch {
      return false;
    }
  }
}

/**
 * Whether the kind this view can draw is a **guess the bytes could settle**.
 *
 * True only for an agent asset that draws as `file` or `unknown`. An agent's `kind` is a remote
 * peer's word about bytes this board has never seen, and §5.1's route says nothing about them,
 * so there is genuinely nothing to classify from — which is how a shopping list arrived as a
 * black tile and a `•`.
 *
 * A **holder** asset is excluded, and not as a shortcut: this board classifies one when it is
 * created, from the dropped file's own type, so its `file` is already an answer rather than a
 * gap. Peeking at those would mean pulling a dropped archive into storage to confirm it is one.
 */
export function kindIsProvisional(
  asset: Pick<Asset, 'kind' | 'uri' | 'source'> & { mediaType?: string },
): boolean {
  if (asset.source !== 'agent') return false;
  const drawn = drawableKind(asset);
  return drawn === 'file' || drawn === 'unknown';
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
