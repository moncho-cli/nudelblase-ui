import { useEffect, useState } from 'react';

import type { Bubble, BubbleConfig } from './model.ts';
import type { NodeFieldPatch } from './store.ts';
import { saveAgentToken } from './agentTokenStore.ts';

/**
 * Controls for the selected Bubble: what it is called, what it looks like, and
 * where its agent lives. Kept as one small panel above the card rather than a
 * modal, so editing a Bubble never hides the board.
 */
interface BubbleToolbarProps {
  bubble: Bubble;
  onConfig: (config: Partial<BubbleConfig>) => void;
  onNodeFields: (patch: NodeFieldPatch) => void;
  onRemove: () => void;
  /**
   * Whether this Bubble has a token stored on the server.
   *
   * A boolean and not the token: the value is written by the server and never read back
   * (`api/agent-tokens.js`), so the card can only ever say *whether* one is set. That is the
   * point rather than a limitation — a secret the view could read is a secret the document,
   * the browser's storage and every poll body could carry.
   */
  tokenSet?: boolean;
  /**
   * Whether the board-wide token is set, so this Bubble is covered without one of its own.
   *
   * A boolean and never the value, exactly like `tokenSet` — the environment's token is spent
   * server-side and the card is only told that it exists.
   */
  tokenFromEnv?: boolean;
  /** Told after a token is saved or cleared, so the board can refresh what it knows. */
  onTokenChange?: (set: boolean) => void;
}

const TINTS = ['#6f8cff', '#4fd1c5', '#f6ad55', '#f687b3', '#9f7aea', '#68d391'];

export function BubbleToolbar({
  bubble,
  onConfig,
  onNodeFields,
  onRemove,
  tokenSet = false,
  tokenFromEnv = false,
  onTokenChange = () => {},
}: BubbleToolbarProps) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(bubble.label);
  const [agentDraft, setAgentDraft] = useState(bubble.config.agentUri);
  const [showAgent, setShowAgent] = useState(false);
  // The token draft starts empty and is never seeded from the stored value: the server does
  // not return it, so there is nothing to seed, and a field that laced a secret into the DOM
  // would be the failure this whole arrangement exists to avoid.
  const [tokenDraft, setTokenDraft] = useState('');
  const [tokenSaved, setTokenSaved] = useState(false);

  // Re-seed the drafts when the selection moves to a different Bubble.
  useEffect(() => {
    setDraft(bubble.label);
    setAgentDraft(bubble.config.agentUri);
    setEditing(false);
    setShowAgent(false);
    setTokenDraft('');
    setTokenSaved(false);
  }, [bubble.id, bubble.label, bubble.config.agentUri]);

  /**
   * Save or clear this Bubble's token, then say which it now is.
   *
   * A blank draft clears the stored credential rather than storing an empty one, so "no
   * token" and "a token that is the empty string" are not two states the card would have to
   * tell apart (`api/agent-tokens.js#setToken`). The draft is emptied either way: after a
   * save the value lives on the server, and leaving it in the input would put it back in the
   * page for no reason.
   */
  const commitToken = async (explicit?: string) => {
    const value = (explicit ?? tokenDraft).trim();
    try {
      const result = await saveAgentToken(bubble.id, value);
      setTokenDraft('');
      setTokenSaved(true);
      onTokenChange(Boolean(result.has));
    } catch {
      // A failed save is left to the next attempt rather than faked as success: showing
      // "set" for a token the server never stored would send polls unauthenticated while
      // telling the user the opposite.
      setTokenSaved(false);
    }
  };

  return (
      <div className="toolbar" style={{ ['--bubble-tint' as string]: bubble.color }}>
      {editing ? (
        <input
          className="toolbar__title-input"
          autoFocus
          value={draft}
          onKeyDown={(event) => {
            event.stopPropagation();
              if (event.key === 'Enter') {
                onNodeFields({ label: draft.trim() || 'Bubble' });
                setEditing(false);
              }
            if (event.key === 'Escape') {
              setDraft(bubble.label);
              setEditing(false);
            }
          }}
          onChange={(event) => setDraft(event.target.value)}
            onBlur={() => {
              onNodeFields({ label: draft.trim() || 'Bubble' });
              setEditing(false);
            }}
        />
      ) : (
        <button type="button" className="toolbar__title" onClick={() => setEditing(true)}>
            {bubble.label}
          </button>
      )}

      <div className="toolbar__tints">
        {TINTS.map((tint) => (
          <button
            key={tint}
            type="button"
            className="toolbar__tint"
            style={{ background: tint }}
            title={`Tint ${tint}`}
              onClick={() => onNodeFields({ color: tint })}
          />
        ))}
      </div>

      <button
        type="button"
        className={showAgent ? 'is-on' : ''}
        title="Agent endpoint"
        onClick={() => setShowAgent((value) => !value)}
      >
        agent
      </button>

      <button
        type="button"
        title={bubble.config.locked ? 'Unlock' : 'Lock position'}
        onClick={() => onConfig({ locked: !bubble.config.locked })}
      >
        {bubble.config.locked ? '🔒' : '🔓'}
      </button>

      <button
        type="button"
        title={bubble.config.collapsed ? 'Expand' : 'Collapse'}
        onClick={() => onConfig({ collapsed: !bubble.config.collapsed })}
      >
        {bubble.config.collapsed ? '▢' : '▭'}
      </button>

      <button type="button" className="toolbar__danger" title="Delete this bubble" onClick={onRemove}>
        ×
      </button>

      {showAgent && (
        <div className="toolbar__agent">
          <label className="toolbar__field">
            <span>agent url</span>
            <input
              value={agentDraft}
              placeholder="http://localhost:9000/agent"
              onKeyDown={(event) => event.stopPropagation()}
              onChange={(event) => setAgentDraft(event.target.value)}
              onBlur={() => onConfig({ agentUri: agentDraft.trim() })}
            />
          </label>

          <label className="toolbar__field">
            <span>token</span>
            <input
              type="password"
              value={tokenDraft}
              placeholder={
                tokenSet || tokenSaved ? 'set — type to replace' : tokenFromEnv ? 'env — type to override' : 'none'
              }
              autoComplete="off"
              onKeyDown={(event) => event.stopPropagation()}
              onChange={(event) => setTokenDraft(event.target.value)}
              onBlur={() => void commitToken()}
            />
          </label>

          <label className="toolbar__field toolbar__field--inline">
            <span>every</span>
            <input
              type="number"
              min={250}
              step={250}
              value={bubble.config.pollMs}
              onKeyDown={(event) => event.stopPropagation()}
              onChange={(event) => onConfig({ pollMs: Number(event.target.value) || 3000 })}
            />
            <span>ms</span>
          </label>

          <label className="toolbar__field toolbar__field--inline">
            <input
              type="checkbox"
              checked={bubble.config.autoPoll}
              onChange={(event) => onConfig({ autoPoll: event.target.checked })}
            />
            <span>poll automatically</span>
          </label>

          <button
            type="button"
            className="toolbar__token-clear"
            disabled={!tokenSet && !tokenSaved}
            title="Clear this Bubble's agent token"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => void commitToken('')}
          >
            clear token
          </button>

          <p className="toolbar__hint" data-status={bubble.agent.lastStatus}>
            {bubble.agent.lastError
              ? `last error: ${bubble.agent.lastError}`
              : bubble.agent.lastPingAt
                ? `last ok ${new Date(bubble.agent.lastPingAt).toLocaleTimeString()}`
                : 'never pinged'}
          </p>
        </div>
      )}
    </div>
  );
}
