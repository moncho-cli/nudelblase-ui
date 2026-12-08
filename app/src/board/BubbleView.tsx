import { memo } from 'react';

import { AssetView, type AssetHandlers } from './AssetView.tsx';
import { BubbleToolbar } from './BubbleToolbar.tsx';
import { ConversationPanel } from './ConversationPanel.tsx';
import {
  assetPanelAnchor,
  assetSlot,
  bubbleRadius,
  cardHeightFor,
  cardWidthFor,
  freeArc,
  tileScale,
  tileSizeFor,
  widestTile,
} from './geometry.ts';
import type { Asset, Bubble, BubbleConfig, LevelOfDetail } from './model.ts';
import type { NodeFieldPatch } from './store.ts';

/**
 * One Bubble on the board: a **dotted circle**. The conversation card takes its
 * top-left and the assets sit on a **ring** around the centre, in the arc the card
 * leaves free — so the transcript is never buried under the things it produced, and
 * every icon is genuinely inside the rim rather than in a grid cell whose corner
 * pokes out of it.
 *
 * The circle is sized from the largest of three demands — the ring's spacing, the
 * card's width, and the floor a readable transcript needs
 * (`app/src/board/geometry.ts#bubbleRadius`) — so a Bubble with more assets is a
 * bigger Bubble rather than a crowded one.
 *
 * The rim is a dashed outline, never a panel. What the user reads is the conversation
 * card; the circle only says how far this Bubble's own room reaches, and filling it
 * would put the transcript in competition with its own background.
 *
 * Three levels of detail, chosen from the camera zoom:
 *   dots    — a single tinted dot per Bubble, for surveying a huge board
 *   compact — the circle and its icons, no transcript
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
  send: (bubbleId: string, text: string) => void;
  /** Told when a Bubble's agent token is saved or cleared, so the board can refresh. */
  tokenChange: (bubbleId: string, set: boolean) => void;
  asset: AssetHandlers;
}

interface BubbleViewProps {
  bubble: Bubble;
  lod: LevelOfDetail;
  selected: boolean;
  selectedAssetId: string | null;
    /**
     * The board's config panel for the selected asset, given the asset and the point to
     * anchor it at. The point is resolved here because it needs this Bubble's geometry —
     * the asset's slot and the radius — so the panel can sit beside its own icon. `undefined`
     * when the board has no panel to offer, which is what keeps this component testable alone.
     */
    assetPanel?: (asset: Asset, anchor: { x: number; y: number }) => React.ReactNode;
      /** Whether this Bubble has an agent token on the server (`api/agent-tokens.js`). */
      tokenSet?: boolean;
      /**
       * Whether the board-wide `BLACKBOARD_AGENT_TOKEN` is set, so a Bubble with no token of
       * its own still has a credential to spend. A boolean, never the value: the card says
       * "env" rather than showing a secret it was never given.
       */
      tokenFromEnv?: boolean;
      /** The §9 credential to spend on this Bubble's agent asset bytes, when one is set. */
      agentToken?: string;
    handlers: BubbleHandlers;
  }

