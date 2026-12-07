import { memo } from 'react';

import { AssetView, type AssetHandlers } from './AssetView.tsx';
import { BubbleToolbar } from './BubbleToolbar.tsx';
import { ConversationPanel } from './ConversationPanel.tsx';
import { bubbleBounds } from './geometry.ts';
import type { Bubble, BubbleConfig, LevelOfDetail } from './model.ts';
import type { NodeFieldPatch } from './store.ts';

/**
 * One Bubble on the board: the conversation card at its centre, its assets
 * hanging around it on a ring, and the toolbar when it is selected.
 *
 * Three levels of detail, chosen from the camera zoom:
 *   dots    — a single tinted dot per Bubble, for surveying a huge board
 *   compact — the card and unlabelled asset chips, no transcript
 *   full    — everything, including the composer
 *
 * Handlers arrive as one stable object so this component can be memoised: a
 * camera pan re-renders the layer, not every Bubble on it.
 */
export interface BubbleHandlers {
  select: (bubbleId: string) => void;
  dragStart: (bubbleId: string, event: React.PointerEvent) => void;
  config: (bubbleId: string, config: Partial<BubbleConfig>) => void;
  nodeFields: (bubbleId: string, patch: NodeFieldPatch) => void;
  remove: (bubbleId: string) => void;
  reflow: (bubbleId: string) => void;
  send: (bubbleId: string, text: string) => void;
  asset: AssetHandlers;
}

interface BubbleViewProps {
  bubble: Bubble;
  lod: LevelOfDetail;
  selected: boolean;
  selectedAssetId: string | null;
  handlers: BubbleHandlers;
}

function BubbleViewImpl({
  bubble,
  lod,
  selected,
  selectedAssetId,
  handlers,
}: BubbleViewProps) {
  const bounds = bubbleBounds(bubble);
  const width = bounds.maxX - bounds.minX;
  const { messages } = bubble.conversation;
  const latest = messages[messages.length - 1];

  const placement = `translate(${bubble.x}px, ${bubble.y}px) translate(-50%, -50%)`;
    const tint = { ['--bubble-tint' as string]: bubble.color };

  // At the coarsest level a Bubble is one dot: a board of thousands must render
  // as thousands of tiny nodes, not thousands of cards.
  if (lod === 'dots') {
    return (
      <div
        className={`bubble bubble--dots${selected ? ' is-selected' : ''}`}
        style={{ transform: placement, ...tint }}
        data-bubble-id={bubble.id}
        data-agent-status={bubble.agent.lastStatus}
        onPointerDown={(event) => {
          event.stopPropagation();
          handlers.select(bubble.id);
        }}
      />
    );
  }

  return (
    <div
      className={`bubble bubble--${lod}${selected ? ' is-selected' : ''}${
        bubble.config.collapsed ? ' is-collapsed' : ''
      }`}
      style={{ transform: placement, ...tint }}
      data-bubble-id={bubble.id}
      data-agent-status={bubble.agent.lastStatus}
      onPointerDown={(event) => {
        event.stopPropagation();
        handlers.select(bubble.id);
      }}
    >
      <span
        className="bubble__ring"
        style={{ width, height: width, left: '50%', top: '50%', transform: 'translate(-50%, -50%)' }}
        aria-hidden="true"
      />

      {bubble.assets.map((asset) => (
        <AssetView
          key={asset.id}
          asset={asset}
          bubble={bubble}
          resolvedUrl={asset.uri}
          selected={selected && selectedAssetId === asset.id}
          handlers={handlers.asset}
        />
      ))}

      {/* The panel lives inside the card so its `left: 100%` / `top: 50%` resolve
          against the card itself: the card's right edge and vertical middle, which
          is what "just beside the Bubble, centred" means. Anchored to the Bubble
          instead, those percentages would land on the Bubble's own bounds. */}
      <div className="bubble__card" style={{ width: bubble.width }}>
        <div
          className="bubble__drag-handle"
          onPointerDown={(event) => {
            event.stopPropagation();
            handlers.dragStart(bubble.id, event);
          }}
        />

        <header className="bubble__head">
          <h2 className="bubble__title">{bubble.label}</h2>
          <span className="bubble__meta">
            {bubble.assets.length} asset{bubble.assets.length === 1 ? '' : 's'}
            {bubble.config.agentUri && <em className="bubble__agent-dot" title={bubble.config.agentUri} />}
            {bubble.agent.inFlight && <em className="bubble__pulse" title="agent working" />}
          </span>
        </header>

        {bubble.config.collapsed && latest && (
          <p className="bubble__latest" title={latest.text}>
            {latest.text}
          </p>
        )}

        {!bubble.config.collapsed && lod === 'full' && (
          <ConversationPanel
            messages={messages}
            tint={bubble.color}
            onSend={(text) => handlers.send(bubble.id, text)}
          />
        )}

        {!bubble.config.collapsed && lod === 'compact' && latest && (
          <p className="bubble__latest" title={latest.text}>
            {latest.text}
          </p>
        )}

        {bubble.agent.lastError && (
          <p className="bubble__error" title={bubble.agent.lastError}>
            agent: {bubble.agent.lastError.slice(0, 60)}
          </p>
        )}

        {selected && (
            <BubbleToolbar
              bubble={bubble}
              onNodeFields={(patch) => handlers.nodeFields(bubble.id, patch)}
              onConfig={(config) => handlers.config(bubble.id, config)}
              onRemove={() => handlers.remove(bubble.id)}
            onReflow={() => handlers.reflow(bubble.id)}
          />
        )}
      </div>
    </div>
  );
}

export const BubbleView = memo(BubbleViewImpl);
