import { useEffect, useRef, useState } from 'react';

import type { ConversationMessage } from './model.ts';

/**
 * The conversation at the centre of a Bubble.
 *
 * Deliberately slimmer than an agentic CLI transcript: a handful of lines, the
 * user's own in one tone and the agent's in another, newest at the bottom, and
 * a one-line composer. There is no tool trace, no token meter and no streaming
 * state, because the user throws in a file and a sentence and the agent answers
 * with one or two notes.
 */
interface ConversationPanelProps {
  messages: ConversationMessage[];
  tint: string;
  onSend: (text: string) => void;
}

export function ConversationPanel({ messages, tint, onSend }: ConversationPanelProps) {
  const [draft, setDraft] = useState('');
  const listRef = useRef<HTMLDivElement | null>(null);

  // Keep the newest line in view as the transcript grows.
  useEffect(() => {
    const list = listRef.current;
    if (list) list.scrollTop = list.scrollHeight;
  }, [messages.length]);

  const submit = () => {
    const text = draft.trim();
    if (!text) return;
    onSend(text);
    setDraft('');
  };

  return (
    <div className="conversation" style={{ ['--bubble-tint' as string]: tint }}>
      <div className="conversation__list" ref={listRef}>
        {messages.length === 0 ? (
          <p className="conversation__empty">Say something, or drop a file in.</p>
        ) : (
          messages.map((message) => (
            <p key={message.id} className={`msg msg--${message.role}`}>
              {message.text}
            </p>
          ))
        )}
      </div>

      <div className="composer">
        <input
          className="composer__input"
          value={draft}
          placeholder="say something…"
          aria-label="Message this bubble"
          // The board owns the keyboard; a keystroke in the composer must not
          // reach it and delete a Bubble or reset the camera.
          onKeyDown={(event) => {
            event.stopPropagation();
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault();
              submit();
            }
          }}
          onChange={(event) => setDraft(event.target.value)}
        />
        <button type="button" className="composer__send" onClick={submit} disabled={!draft.trim()}>
          ↑
        </button>
      </div>
    </div>
  );
}
