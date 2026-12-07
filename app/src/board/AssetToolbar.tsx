import { useEffect, useRef, useState } from 'react';

import { ASSET_SCALES, readableScale } from './model.ts';
import type { Asset, AssetScale, Bubble } from './model.ts';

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
    /** Save the asset's bytes to the user's machine. Resolves false when there are none. */
    onDownload: (asset: Asset) => Promise<boolean>;
}

interface AssetToolbarProps {
  asset: Asset;
  bubble: Bubble;
  onRemove: () => void;
    onDownload: () => Promise<boolean>;
  /** Dismiss the panel without touching the asset. */
  onClose: () => void;
  /**
   * Resize this asset's tile. Absent means the panel offers no control — which is what
   * keeps a read-only view of an asset possible without a second component.
   */
  onScale?: (scale: AssetScale) => void;
  /**
   * Where to put the panel, in the bubble's own coordinates: the point the asset's slot
   * was pulled back to
   * (`app/src/board/geometry.ts#assetPanelAnchor`). Inline, because only the geometry
   * knows it — a CSS rule could not, since the slot moves with the asset count.
   */
  anchor: { x: number; y: number };
}

/** What a field will do once it is built, so a placeholder says what it is for. */
const PLACEHOLDERS: ReadonlyArray<{ label: string; hint: string }> = [
  { label: 'label', hint: 'rename this asset' },
  { label: 'kind', hint: 'override the detected media kind' },
  { label: 'note', hint: 'a note an agent may attach' },
];

export function AssetToolbar({
  asset,
  bubble,
  onRemove,
  onDownload,
  onClose,
  onScale,
  anchor,
}: AssetToolbarProps) {
  // The download is an action, not a value, but it still has to say what happened:
  // a fetch that fails silently looks exactly like a button that does nothing.
  const [status, setStatus] = useState<'idle' | 'working' | 'failed'>('idle');
  const panelRef = useRef<HTMLDivElement | null>(null);

  // A different asset is a different panel; nothing about the last one should linger.
  useEffect(() => setStatus('idle'), [asset.id]);

  /**
   * Close when the focus leaves the panel entirely.
   *
   * `relatedTarget` is the element about to receive focus, so the test is whether it is
   * *inside* the panel: clicking from one button to the next fires `blur` and `focusout`
   * on the way, and closing on those would make the panel vanish the moment it was used.
   * A press on the board sends focus nowhere (`null`), which is exactly the dismissal
   * this is for.
   */
  const onBlurCapture = (event: React.FocusEvent<HTMLDivElement>) => {
    const next = event.relatedTarget as Node | null;
    if (next && panelRef.current?.contains(next)) return;
    onClose();
  };

  return (
    <div
      className="asset-panel"
      ref={panelRef}
      style={{
        ['--asset-tint' as string]: bubble.color,
        // `left`/`top` are the bubble's centre (50%) plus the anchor, and the translate
        // back-centres the panel on that point. The panel's own size is not known here and
        // does not need to be: centring it is what makes the anchor independent of which
        // fields the panel happens to be showing.
        left: `calc(50% + ${anchor.x}px)`,
        top: `calc(50% + ${anchor.y}px)`,
        transform: 'translate(-50%, -50%)',
      }}
      onBlurCapture={onBlurCapture}
      // The panel answers its own pointer: without this a press on it reaches the board
      // behind, which deselects the asset and unmounts the panel mid-click.
      onPointerDown={(event) => event.stopPropagation()}
    >
      <div className="asset-panel__head">
        <span className="asset-panel__title" title={asset.uri}>
          {asset.label}
        </span>
        <span className="asset-panel__kind">{asset.kind}</span>
        <button
          type="button"
          className="asset-panel__close"
          title="Close"
          aria-label="Close asset settings"
          onClick={onClose}
        >
          ×
        </button>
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

      {/* A real control, unlike the stubs below: stepping the size is what the geometry's
          `scale` is for, and it is the one edit this panel can actually make to the
          document. Three buttons rather than a number input, because the three steps are
          all a view may show — a free size is not something the ring can lay out. */}
      {onScale && (
        <div className="asset-panel__scale">
          <span className="asset-panel__scale-label">size</span>
          <div className="asset-panel__scale-steps" role="group" aria-label="Asset size">
            {ASSET_SCALES.map((step) => {
              // The step that is *on* is the one being drawn, not the one stored: a document
              // stating no scale is shown at the readable size, so claiming 1× while the board
              // draws 2× would make the panel argue with the board (`model.ts#readableScale`).
              const active = readableScale(asset) === step;
              return (
                <button
                  key={step}
                  type="button"
                  className={active ? 'is-on' : undefined}
                  aria-pressed={active}
                  title={`Draw this asset ${step}× — the bubble makes room for it`}
                  onClick={() => onScale(step)}
                >
                  {step}×
                </button>
              );
            })}
          </div>
        </div>
      )}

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
              // A fetch is not instantaneous, and its failure is not a throw: the panel has to
              // wait for the answer, which is why this is `async` and not a `try`/`catch` around
              // a synchronous call — that shape would report success for every download.
              setStatus('working');
              void onDownload()
                .then((saved) => setStatus(saved ? 'idle' : 'failed'))
                .catch(() => setStatus('failed'));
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
