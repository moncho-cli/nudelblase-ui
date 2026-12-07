/**
 * The board's use of the exchange channel.
 *
 * The merge *rules* are protocol and live in `nudelblase/exchange.ts`: what a reply
 * may change, what survives, and why repeating a reply is a no-op. This module adds
 * only the two things that are the board's own:
 *
 *   1. **Layout after a merge.** The protocol merges and places nothing. A board has
 *      to arrange what it draws, so an asset a reply appended is laid onto the ring
 *      rather than left at the origin.
 *   2. **The call itself.** Reading the agent URI, and asking through the board's
 *      proxy so a cross-origin or local agent needs no CORS support of its own.
 *
 * Keeping the rules in the realm means an agent implementer reads one definition. If
 * this file restated them, the two would drift and the protocol would be a lie.
 */
import { mergeReply, type ReplyPatch } from '../../../nudelblase/exchange.ts';
import { agentEndpoint as protocolAgentEndpoint } from '../../../nudelblase/protocol.ts';

import { createAsset, createMessage } from './factory.ts';
import { reflowAssets } from './geometry.ts';
import type { Asset, Bubble, ConversationMessage } from './model.ts';

/** The shape an agent is allowed to answer with — the protocol's patch. */
export type AgentBubblePatch = ReplyPatch;

/**
 * Merge an agent's reply into a Bubble, then re-lay it out.
 *
 * The merge is the protocol's; the reflow is the board's. An asset the agent
 * appended arrives with no geometry (the protocol places nothing), so without the
 * reflow it would stack at the centre instead of hanging like everything else.
 */
export function mergeAgentReply(bubble: Bubble, reply: AgentBubblePatch | null | undefined): Bubble {
  // An empty reply is not a change: return the same Bubble so a caller comparing
  // references sees no update, and so no pointless reflow is run.
  if (!reply || typeof reply !== 'object') return bubble;

  const merged = mergeReply(bubble, reply) as Bubble;
  // The protocol never touches `agent`: it is the board's record of the exchange.
  return { ...merged, agent: bubble.agent, assets: reflowAssets(merged) };
}

/** Read `config.agentUri` into an absolute URL, or null when it is unusable. */
export function agentEndpoint(bubble: Bubble): URL | null {
  return protocolAgentEndpoint(bubble.config);
}

/**
 * Ask one agent about one Bubble. Calls the proxy route rather than the agent
 * directly so a cross-origin or remote agent needs no CORS support of its own.
 */
export async function pingAgent(
  bubble: Bubble,
  { proxy = '/api/agent', timeoutMs = 20_000 }: { proxy?: string; timeoutMs?: number } = {},
): Promise<AgentBubblePatch> {
  const endpoint = agentEndpoint(bubble);
  if (!endpoint) throw new Error('this Bubble has no agent URI');

  const response = await fetch(proxy, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ agentUrl: endpoint.toString(), bubble }),
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    throw new Error(`agent replied ${response.status}${detail ? `: ${detail.slice(0, 200)}` : ''}`);
  }
  return (await response.json()) as AgentBubblePatch;
}

/** Convenience for a one-off asset an agent wants to attach by URI. */
export function agentAsset(uri: string, note?: string): Asset {
  return createAsset({ uri, source: 'agent', ...(note ? { note } : {}) });
}

/** Convenience for an agent note in the conversation. */
export function agentMessage(text: string): ConversationMessage {
  return createMessage('agent', text);
}

// Re-exported so the board's callers keep one import for the channel. The rules
// themselves are the realm's; these names are here for convenience only.
export { mergeAssets, mergeMessages } from '../../../nudelblase/exchange.ts';
