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
import { bubbleBounds, isVisible, reflowAssets } from './geometry.ts';
import type { Bounds } from './geometry.ts';
import {
  clamp,
  type Asset,
  type Board,
  type BoardConfig,
  type Bubble,
  type BubbleAgentState,
  type BubbleConfig,
  type Camera,
  type LevelOfDetail,
  type MessageRole,
} from './model.ts';
import { mergeAgentReply, type AgentBubblePatch } from './merge.ts';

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
  | { type: 'moveAsset'; id: string; assetId: string; angle: number; distance: number }
  | { type: 'reflow'; id: string }
  | { type: 'agentStart'; id: string }
  | { type: 'agentResult'; id: string; patch: AgentBubblePatch }
  | { type: 'agentError'; id: string; message: string };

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

/** Re-place a Bubble's assets on its ring after the asset list changed. */
function reflowed(bubble: Bubble): Bubble {
  return { ...bubble, assets: reflowAssets(bubble) };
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
      }));

    case 'addAsset':
      return withBubble(state, action.id, (bubble) =>
        reflowed({ ...bubble, assets: [...bubble.assets, createAsset(action.input)] }),
      );

    case 'removeAsset':
      return withBubble(state, action.id, (bubble) => {
        const assets = bubble.assets.filter((asset: Asset) => asset.id !== action.assetId);
        return assets.length === bubble.assets.length ? bubble : reflowed({ ...bubble, assets });
      });

    case 'moveAsset':
      return withBubble(state, action.id, (bubble) => ({
        ...bubble,
        assets: bubble.assets.map((asset) =>
          asset.id === action.assetId
            ? { ...asset, angle: action.angle, distance: action.distance }
            : asset,
        ),
      }));

    case 'reflow':
      return withBubble(state, action.id, reflowed);

    case 'agentStart':
      return withBubble(state, action.id, (bubble) =>
        patchAgent(bubble, { inFlight: true, lastError: null }),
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
          lastStatus: 'error',
          lastError: action.message,
          lastPingAt: new Date().toISOString(),
        }),
      );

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
