import { useEffect, useState } from 'react';

import { assetPosition, assetTether } from './geometry.ts';
import type { Asset, Bubble } from './model.ts';

/**
 * One asset hanging off a Bubble.
 *
 * The anchor is polar, so the position is derived from the Bubble's centre
 * rather than stored: moving the Bubble carries its assets along with it, which
 * is what "hanging" means. The tether line is drawn along the same ray so it is
 * legible which Bubble an asset belongs to when several overlap.
 */
export interface AssetHandlers {
  select: (bubbleId: string, assetId: string) => void;
  remove: (bubbleId: string, assetId: string) => void;
  dragStart: (bubbleId: string, assetId: string, event: React.PointerEvent) => void;
}

interface AssetViewProps {
  asset: Asset;
  bubble: Bubble;
  /** A blob-backed asset resolves to a fresh object URL; others use their own. */
  resolvedUrl?: string;
  selected: boolean;
  handlers: AssetHandlers;
}

const SIZE_BY_KIND: Record<Asset['kind'], number> = {
  image: 96,
  video: 112,
  audio: 72,
  iframe: 128,
  text: 96,
  file: 64,
  unknown: 64,
};

export function AssetView({ asset, bubble, resolvedUrl, selected, handlers }: AssetViewProps) {
  const [broken, setBroken] = useState(false);
  const point = assetPosition(asset, bubble);
  const tether = assetTether(asset);
  const size = asset.width || SIZE_BY_KIND[asset.kind];
  const url = resolvedUrl ?? asset.uri;

  // A URL that changes (blob resolved, or the agent replaced it) deserves a
  // fresh chance to load rather than staying stuck in the broken state.
  useEffect(() => setBroken(false), [url]);

  return (
    <div
      className={`asset asset--${asset.kind}${selected ? ' is-selected' : ''}`}
      style={{
        transform: `translate(${point.x}px, ${point.y}px) translate(-50%, -50%)`,
        ['--asset-tint' as string]: bubble.color,
      }}
      data-asset-id={asset.id}
      data-source={asset.source}
      title={asset.note ?? asset.uri}
      onPointerDown={(event) => {
        event.stopPropagation();
        handlers.select(bubble.id, asset.id);
        handlers.dragStart(bubble.id, asset.id, event);
      }}
    >
      {/* First child, so the asset's own body paints over it — and, one level up,
          the card paints over both. Only the span between the two stays visible,
          which is what makes the line read as a tether rather than a scratch
          across the card. Length and direction come from the anchor, so drawing
          it needs no measurement of the card at all. */}
      <div
        className="asset__tether"
        aria-hidden="true"
        style={{ width: `${tether.length}px`, transform: `rotate(${tether.angle}deg)` }}
      />

      <div className="asset__body">
        {asset.kind === 'image' && !broken ? (
          <img
            src={url}
            alt={asset.label}
            width={size}
            height={size}
            draggable={false}
            onError={() => setBroken(true)}
          />
        ) : asset.kind === 'video' && !broken ? (
          <video
            src={url}
            width={size}
            muted
            loop
            autoPlay
            playsInline
            onError={() => setBroken(true)}
          />
        ) : asset.kind === 'audio' && !broken ? (
          <audio src={url} controls onError={() => setBroken(true)} />
        ) : (
          <span className="asset__glyph" aria-hidden="true">
            {asset.kind === 'file' || asset.kind === 'unknown' ? '•' : asset.kind.slice(0, 3)}
          </span>
        )}
      </div>

      <div className="asset__label">
        <span className="asset__name">{asset.label}</span>
        {asset.source === 'agent' && <span className="asset__badge">agent</span>}
        {broken && <span className="asset__badge asset__badge--bad">unreachable</span>}
      </div>

      {selected && (
        <button
          type="button"
          className="asset__remove"
          title={`Remove ${asset.label}`}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation();
            handlers.remove(bubble.id, asset.id);
          }}
        >
          ×
        </button>
      )}
    </div>
  );
}
