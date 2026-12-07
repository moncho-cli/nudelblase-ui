import { useEffect, useState } from 'react';

import type { Bubble, BubbleConfig } from './model.ts';
import type { NodeFieldPatch } from './store.ts';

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
  onReflow: () => void;
}

const TINTS = ['#6f8cff', '#4fd1c5', '#f6ad55', '#f687b3', '#9f7aea', '#68d391'];

export function BubbleToolbar({ bubble, onConfig, onNodeFields, onRemove, onReflow }: BubbleToolbarProps) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(bubble.label);
  const [agentDraft, setAgentDraft] = useState(bubble.config.agentUri);
  const [showAgent, setShowAgent] = useState(false);

  // Re-seed the drafts when the selection moves to a different Bubble.
  useEffect(() => {
    setDraft(bubble.label);
    setAgentDraft(bubble.config.agentUri);
    setEditing(false);
    setShowAgent(false);
  }, [bubble.id, bubble.label, bubble.config.agentUri]);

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

      <button type="button" title="Re-space assets around the ring" onClick={onReflow}>
        ⟳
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
