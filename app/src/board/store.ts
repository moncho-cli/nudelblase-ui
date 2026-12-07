/**
 * The board reducer. Every change to the document goes through here, so the
 * document has exactly one writer and the view stays a projection of it.
 *
 * The reducer is pure: it never touches the DOM, storage or the network. That
 * is what lets the Node test runner exercise it directly, and it is why the
 * autosave and agent-polling side effects live in hooks instead.
 *
 * It also returns the *same* state object when an action changes nothing. That
 * matters for more than tidiness: React re-renders on a new reference, so a
 * ping that matched no Bubble, or a move of a locked Bubble, must not churn the
 * board.
 */
import { createAsset, createBubble, createMessage } from './factory.ts';
import type { CreateAssetInput, CreateBubbleInput } from './factory.ts';
import { LOOSE_TILE, bubbleBounds, isVisible } from './geometry.ts';
import type { Bounds } from './geometry.ts';
import {
  clamp,
  normalizeAssetScale,
  type Asset,
  type Board,
  type BoardConfig,
  type Bubble,
  type BubbleAgentState,
  type BubbleConfig,
  type AssetScale,
  type Camera,
  type LevelOfDetail,
    type LooseAsset,
    type MessageRole,
    type NudelblaseQuery,
  } from './model.ts';
import {
  clearSentQueryContent,
  mergeAgentReply,
  mergeQueryAnswers,
  type AgentBubblePatch,
} from './merge.ts';

/**
 * The JSON Canvas fields a view may set on a node.
 *
 * Position and identity stay out of it: those are what the protocol reserves for
 * the holder, so a view renames or recolours a nudelblase but never relocates it.
 */
export interface NodeFieldPatch {
  label?: string;
  color?: string;
  width?: number;
}

export type BoardAction =
  | { type: 'replace'; board: Board }
  | { type: 'camera'; x?: number; y?: number; zoom?: number }
  | { type: 'boardConfig'; config: Partial<BoardConfig> }
  | { type: 'addBubble'; input: CreateBubbleInput; id: string }
  | { type: 'removeBubble'; id: string }
  | { type: 'moveBubble'; id: string; x: number; y: number }
  | { type: 'select'; id: string | null }
  | { type: 'configBubble'; id: string; config: Partial<BubbleConfig> }
  | { type: 'nodeFields'; id: string; patch: NodeFieldPatch }
  | { type: 'message'; id: string; role: MessageRole; text: string }
  | { type: 'addAsset'; id: string; input: CreateAssetInput }
  | { type: 'removeAsset'; id: string; assetId: string }
  /** Resize one asset's tile. The circle re-solves from the assets it holds. */
  | { type: 'scaleAsset'; id: string; assetId: string; scale: AssetScale }
  /** Drop an asset onto the board, taking it out of the Bubble that held it. */
  | { type: 'detachAsset'; id: string; assetId: string; x: number; y: number }
  /** Move a loose asset to a new spot on the board. */
  | { type: 'moveLooseAsset'; assetId: string; x: number; y: number }
  /** Put a loose asset into a Bubble, where it becomes one of that Bubble's own. */
  | { type: 'attachAsset'; assetId: string; id: string }
  /** Drop an asset on the board that never belonged to a Bubble. */
  | { type: 'dropAsset'; input: CreateAssetInput; x: number; y: number }
  | { type: 'removeLooseAsset'; assetId: string }
  | { type: 'agentStart'; id: string }
  | { type: 'agentResult'; id: string; patch: AgentBubblePatch }
  | { type: 'agentError'; id: string; message: string }
  /** The holder's answers to the queries an agent asked (§6); merged by id. */
  | { type: 'queryAnswers'; id: string; answers: NudelblaseQuery[] }
  /** A poll has gone out carrying any `content`, so the bytes may be dropped (§6.3). */
  | { type: 'queryContentSent'; id: string };

/** Which Bubble is selected is view state, not document state, so it rides alongside. */
export interface BoardState {
  board: Board;
  selectedId: string | null;
  lod: LevelOfDetail;
}

/**
 * Apply `fn` to one Bubble. Returns the state untouched when no Bubble carries
 * the id, which is what keeps a stray action from re-rendering the board.
 */
function withBubble(
  state: BoardState,
  id: string,
  fn: (bubble: Bubble) => Bubble,
): BoardState {
  const index = state.board.objects.findIndex((bubble) => bubble.id === id);
  if (index === -1) return state;

  const current = state.board.objects[index];
  const next = fn(current);
  if (next === current) return state;

  const objects = [...state.board.objects];
  objects[index] = next;
  return { ...state, board: { ...state.board, objects } };
}

function patchAgent(bubble: Bubble, patch: Partial<BubbleAgentState>): Bubble {
  return { ...bubble, agent: { ...bubble.agent, ...patch } };
}

