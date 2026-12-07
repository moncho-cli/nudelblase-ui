/**
 * What the agent is doing right now, as one value a view can draw.
 *
 * The two facts live in different places and neither is sufficient alone. `state.phase` is the
 * **agent's own report** about itself (`PROTOCOL.md` §2): the holder reads it and renders it,
 * and MUST NOT write it. `inFlight` is the **transport's** report: a request is open on the wire
 * at this instant, which the agent cannot tell us because it is busy answering.
 *
 * A composer wants both, and wants one of them to win where they disagree, so the precedence
 * lives here rather than in the component that draws it.
 */
import type { AgentPhase } from './model.ts';

/** What to show beside the composer, in the order of how much it asks of the reader. */
export type ActivityLevel = 'none' | 'working' | 'error';

export interface ActivityInput {
  /** A request is open on the wire right now. */
  inFlight: boolean;
  /** The agent's own report, from `PROTOCOL.md` §2. Absent when it has never reported. */
  phase?: AgentPhase;
  /** Whether the last completed exchange with this agent worked. */
  lastStatus?: 'idle' | 'ok' | 'error';
  /** The agent's prose about itself, shown as the indicator's title when there is one. */
  detail?: string;
  /** Why the last exchange failed, when it did. */
  lastError?: string | null;
}

/**
 * The single thing to show.
 *
 * `inFlight` outranks everything, and that is the one judgement worth stating: it is the only
 * fact that is true *at this moment* rather than remembered. An agent that reported `error` on
 * its last poll and is being asked again is, right now, being asked again — and the spinner is
 * what tells the user the wait is still live rather than stuck.
 *
 * An agent that says `working` without a request open still counts: it may be finishing work
 * the poll has not yet seen, which is exactly the gap `state` exists to cover.
 *
 * The agent's own `error` is preferred to the transport's, because a phase the agent chose is a
 * statement about the work while a failed ping may be a momentary network fault — but both are
 * shown, since a user waiting on silence wants to be told either way.
 */
export function activityLevel({ inFlight, phase, lastStatus, detail }: ActivityInput): ActivityLevel {
  if (inFlight) return 'working';
  if (phase === 'working') return 'working';
  if (phase === 'error') return 'error';
  // `unknown` is the agent saying it does not know; that is not an error to shout about, and
  // drawing it as one would cry wolf on an agent that merely has nothing to report yet.
  if (lastStatus === 'error') return 'error';
  if (detail) return 'working';
  return 'none';
}

/** The sentence to put in the indicator's tooltip: the agent's own words where it has any. */
export function activityLabel(input: ActivityInput, level: ActivityLevel): string {
  if (level === 'error') return input.detail || input.lastError || 'the agent reported a problem';
  if (level === 'working') return input.detail || 'working…';
  return '';
}
