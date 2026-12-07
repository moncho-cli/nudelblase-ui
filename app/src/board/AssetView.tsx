import { useEffect, useState } from 'react';

import type { Asset, Bubble } from './model.ts';

/**
 * One asset, drawn as a tile inside its Bubble's card.
 *
 * The tile is a plain box in the card's grid: it neither positions itself nor
 * draws a line back to the conversation, because it *is* inside the conversation
 * now. What is left here is the part that is about the asset itself — the media
 * it renders, its label, and the two things a pointer can do to it.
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
  const size = asset.width || SIZE_BY_KIND[asset.kind];
  const url = resolvedUrl ?? asset.uri;

  // A URL that changes (blob resolved, or the agent replaced it) deserves a
  // fresh chance to load rather than staying stuck in the broken state.
  useEffect(() => setBroken(false), [url]);

  return (
    <div
      className={`asset asset--${asset.kind}${selected ? ' is-selected' : ''}`}
      style={{ ['--asset-tint' as string]: bubble.color }}
      data-asset-id={asset.id}
      data-source={asset.source}
      title={asset.note ?? asset.uri}
      onPointerDown={(event) => {
        // The tile answers the pointer alone: without this the press would reach
        // the card and start a Bubble drag, so the asset could never be pulled
        // out of the Bubble it sits in.
        event.stopPropagation();
        handlers.select(bubble.id, asset.id);
        handlers.dragStart(bubble.id, asset.id, event);
      }}
    >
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
            height={size}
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