export function boardReducer(state: BoardState, action: BoardAction): BoardState {
  switch (action.type) {
    case 'replace': {
      // Normalised by the caller: a document off disk or out of a file is not
      // trusted to carry every field the renderer reads.
      return { ...state, board: action.board, selectedId: null };
    }

    case 'camera': {
      const { camera, config } = state.board;
      const next: Camera = {
        x: action.x ?? camera.x,
        y: action.y ?? camera.y,
        zoom: clamp(action.zoom ?? camera.zoom, config.minZoom, config.maxZoom),
      };
      if (next.x === camera.x && next.y === camera.y && next.zoom === camera.zoom) return state;
      return { ...state, board: { ...state.board, camera: next } };
    }

    case 'boardConfig':
      return {
        ...state,
        board: { ...state.board, config: { ...state.board.config, ...action.config } },
      };

    case 'addBubble': {
      const bubble = createBubble(action.input);
      bubble.id = action.id;
      return {
        ...state,
        board: { ...state.board, objects: [...state.board.objects, bubble] },
        selectedId: bubble.id,
      };
    }

    case 'removeBubble': {
      const objects = state.board.objects.filter((bubble) => bubble.id !== action.id);
      if (objects.length === state.board.objects.length) return state;
      return {
        ...state,
        board: { ...state.board, objects },
        selectedId: state.selectedId === action.id ? null : state.selectedId,
      };
    }

    case 'moveBubble':
      return withBubble(state, action.id, (bubble) => {
        if (bubble.config.locked) return bubble;
        if (bubble.x === action.x && bubble.y === action.y) return bubble;
        return { ...bubble, x: action.x, y: action.y };
      });

    case 'select': {
      if (state.selectedId === action.id) return state;
      const exists = action.id === null || state.board.objects.some((b) => b.id === action.id);
      return exists ? { ...state, selectedId: action.id } : state;
    }

    case 'configBubble':
      return withBubble(state, action.id, (bubble) => ({
        ...bubble,
        config: { ...bubble.config, ...action.config },
      }));

    case 'nodeFields':
      return withBubble(state, action.id, (bubble) => ({
        ...bubble,
        label: action.patch.label ?? bubble.label,
        color: action.patch.color ?? bubble.color,
        width:
          typeof action.patch.width === 'number'
            ? Math.round(action.patch.width)
            : bubble.width,
      }));

    case 'message':
      return withBubble(state, action.id, (bubble) => ({
        ...bubble,
        conversation: {
          messages: [...bubble.conversation.messages, createMessage(action.role, action.text)],
        },
        // The agent has not seen this yet, so the next heartbeat asks at once instead of
        // waiting out the Bubble's interval (`app/src/board/scheduling.ts#isDue`).
        agent: { ...bubble.agent, needsPing: true },
      }));

    case 'addAsset':
      // Appended, not placed: the card's grid is positional, so where an asset
      // sits is a fact about its index rather than a coordinate to store.
      return withBubble(state, action.id, (bubble) => ({
        ...bubble,
        assets: [...bubble.assets, createAsset(action.input)],
      }));

  case 'removeAsset':
    return withBubble(state, action.id, (bubble) => {
      const assets = bubble.assets.filter((asset: Asset) => asset.id !== action.assetId);
      return assets.length === bubble.assets.length ? bubble : { ...bubble, assets };
    });

  case 'scaleAsset':
    return withBubble(state, action.id, (bubble) => {
      const index = bubble.assets.findIndex((asset) => asset.id === action.assetId);
      if (index === -1) return bubble;
      const current = bubble.assets[index];
      const scale = normalizeAssetScale(action.scale);
      if (normalizeAssetScale(current.scale) === scale) return bubble;

      const assets = [...bubble.assets];
      // A scale of 1 is written as *absent*, so an asset that has never been enlarged
      // carries no key saying so and a document written before scales existed is
      // indistinguishable from one at the default.
      const { scale: _dropped, ...rest } = current;
      assets[index] = scale === 1 ? rest : { ...current, scale };
      return { ...bubble, assets };
    });

  case 'detachAsset': {
    // One action, not two: the asset leaves its Bubble *and* arrives on the board, so
    // there is no instant in which a render could show it in both places or neither.
    const bubble = state.board.objects.find((candidate) => candidate.id === action.id);
    if (!bubble) return state;
    const asset = bubble.assets.find((candidate) => candidate.id === action.assetId);
    if (!asset) return state;

    return {
      ...state,
      board: {
        ...state.board,
        objects: state.board.objects.map((candidate) =>
          candidate.id === action.id
            ? { ...candidate, assets: candidate.assets.filter((a) => a.id !== action.assetId) }
            : candidate,
        ),
        looseAssets: [...state.board.looseAssets, { ...asset, x: action.x, y: action.y }],
      },
    };
  }

  case 'moveLooseAsset': {
    const index = state.board.looseAssets.findIndex((asset) => asset.id === action.assetId);
    if (index === -1) return state;
    const current = state.board.looseAssets[index];
    if (current.x === action.x && current.y === action.y) return state;
    const looseAssets = [...state.board.looseAssets];
    looseAssets[index] = { ...current, x: action.x, y: action.y };
    return { ...state, board: { ...state.board, looseAssets } };
  }

  case 'attachAsset': {
    const asset = state.board.looseAssets.find((candidate) => candidate.id === action.assetId);
    const bubble = state.board.objects.find((candidate) => candidate.id === action.id);
    if (!asset || !bubble) return state;

    // The board position is dropped on the way in: inside a Bubble, where an asset sits
    // is a fact about its index on the ring, not a coordinate that could disagree with
    // the ring that draws it.
    const { x: _x, y: _y, ...protocolAsset } = asset;
    return {
      ...state,
      board: {
        ...state.board,
        objects: state.board.objects.map((candidate) =>
          candidate.id === action.id
            ? { ...candidate, assets: [...candidate.assets, protocolAsset] }
            : candidate,
        ),
        looseAssets: state.board.looseAssets.filter((a) => a.id !== action.assetId),
      },
    };
  }

  case 'dropAsset':
    return {
      ...state,
      board: {
        ...state.board,
        looseAssets: [
          ...state.board.looseAssets,
          { ...createAsset(action.input), x: action.x, y: action.y },
        ],
      },
    };

  case 'removeLooseAsset': {
    const looseAssets = state.board.looseAssets.filter((a) => a.id !== action.assetId);
    if (looseAssets.length === state.board.looseAssets.length) return state;
    return { ...state, board: { ...state.board, looseAssets } };
  }

    case 'agentStart':
      // The poke is cleared here, not when the reply lands: the request that is going out
      // now is the one that answers it, so leaving it set would ask again the moment this
      // one finished.
      return withBubble(state, action.id, (bubble) =>
        patchAgent(bubble, { inFlight: true, needsPing: false, lastError: null }),
      );

    case 'agentResult':
      return withBubble(state, action.id, (bubble) =>
        patchAgent(mergeAgentReply(bubble, action.patch), {
          inFlight: false,
          lastStatus: 'ok',
          lastError: null,
          lastPingAt: new Date().toISOString(),
        }),
      );

    case 'agentError':
      return withBubble(state, action.id, (bubble) =>
        patchAgent(bubble, {
          inFlight: false,
          needsPing: false,
          lastStatus: 'error',
          lastError: action.message,
          lastPingAt: new Date().toISOString(),
        }),
      );

    // §6: the holder's answers land on the query they answer, by id, exactly as a reply's own
    // members do — which is what makes the next poll carry them back to the agent.
    case 'queryAnswers':
      return withBubble(state, action.id, (bubble) => mergeQueryAnswers(bubble, action.answers));

    // §6.3: the poll has gone out, so the inline bytes have been delivered. Dropping them now
    // is what keeps an answer from being re-sent — and the number of bytes in every poll from
    // growing by whatever the agent last asked for.
    case 'queryContentSent':
      return withBubble(state, action.id, (bubble) => clearSentQueryContent(bubble));

    default:
      return state;
  }
}

