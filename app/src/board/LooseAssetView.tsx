import { useState } from 'react';

import { useAssetBytes } from './assetFetch.ts';
import { LOOSE_TILE } from './geometry.ts';
import { drawableKind, type Board, type LooseAsset } from './model.ts';

/**
 * An asset that belongs to no Bubble, sitting on the board itself.
 *
 * It is the dragged-out counterpart of `app/src/board/AssetView.tsx`: same media, same
 * kinds, but with a position of its own instead of an index on a Bubble's ring. A user
 * can drag it around, drop it into a Bubble, or leave it where it is — which is the
 * point of it existing at all, since not everything a person drops belongs to a
 * conversation.
 */
export interface LooseAssetHandlers {
  select: (assetId: string) => void;
  dragStart: (assetId: string, event: React.PointerEvent) => void;
  remove: (assetId: string) => void;
}

interface LooseAssetViewProps {
  asset: LooseAsset;
  board: Board;
  selected: boolean;
  handlers: LooseAssetHandlers;
}

const SIZE_BY_KIND: Record<LooseAsset['kind'], number> = {
  image: 64,
  video: 76,
  audio: 54,
  iframe: 84,
  text: 64,
  file: 48,
  // A capability is declared rather than drawn (§5.4); its tile is the plain one.
  capability: 48,
  unknown: 48,
};

export function LooseAssetView({ asset, board, selected, handlers }: LooseAssetViewProps) {
  const [broken, setBroken] = useState(false);
  const drawAs = drawableKind(asset);
  const size = asset.width || (SIZE_BY_KIND[drawAs] ?? SIZE_BY_KIND.unknown);
  // A loose asset belongs to no Bubble, so it has no `agentUri` to resolve an agent-relative
  // path against — an empty stand-in says exactly that. `useAssetBytes` is still the one way
  // to reach an asset's URL, so the media never receives a raw `uri`: a relative path resolved
  // by the *element* would be asked of the board's own origin, and a digest would be drawn
  // unverified. See `app/src/board/assetFetch.ts`.
  const bytes = useAssetBytes(asset, {});
  const url = bytes.url;

  // §5.2: an unreachable byte route is reported as unreachable, never drawn as present. The
  // fetch's own failure is one way to be unreachable; the media failing to load is the other.
  const unreachable = broken || bytes.broken;

  return (
    <div
        className={`loose loose--${drawAs}${selected ? ' is-selected' : ''}`}
      style={{
        // Positioned by its centre, like a Bubble, so the stored x/y is the point the
        // user dropped rather than a corner they never chose.
        transform: `translate(${asset.x}px, ${asset.y}px) translate(-50%, -50%)`,
        width: LOOSE_TILE,
        height: LOOSE_TILE,
        ['--board-tint' as string]: board.config.background,
      }}
      data-loose-id={asset.id}
      data-source={asset.source}
      title={asset.note ?? asset.uri}
      onPointerDown={(event) => {
        // The tile answers the pointer alone: without this the press would reach the
        // surface behind it and start a pan, so the asset could never be dragged.
        event.stopPropagation();
        handlers.select(asset.id);
        handlers.dragStart(asset.id, event);
      }}
    >
      <div className="loose__body">
            {drawAs === 'image' && !unreachable ? (
          <img
            src={url}
            alt={asset.label}
            width={size}
            height={size}
            draggable={false}
            onError={() => setBroken(true)}
          />
        ) : (
          <span className="loose__glyph" aria-hidden="true">
              {drawAs === 'file' || drawAs === 'unknown' ? '•' : drawAs.slice(0, 3)}
          </span>
        )}
      </div>

      <div className="loose__label">
        <span className="loose__name">{asset.label}</span>
          {unreachable && <span className="loose__badge">unreachable</span>}
      </div>

      {selected && (
        <button
          type="button"
          className="loose__remove"
          title={`Remove ${asset.label}`}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation();
            handlers.remove(asset.id);
          }}
        >
          ×
        </button>
      )}
    </div>
  );
}