function BubbleViewImpl({
  bubble,
  lod,
  selected,
  selectedAssetId,
    assetPanel,
    tokenSet = false,
    tokenFromEnv = false,
    agentToken,
    handlers,
  }: BubbleViewProps) {
  // The geometry owns the size and every icon's place; this component only draws what
  // it is handed, so the ring it renders and the ring the maths reasoned about are the
  // same ring.
  const count = bubble.assets.length;
  // The circle is solved for the *widest* tile the Bubble holds, so a 4x widget widens
  // the ring around it rather than overlapping its neighbours.
  const maxTile = widestTile(bubble.assets.map(tileScale));
  const radius = bubbleRadius(count, bubble.width, maxTile);
  const diameter = Math.round(radius * 2);
  const cardWidth = cardWidthFor(bubble.width, radius);
  const cardHeight = cardHeightFor(radius);
  // The arc is *measured* from the card's footprint rather than assumed, so a wide card
  // narrows the ring's room instead of having its assets laid out underneath it.
  const arc = freeArc(radius, cardWidth, cardHeight, maxTile);

  const { messages } = bubble.conversation;
  const latest = messages[messages.length - 1];

  const placement = `translate(${bubble.x}px, ${bubble.y}px) translate(-50%, -50%)`;
  const tint = { ['--bubble-tint' as string]: bubble.color };

  // The panel belongs to one asset, so it is anchored to *that asset's* slot rather than
  // to the circle. Resolving the slot here — from the same `assetSlot` the tile is drawn
  // with — is what keeps the panel beside its own icon instead of at a fixed spot on the
  // rim, which is where it used to land: nowhere near the thing it described.
  const selectedIndex = bubble.assets.findIndex((asset) => asset.id === selectedAssetId);
  const selectedAsset = selectedIndex === -1 ? undefined : bubble.assets[selectedIndex];
  // The panel is placed one gap from the tile's own **edge**, to its left, mirroring the
  // conversation's config panel on the card's right. The tile's size goes in because the gap
  // is measured from the edge: at 4x the tile is wider than the panel itself, so an anchor
  // measured from the centre would land inside the document it is describing.
  const panelAnchor =
    selectedIndex === -1 || !selectedAsset
      ? null
      : assetPanelAnchor(
          assetSlot(selectedIndex, count, arc, radius),
          tileSizeFor(tileScale(selectedAsset)),
        );

  // At the coarsest level a Bubble is one dot: a board of thousands must render
  // as thousands of tiny nodes, not thousands of circles.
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
      style={{ transform: placement, width: diameter, height: diameter, ...tint }}
      data-bubble-id={bubble.id}
      data-agent-status={bubble.agent.lastStatus}
      onPointerDown={(event) => {
        event.stopPropagation();
        handlers.select(bubble.id);
      }}
    >
      {/* The rim: a dashed circle, nothing more. It is what makes a Bubble read as
          a Bubble on an otherwise empty board, and it is drawn under everything so
          the card and the icons sit on the board, not on a filled disc. */}
      <span className="bubble__ring" aria-hidden="true" />

      {/* The card and the ring. The card is pinned to the circle's top-left, inside its
          own inset; the icons are placed from their angles, so their positions are a
          fact about the list rather than about a CSS flow this component would have to
          keep in step with the maths. */}
      <div className="bubble__inner">
        {/* The title bar is the Bubble's grab surface: a pointer that starts here
            moves the Bubble. It still selects, so clicking the title keeps working,
            and a locked Bubble is refused by the reducer. An icon wears a handler of
            its own and never reaches this one, so an asset can be dragged out. */}
        <div
          className="bubble__card"
            style={{
              width: cardWidth,
              height: cardHeight,
              // The bubble's own centre, which is where the card's bottom-right corner
              // sits. `right`/`bottom` pin it there, so the card grows up and to the left
              // — the direction with room — rather than down over the ring.
              right: '50%',
              bottom: '50%',
            }}
        >
          <header
            className="bubble__head"
            onPointerDown={(event) => {
              event.stopPropagation();
              handlers.select(bubble.id);
              handlers.dragStart(bubble.id, event);
            }}
          >
            <h2 className="bubble__title">{bubble.label}</h2>
            <span className="bubble__meta">
              {count} asset{count === 1 ? '' : 's'}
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
              activity={{
                inFlight: bubble.agent.inFlight,
                phase: bubble.state?.phase,
                lastStatus: bubble.agent.lastStatus,
                detail: bubble.state?.detail,
                lastError: bubble.agent.lastError,
              }}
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
                tokenSet={tokenSet}
                tokenFromEnv={tokenFromEnv}
                onTokenChange={(set) => handlers.tokenChange(bubble.id, set)}
              />
          )}
        </div>

        {bubble.assets.map((asset, index) => {
          const slot = assetSlot(index, count, arc, radius);
          // The slot is the tile's own size, not the unit: a 2x tile is twice as wide and
          // its centre still lands on the angle the maths chose, so the ring stays a ring.
          const side = tileSizeFor(tileScale(asset));
          return (
            <div
              key={asset.id}
              className="bubble__slot"
              // Placed from the angle: `left`/`top` put the slot's top-left, so the
              // offsets are measured from the circle's centre (50%) and the negative
              // half-side back-solves to centring the slot on the point the maths chose.
              style={{
                left: `calc(50% + ${slot.x}px - ${side / 2}px)`,
                top: `calc(50% + ${slot.y}px - ${side / 2}px)`,
                width: side,
                height: side,
                // The tile inside sizes itself from this rather than from a constant, so
                // one rule covers every scale and the geometry stays the only thing that
                // knows how big a tile is.
                ['--tile' as string]: `${side}px`,
              }}
              data-angle={Math.round(slot.angle)}
              data-scale={tileScale(asset)}
            >
                <AssetView
                  asset={asset}
                  bubble={bubble}
                  agentToken={agentToken}
                  selected={selected && selectedAssetId === asset.id}
                  handlers={handlers.asset}
                />
            </div>
          );
        })}

        {/* The asset's own panel, shown for the selected asset only, exactly as the
            Bubble's is shown for the selected Bubble. It sits outside the card so the
            card's own clipping cannot hide it. */}
        {selectedAsset && panelAnchor && assetPanel?.(selectedAsset, panelAnchor)}
      </div>
    </div>
  );
}

export const BubbleView = memo(BubbleViewImpl);
