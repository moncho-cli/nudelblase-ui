import { useEffect, useState } from 'react';

import type { Asset, Bubble } from './model.ts';

/**
 * The configuration panel for the selected **asset**, the counterpart of
 * `app/src/board/BubbleToolbar.tsx` for the Bubble itself.
 *
 * It is deliberately small and honest about what is not built yet: the fields that
 * would edit the asset's own document — its label, its kind, where its bytes live —
 * are placeholders, marked as such, rather than inputs that look live and do nothing.
 * What *is* real is the one action an asset can actually do to itself today, which is
 * offer its bytes for download.
 *
 * The panel is rendered by `BubbleView` for the selected asset only, so a board full
 * of assets is not a wall of controls.
 */
export interface AssetToolbarHandlers {
  /** Remove this asset from its Bubble. */
  remove: (bubbleId: string, assetId: string) => void;
  /** Save the asset's bytes to the user's machine. */
  onDownload: (asset: Asset) => void;
}

interface AssetToolbarProps {
  asset: Asset;
  bubble: Bubble;
  onRemove: () => void;
  onDownload: () => void;
}

/** What a field will do once it is built, so a placeholder says what it is for. */
const PLACEHOLDERS: ReadonlyArray<{ label: string; hint: string }> = [
  { label: 'label', hint: 'rename this asset' },
  { label: 'kind', hint: 'override the detected media kind' },
  { label: 'note', hint: 'a note an agent may attach' },
];

export function AssetToolbar({ asset, bubble, onRemove, onDownload }: AssetToolbarProps) {
  // The download is an action, not a value, but it still has to say what happened:
  // a fetch that fails silently looks exactly like a button that does nothing.
  const [status, setStatus] = useState<'idle' | 'working' | 'failed'>('idle');

  // A different asset is a different panel; nothing about the last one should linger.
  useEffect(() => setStatus('idle'), [asset.id]);

  return (
    <div className="asset-panel" style={{ ['--asset-tint' as string]: bubble.color }}>
      <div className="asset-panel__head">
        <span className="asset-panel__title" title={asset.uri}>
          {asset.label}
        </span>
        <span className="asset-panel__kind">{asset.kind}</span>
      </div>

      <dl className="asset-panel__facts">
        <dt>source</dt>
        <dd>{asset.source}</dd>
        <dt>uri</dt>
        <dd title={asset.uri}>{asset.uri}</dd>
        {asset.bytes ? (
          <>
            <dt>size</dt>
            <dd>{formatBytes(asset.bytes)}</dd>
          </>
        ) : null}
      </dl>

      {/* Placeholders, labelled as such. They are disabled inputs rather than omitted,
          so the panel shows what is planned without pretending it already works. */}
      <div className="asset-panel__stubs">
        {PLACEHOLDERS.map(({ label, hint }) => (
          <label key={label} className="asset-panel__stub" title={`Not built yet — would ${hint}`}>
            <span>{label}</span>
            <input type="text" value="" placeholder="soon" disabled readOnly />
          </label>
        ))}
      </div>

      <div className="asset-panel__actions">
        <button
          type="button"
          onClick={() => {
            setStatus('working');
            try {
              onDownload();
              setStatus('idle');
            } catch {
              setStatus('failed');
            }
          }}
        >
          download
        </button>

        <button type="button" className="asset-panel__danger" onClick={onRemove}>
          remove
        </button>
      </div>

      {status === 'failed' && <p className="asset-panel__hint">could not download this asset</p>}
    </div>
  );
}

/** A byte count a person can read, for the panel's facts list. */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'kB', 'MB', 'GB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${unit === 0 ? value : value.toFixed(1)} ${units[unit]}`;
}
