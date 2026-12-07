/**
 * When a Bubble is due to be pinged.
 *
 * This lives in its own pure module rather than inside the polling hook so the
 * schedule can be proved without a DOM. The rules are what keep a board with
 * many Bubbles, each with its own agent, from misbehaving:
 *
 *   - a Bubble with no agent, or auto-poll off, is never due;
 *   - a Bubble with a request already in flight is never due, so a slow agent
 *     is not piled on top of;
 *   - a Bubble that has never been pinged is due immediately;
 *   - a Bubble whose newest word is the user's is due immediately, rather than waiting
 *     out an interval the user already spent typing (`BubbleAgentState.needsPing`);
 *   - otherwise it is due once `pollMs` has passed since the last ping.
 *
 * `pollMs` is floored at the protocol's `POLL_FLOOR_MS`: a document that names a shorter
 * interval is clamped up rather than honoured, because the obligation to police an abusive
 * rate is the holder's (`PROTOCOL.md` §12), not the agent's.
 */
import { agentEndpoint } from './merge.ts';
import { POLL_FLOOR_MS, type Bubble } from './model.ts';

export function isDue(bubble: Bubble, now: number, enabled: boolean): boolean {
  if (!enabled) return false;
  if (!bubble.config.autoPoll) return false;
  if (bubble.agent.inFlight) return false;
  if (!agentEndpoint(bubble)) return false;
  // Something the agent has not seen has just happened: ask now rather than at the next
  // tick, so a reply does not wait out an interval the user already spent typing.
  if (bubble.agent.needsPing) return true;
  if (!bubble.agent.lastPingAt) return true;

  const elapsed = now - Date.parse(bubble.agent.lastPingAt);
  // A timestamp from the future (clock skew, or a hand-edited file) must not
  // park a Bubble forever; treat it as due rather than waiting out the skew.
  if (!Number.isFinite(elapsed) || elapsed < 0) return true;
  // Clamped, not trusted: a hand-edited `pollMs: 10` would otherwise ask an agent a hundred
  // times a second. The floor is the protocol's, so the same rule holds for any holder.
  const interval = Math.max(POLL_FLOOR_MS, Number(bubble.config.pollMs) || 0);
  return elapsed >= interval;
}

/** The ids of every Bubble due at `now`, in board order. */
export function dueBubbleIds(bubbles: Bubble[], now: number, enabled = true): string[] {
  return bubbles.filter((bubble) => isDue(bubble, now, enabled)).map((bubble) => bubble.id);
}