/**
 * Bubbles worth mounting: those whose padded bounds touch the visible world
 * rectangle. This is the whole reason the board can hold thousands of Bubbles,
 * each with its own agent, without drowning the browser.
 */
export function visibleBubbles(board: Board, view: Bounds): Bubble[] {
  return board.objects.filter((bubble) => isVisible(bubbleBounds(bubble), view));
}

/**
 * Loose assets worth mounting: those whose tile touches the visible world rectangle.
 *
 * The tile is one `LOOSE_TILE` square centred on the asset, which is the same size the
 * renderer draws — a cull that guessed a smaller box would drop an asset whose edge was
 * still on screen.
 */
export function visibleLooseAssets(board: Board, view: Bounds): LooseAsset[] {
  const half = LOOSE_TILE / 2;
  return board.looseAssets.filter((asset) =>
    isVisible(
      { minX: asset.x - half, minY: asset.y - half, maxX: asset.x + half, maxY: asset.y + half },
      view,
    ),
  );
}

/** One entry in the bottom bar's tab strip: enough to label a tab and frame its Bubble. */
export interface BubbleTab {
  id: string;
  label: string;
  /** The Bubble's accent, so a tab is recognisable by the same colour as the thing it names. */
  color: string;
}

/**
 * Every Bubble as a tab, in board order.
 *
 * Board order rather than alphabetical or recency: the strip is a second view of the
 * document, so two tabs swap places only when the document itself reorders — which keeps a
 * tab's position a fact about the board rather than about the last thing that happened.
 *
 * No culling here, deliberately. Every other list the board derives is filtered to what the
 * viewport can see, because mounting a Bubble costs a DOM subtree; a tab costs a button,
 * and a tab strip that hid the Bubbles you were *not* looking at would be useless for the
 * one job it has — navigating to them.
 */
export function bubbleTabs(board: Board): BubbleTab[] {
  return board.objects.map((bubble) => ({
    id: bubble.id,
    label: bubble.label,
    color: bubble.color,
  }));
}
