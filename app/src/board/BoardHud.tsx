import { useEffect, useRef } from 'react';

import type { BubbleTab } from './store.ts';
import type { BoardController } from './useBoard.ts';

/**
 * The bottom bar: the board's own controls, plus the tab strip.
 *
 * It lives in its own file rather than inside `app/src/Board.tsx#Board` because it is
 * chrome — it reads the controller and dispatches nothing that the board itself does not
 * already dispatch — and because Board.tsx is the gesture surface, which is a different
 * concern from what the strip lists.
 */
export interface BoardHudProps {
  controller: BoardController;
  zoom: number;
  lod: string;
  bubbles: number;
  visible: number;
  inFlight: number;
  /** Every Bubble, in board order, as a tab. */
  tabs: BubbleTab[];
  /** The Bubble the strip marks as current — the selected one, or `null`. */
  activeId: string | null;
  onZoom: (factor: number) => void;
  onFit: () => void;
  onNew: () => void;
  /** Frame one Bubble: select it and fill the viewport with it. */
  onFocusBubble: (id: string) => void;
}

export function BoardHud({
  controller,
  zoom,
  lod,
  bubbles,
  visible,
  inFlight,
  tabs,
  activeId,
  onZoom,
  onFit,
  onNew,
  onFocusBubble,
}: BoardHudProps) {
  const { status, error, saving, reload, insecureAgentAuth } = controller;
  const stripRef = useRef<HTMLDivElement | null>(null);

  // Keep the current tab in view. A board with more Bubbles than tabs fit would otherwise
  // hide the active one as soon as the selection moved past the right edge of the strip —
  // and the strip is meant to say where you are, which it cannot do while showing a
  // different part of the list.
  useEffect(() => {
    if (!activeId) return;
    const strip = stripRef.current;
    const tab = strip?.querySelector<HTMLElement>(`[data-tab-id="${activeId}"]`);
    if (!strip || !tab) return;

    // `scrollIntoView` with `inline: 'nearest'` rather than a scroll amount: it moves the
    // least it can, so a tab already visible does not jump the strip around, and it needs
    // no arithmetic over offsets the browser already knows.
    tab.scrollIntoView({ inline: 'nearest', block: 'nearest' });
  }, [activeId]);

  return (
    <div className="hud">
      <button type="button" className="hud__new" onClick={onNew}>
        + bubble
      </button>

      {/* A standing warning while the dev credential hatch is open. Rendered rather than
          toasted, because it is a state the whole session is in, not an event: a credential
          is crossing a plaintext network for as long as this server runs. */}
      {insecureAgentAuth && (
        <span
          className="hud__insecure"
          title="Agent tokens are being sent over plaintext http to non-loopback hosts. PROTOCOL.md §12 forbids this — development only."
        >
          ⚠ insecure agent auth · §12 off
        </span>
      )}

      <div className="hud__stats">
        <strong>{bubbles}</strong> bubbles · <strong>{visible}</strong> drawn ·{' '}
          {zoom >= 1 ? `${Math.round(zoom * 100)}%` : `${(zoom * 100).toFixed(1)}%`} · {lod}
          {/* Mounted always, and merely hidden when nothing is working.
              Mounting it on demand was the flicker: the chip appearing widened the stats,
              and the tab strip beside it is the element that yields — so every poll re-flowed
              the whole row of tabs. Its width is reserved in CSS for the same reason. */}
          <span
            className="hud__working"
            data-active={inFlight > 0 ? 'true' : 'false'}
            aria-hidden={inFlight === 0}
          >
            {' · '}
            {inFlight} agent{inFlight === 1 ? '' : 's'} working
          </span>
        </div>

      <div className="hud__controls">
        <button type="button" onClick={() => onZoom(1 / 1.4)} title="Zoom out">
          −
        </button>
        <button type="button" onClick={() => onZoom(1.4)} title="Zoom in">
          +
        </button>
        <button type="button" onClick={onFit} title="Zoom to fit every bubble (0)">
          fit
        </button>
      </div>

      {/* One tab per Bubble, to the right of `fit`. This is the navigation list: the board
          is a plane with no order, and the document has one, so the strip is the document's
          order made clickable — a way to reach a Bubble that has been panned off screen. */}
      {tabs.length > 0 && (
        <div className="hud__tabs" ref={stripRef} role="tablist" aria-label="Bubbles">
          {tabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              className={`hud__tab${tab.id === activeId ? ' is-current' : ''}`}
              data-tab-id={tab.id}
              aria-selected={tab.id === activeId}
              style={{ ['--tab-tint' as string]: tab.color }}
              // `title` carries the whole label: a tab is a fixed-width chip so the strip
              // stays scannable, and a long name is cut with an ellipsis rather than
              // stretching its tab out of line with the others.
              title={tab.label}
              onClick={() => onFocusBubble(tab.id)}
            >
              <span className="hud__tab-dot" aria-hidden="true" />
              <span className="hud__tab-name">{tab.label}</span>
            </button>
          ))}
        </div>
      )}

      <div className="hud__status" data-status={status}>
        {status === 'loading' && 'loading board…'}
        {status === 'ready' && (saving ? 'saving…' : 'saved')}
        {status === 'error' && (
          <button type="button" onClick={reload} title={error ?? undefined}>
            board unavailable — retry
          </button>
        )}
      </div>
    </div>
  );
}
