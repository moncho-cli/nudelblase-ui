import { useEffect, useMemo, useState } from 'react';

import { pingAgent } from './merge.ts';
import { dueBubbleIds } from './scheduling.ts';
import type { BoardController } from './useBoard.ts';

/**
 * The agent heartbeat.
 *
 * Every Bubble with `config.agentUrl` and `config.autoPoll` is POSTed to its own
 * agent once per `config.pollMs`, and the reply is merged back into that Bubble
 * only. Each Bubble is therefore free to point at a different agent — local or
 * remote — and a slow or dead one never blocks the others.
 *
 * Polling is per-Bubble and independent, driven off the last ping time rather
 * than a global interval, so a Bubble whose agent takes 10s to answer is not
 * asked again while its request is still open.
 */
export interface AgentActivity {
  /** Bubbles currently waiting on an agent, for the status chip. */
  inFlight: number;
}

export function useAgentPolling(controller: BoardController, enabled = true): AgentActivity {
  const { state, dispatch } = controller;
  const [tick, setTick] = useState(0);

  // A single coarse heartbeat; per-Bubble due-ness is decided below.
  useEffect(() => {
    if (!enabled) return;
    const timer = setInterval(() => setTick((n) => n + 1), 500);
    return () => clearInterval(timer);
  }, [enabled]);

  // `tick` is what re-evaluates due-ness: the heartbeat advances it every
  // 500ms, and this memo reads it so a Bubble becomes due on time even though
  // nothing in the document changed. The rule itself lives in `scheduling.ts`.
  const signature = useMemo(() => {
    void tick;
    return dueBubbleIds(state.board.objects, Date.now(), enabled).join(',');
  }, [enabled, state.board.objects, tick]);

  useEffect(() => {
    if (!signature) return;
    let cancelled = false;

    for (const id of signature.split(',')) {
      const bubble = state.board.objects.find((candidate) => candidate.id === id);
      if (!bubble) continue;

      dispatch({ type: 'agentStart', id: bubble.id });
      pingAgent(bubble)
        .then((patch) => {
          if (!cancelled) dispatch({ type: 'agentResult', id: bubble.id, patch });
        })
        .catch((cause: Error) => {
          if (!cancelled) dispatch({ type: 'agentError', id: bubble.id, message: cause.message });
        });
    }

    return () => {
      cancelled = true;
    };
    // Deliberately keyed on the signature, not the whole board: editing an
    // unrelated Bubble must not restart in-flight requests.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature, dispatch]);

  return {
    inFlight: state.board.objects.filter((bubble) => bubble.agent.inFlight).length,
  };
}
