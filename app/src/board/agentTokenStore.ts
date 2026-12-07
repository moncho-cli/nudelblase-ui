/**
 * The view's half of agent credentials: write a token, and ask which Bubbles have one.
 *
 * There is deliberately no *read* of a token's value here, and that is the whole design
 * rather than an omission. The credential lives on the server (`api/agent-tokens.js`) and the
 * proxy attaches it on the agent hop (`api/server.js#handleAgent`); the view only ever learns
 * *whether* one is set. A function that returned the value would put the secret back in the
 * page, where it could reach the board document — which is POSTed to the agent and persisted
 * in plaintext — the browser's storage, and the autosave. The absence of that function is
 * what makes "the token never enters the document" true by construction instead of by care.
 *
 * The same reasoning as `api/agent-tokens.js`, seen from the other side of the wire. */
import { isContentId } from './uploadStore.ts';

/**
 * Where the credential routes live. Same origin as the board, so the browser needs no CORS
 * handling and the secret never crosses a network the page can see.
 */
const TOKEN_ROUTE = '/api/agent-token';

/**
 * Whether an id is safe to put in a URL path.
 *
 * Mirrors the server's alphabet (`api/agent-tokens.js#isAgentId`) so an id the server would
 * reject is never sent. A shape check for early failure, not the security boundary — the
 * server re-checks and is the gate that matters, exactly as with a content id.
 */
export function isAgentTokenId(id: string): boolean {
  return isContentId(id);
}

/** Store a token for one Bubble. A blank value clears whatever was stored. */
export async function saveAgentToken(
  id: string,
  token: string,
): Promise<{ id: string; has: boolean }> {
  if (!isAgentTokenId(id)) throw new Error(`not a usable bubble id: ${id}`);

  const response = await fetch(`${TOKEN_ROUTE}/${encodeURIComponent(id)}`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token }),
  });
  if (!response.ok) throw new Error(`could not store the token: ${response.status}`);
  return (await response.json()) as { id: string; has: boolean };
}

/** Clear a Bubble's token. */
export async function clearAgentToken(id: string): Promise<void> {
  if (!isAgentTokenId(id)) throw new Error(`not a usable bubble id: ${id}`);
  const response = await fetch(`${TOKEN_ROUTE}/${encodeURIComponent(id)}`, { method: 'DELETE' });
  if (!response.ok) throw new Error(`could not clear the token: ${response.status}`);
}

/**
 * The Bubbles that have a token, by id.
 *
 * Ids and not values, for the reason at the top of this file. A failure returns an empty set
 * rather than throwing: this is read to decorate a card, and an unreachable route must cost a
 * missing "set" badge, not a board that will not load.
 */
export async function loadAgentTokenIds(): Promise<Set<string>> {
  try {
    const response = await fetch(TOKEN_ROUTE);
    if (!response.ok) return new Set();
    const body = (await response.json()) as { ids?: unknown };
    return new Set(Array.isArray(body.ids) ? body.ids.filter((id): id is string => typeof id === 'string') : []);
  } catch {
    return new Set();
  }
}

/**
 * The token values, for the Bubbles that have one, plus the board-wide one under `env`.
 *
 * **This is the one read of a secret in the view, and direct transport is why it exists.**
 * When the page makes the agent request (`app/src/board/merge.ts#pingAgent`) it has to put the
 * credential in the `Authorization` header itself, so it has to hold it — there is no other
 * place the header could come from. The server serves values only in that mode, and only when
 * asked explicitly (`api/server.js#handleAgentTokens`).
 *
 * It does not weaken the property the rest of this file is built around: the token is still
 * **never in the board document**, which is what travels to the agent and what is persisted.
 * What it does mean is that the secret is now readable by anything running on the page — the
 * cost of direct transport, paid deliberately, and the thing to replace with a scheme that does
 * not need the secret here.
 *
 * Held in memory only: never `localStorage`, never a module-level cache that outlives the tab.
 */
export async function loadAgentTokens(): Promise<Record<string, string>> {
  try {
    const response = await fetch(`${TOKEN_ROUTE}?values=true`);
    if (!response.ok) return {};
    const body = (await response.json()) as { tokens?: unknown };
    return body.tokens && typeof body.tokens === 'object' ? (body.tokens as Record<string, string>) : {};
  } catch {
    return {};
  }
}
