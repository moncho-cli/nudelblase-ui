import { useEffect, useRef, useState } from 'react';

import { activityLabel, activityLevel, type ActivityInput } from './activity.ts';
import { Markdown } from './Markdown.tsx';
import type { ConversationMessage } from './model.ts';

/**
 * The conversation at the centre of a Bubble.
 *
 * Deliberately slimmer than an agentic CLI transcript: a handful of lines, the
 * user's own in one tone and the agent's in another, newest at the bottom, and
 * a one-line composer. There is no tool trace and no token meter, because the user
 * throws in a file and a sentence and the agent answers with one or two notes.
 *
 * The one piece of state it does show is `activity`, beside the composer. That is not a
 * transcript feature but a *waiting* one: the user has just typed something and the question
 * the composer poses is "did it hear me", which a status dot on the card's edge answers too
 * quietly. See `app/src/board/activity.ts` for what is shown and in what order.
 */
interface ConversationPanelProps {
  messages: ConversationMessage[];
  tint: string;
  /**
   * What the agent is doing, for the indicator beside the composer.
   *
   * Absent means "show nothing": a Bubble with no agent has no work to report, and an
   * indicator that is always there stops meaning anything.
   */
  activity?: ActivityInput;
  onSend: (text: string) => void;
}

export function ConversationPanel({ messages, tint, activity, onSend }: ConversationPanelProps) {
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

  const level = activity ? activityLevel(activity) : 'none';
  const label = activity ? activityLabel(activity, level) : '';

  return (
    <div className="conversation" style={{ ['--bubble-tint' as string]: tint }}>
      <div className="conversation__list" ref={listRef}>
        {messages.length === 0 ? (
          <p className="conversation__empty">Say something, or drop a file in.</p>
        ) : (
          messages.map((message) =>
            // An agent writes markdown, so a line is rendered rather than printed: a list is a
            // list and a fenced block is code. A user's own line goes through the same renderer,
            // because a person typing `**bold**` means it too — and because one message shape is
            // one thing to keep right (`app/src/board/Markdown.tsx`).
            message.role === 'system' ? (
              <p key={message.id} className={`msg msg--${message.role}`}>
                {message.text}
              </p>
            ) : (
              <div key={message.id} className={`msg msg--${message.role}`}>
                <Markdown source={message.text} className="md md--msg" />
              </div>
            ),
          )
        )}
      </div>

      <div className="composer">
        {/* The indicator sits *before* the field rather than beside the send button, so it is
            where the eye already is when the user has just pressed Enter: the text they typed
            is on its way out, and this is the answer to whether anything heard it. It is
            `aria-live` so the change reaches a screen reader too, since it is the only signal
            that the agent is thinking. */}
        <span
          className="composer__activity"
          data-level={level}
          role="status"
          aria-live="polite"
          title={label || undefined}
        >
          {/* Labelled for a reader who cannot see the spinner, which is the whole point. */}
          <span className="composer__sr">{label}</span>
        </span>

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
