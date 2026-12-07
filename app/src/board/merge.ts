/**
 * The board's use of the exchange channel.
 *
 * The merge *rules* are protocol and live in `nudelblase/exchange.ts`: what a reply
 * may change, what survives, and why repeating a reply is a no-op. This module adds
 * only the two things that are the board's own:
 *
 *   1. **Where a merged asset lands.** The protocol merges and places nothing. A board
 *      has to arrange what it draws, and this board's arrangement is the card's own
 *      grid: an appended asset takes the next tile, by virtue of being last in the
 *      list, so nothing has to be computed and nothing is stored.
 *   2. **The call itself.** Reading the agent URI, and asking through the board's
 *      proxy so a cross-origin or local agent needs no CORS support of its own.
 *
 * Keeping the rules in the realm means an agent implementer reads one definition. If
 * this file restated them, the two would drift and the protocol would be a lie.
 */import { mergeQueries, mergeReply, type ReplyPatch } from '../../../nudelblase/exchange.ts';
import {
  SESSION_HEADER,
  agentEndpoint as protocolAgentEndpoint,
} from '../../../nudelblase/protocol.ts';

import { createAsset, createMessage } from './factory.ts';
import type { Asset, Bubble, ConversationMessage, NudelblaseQuery } from './model.ts';
import { withoutSentContent } from './queryAnswer.ts';

/** The shape an agent is allowed to answer with — the protocol's patch. */
export type AgentBubblePatch = ReplyPatch;

/**
 * Merge an agent's reply into a Bubble.
 *
 * The merge is the protocol's; placement is the board's, and the board's placement
 * is positional — an appended asset is drawn in the next grid tile because it is
 * last in the list. So there is nothing to do after merging beyond keeping the
 * board's own record of the exchange, which the protocol never touches.
 */
export function mergeAgentReply(bubble: Bubble, reply: AgentBubblePatch | null | undefined): Bubble {
  // An empty reply is not a change: return the same Bubble so a caller comparing
  // references sees no update.
  if (!reply || typeof reply !== 'object') return bubble;

  const merged = mergeReply(bubble, reply) as Bubble;
  return { ...merged, agent: bubble.agent };
}

/** Read `config.agentUri` into an absolute URL, or null when it is unusable. */
export function agentEndpoint(bubble: Bubble): URL | null {
  return protocolAgentEndpoint(bubble.config);
}

/**
 * Ask one agent about one Bubble. Calls the proxy route rather than the agent
 * directly so a cross-origin or remote agent needs no CORS support of its own.
 *
 * A `204` — the protocol's way of saying "nothing to add"
 * (`docs/agent/wire-protocol/behaviour.md`) — resolves to `null` rather than throwing on
 * the empty body it carries. A `null` is the honest reading of it: there is no patch, so
 * there is nothing to merge, and treating it as a failure would put an error chip on a
 * Bubble whose agent is behaving exactly as the protocol asks.
 */
export async function pingAgent(
  bubble: Bubble,
  {
    proxy = '/api/agent',
    timeoutMs = 20_000,
    transport = 'direct',
    token,
  }: { proxy?: string; timeoutMs?: number; transport?: 'direct' | 'proxy'; token?: string } = {},
): Promise<AgentBubblePatch | null> {
  const endpoint = agentEndpoint(bubble);
  if (!endpoint) throw new Error('this Bubble has no agent URI');

  // The session header is what lets an agent serving many nudelblases on one port route a
  // request *before* it parses the body; the body's own `id` remains the fallback for a peer
  // that ignores it (`nudelblase/protocol.ts#SESSION_HEADER`). It is sent in both transports:
  // it is a protocol header, not a property of the proxy.
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    [SESSION_HEADER]: bubble.id,
  };

  // §3.1: the body is the whole nudelblase. Direct mode says so literally. Proxy mode wraps it
  // with the destination, because the server cannot otherwise know which URL to forward to —
  // that wrapper is the proxy's own envelope and never the protocol's.
  const direct = transport === 'direct';
  if (direct && token) headers.authorization = `Bearer ${token}`;

  const response = await fetch(direct ? endpoint : proxy, {
    method: 'POST',
    headers,
    body: JSON.stringify(direct ? bubble : { agentUrl: endpoint.toString(), bubble }),
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    throw new Error(`agent replied ${response.status}${detail ? `: ${detail.slice(0, 200)}` : ''}`);
  }

  // No content is the protocol's "nothing changed", and it has no body to parse: reading
  // it as JSON would throw on a reply that is exactly right.
  if (response.status === 204) return null;

  const text = await response.text();
  if (!text.trim()) return null;
  return JSON.parse(text) as AgentBubblePatch;
}

/** Convenience for a one-off asset an agent wants to attach by URI. */
export function agentAsset(uri: string, note?: string): Asset {  return createAsset({ uri, source: 'agent', ...(note ? { note } : {}) });
}

/** Convenience for an agent note in the conversation. */
export function agentMessage(text: string): ConversationMessage {
  return createMessage('agent', text);
}

// Re-exported so the board's callers keep one import for the channel. The rules
// themselves are the realm's; these names are here for convenience only.
export { mergeAssets, mergeMessages, mergeQueries } from '../../../nudelblase/exchange.ts';

/**
 * Write the holder's answers onto a Bubble, merging by `id` as §6 requires.
 *
 * The answers carry the id of the query they answer, so the merge replaces the question in
 * place rather than appending an answer beside it — which is what keeps a poll idempotent: an
 * answer delivered twice is the same answer, not a second one.
 */
export function mergeQueryAnswers(bubble: Bubble, answers: NudelblaseQuery[]): Bubble {
  if (answers.length === 0) return bubble;
  const merged = mergeQueries(bubble.query ?? [], answers) as NudelblaseQuery[];
  return { ...bubble, query: merged };
}

/**
 * Clear the `content` a poll has carried, so an inline answer is delivered exactly once.
 *
 * §6.3 is explicit that re-sending the bytes would turn the inline answer back into the payload
 * problem §5.3 exists to solve, and this is where that is made true: the answer goes out with the
 * poll, and the bytes are dropped before the next one. Returns the same Bubble when there is
 * nothing to clear, so a poll that carried no answers does not churn the board.
 */
export function clearSentQueryContent(bubble: Bubble): Bubble {
  const query = bubble.query ?? [];
  const next = withoutSentContent(query);
  return next === query ? bubble : { ...bubble, query: next };
}
