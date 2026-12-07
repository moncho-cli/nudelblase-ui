/**
 * The polling loop, as a rule rather than a hook.
 *
 * `app/src/board/useAgentPolling.ts` runs this off a heartbeat; keeping the loop itself
 * here means the two things that go wrong with polling can be proved without a DOM —
 * that a Bubble is never asked twice at once, and that an answer already on its way is
 * never thrown away.
 *
 * **A reply is never abandoned.** The due set is recomputed on every render, and
 * dispatching `agentStart` takes the Bubble *out* of it, so a loop that dropped its work
 * whenever the set changed would discard exactly the reply it had just asked for. The
 * Bubble would then be left marked in flight — and an in-flight Bubble is never due
 * again (`./scheduling.ts#isDue`) — so a Bubble that lost one answer would show as
 * working for ever, which reads exactly like an agent that hung. Only a real teardown
 * (`mounted`) stops a merge; nothing about the board changing does.
 */
import type { AgentBubblePatch } from './merge.ts';
import type { Bubble } from './model.ts';
import { isDue } from './scheduling.ts';
import type { BoardAction } from './store.ts';

export interface PollDeps {
  /** Ask one Bubble's agent. Resolves `null` for the protocol's "nothing to add". */
  ping: (bubble: Bubble) => Promise<AgentBubblePatch | null>;
  dispatch: (action: BoardAction) => void;
  /** Ids with a request already open, carried across heartbeats. */
  pending: Set<string>;
  /** Whether the board is still mounted. False drops the reply instead of dispatching it. */
  mounted?: () => boolean;
}

/** The Bubbles to ask right now: due, and not already in flight. */
export function pingsForDue(
  bubbles: Bubble[],
  now: number,
  enabled: boolean,
  pending: ReadonlySet<string>,
): Bubble[] {
  return bubbles.filter((bubble) => !pending.has(bubble.id) && isDue(bubble, now, enabled));
}

/**
 * Ask every due Bubble, one request each, and merge each answer back into its own.
 *
 * The `pending` set is what makes "one request at a time" true *within a commit*.
 * `bubble.agent.inFlight` records the same fact in the document, but it only becomes true
 * on the next render, so on its own it cannot stop a second dispatch issued before that
 * render — which is precisely what a double-invoked effect does.
 */
export async function runDuePings(
  bubbles: Bubble[],
  now: number,
  enabled: boolean,
  { ping, dispatch, pending, mounted = () => true }: PollDeps,
): Promise<void> {
  const due = pingsForDue(bubbles, now, enabled, pending);

  await Promise.all(
    due.map(async (bubble) => {
      pending.add(bubble.id);
      dispatch({ type: 'agentStart', id: bubble.id });
      try {
        const patch = await ping(bubble);
        // A `null` is the agent's "nothing to add". The Bubble settles either way — it
        // stops showing as working — but nothing is merged, because there is nothing to
        // merge. Without this an idle agent would be indistinguishable from a dead one.
        if (mounted()) dispatch({ type: 'agentResult', id: bubble.id, patch: patch ?? {} });
      } catch (cause) {
        if (mounted()) {
          dispatch({ type: 'agentError', id: bubble.id, message: (cause as Error).message });
        }
      } finally {
        pending.delete(bubble.id);
      }
    }),
  );
}
