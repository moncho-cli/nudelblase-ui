/**
 * Server-side storage for per-Bubble agent credentials.
 *
 * A token must not live in the board document, and the reason is not tidiness. The document
 * is POSTed to the agent on every poll (`api/server.js#handleAgent`), so a token in `config`
 * would be mailed to the very peer it authenticates — and into whatever log or model context
 * that peer keeps. The same document is served whole by `GET /api/board` and persisted in
 * plaintext by `api/board-store.js#writeBoard`, so a token in it would also be readable by
 * anything that can reach the board and present in every autosave. `PROTOCOL.md` §1.2 agrees
 * from the other side: the protocol config keys are `agentUri`, `pollMs`, `autoPoll` — a
 * credential is not one of them.
 *
 * So the credential belongs to the *holder*, and this server is the half of the holder that
 * can keep a secret: the view writes it here once (`api/server.js#handleAgentToken`), and the
 * proxy attaches it on the way out. The view never reads a value back — only whether one is
 * set — which is what lets the card offer the field without the secret ever entering the
 * document, the browser's storage, or a poll body.
 *
 * Keyed by the Bubble's `id`, because a token is per agent and a Bubble names exactly one.
 * One file per id rather than one map, so two writes cannot race: the same reasoning
 * `api/content-store.js` uses for its bytes.
 */
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * Where tokens are kept. Read lazily rather than once at import, so a test can redirect it:
 * a module-level constant would be fixed the moment the module loads, which an ESM import
 * does before any test body runs.
 */
const tokenDir = () => process.env.BLACKBOARD_TOKEN_DIR ?? join(process.cwd(), 'data', 'agent-tokens');

/**
 * An id that is safe to use as a filename.
 *
 * Ids arrive from the client, so they are untrusted: anything outside this alphabet is
 * rejected rather than sanitised. A "cleaned up" traversal is still a traversal, and refusing
 * is easier to reason about than repairing — the same rule and the same alphabet
 * `api/content-store.js#isContentId` applies to a content id.
 */
export function isAgentId(id) {
  return typeof id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(id);
}

const tokenPath = (id) => join(tokenDir(), `${id}.json`);

/**
 * The token stored for one Bubble, or `''` when none is set.
 *
 * A missing file and an unreadable one are both "no token" rather than an error: the caller
 * is the poll loop, and a corrupt credential file must cost one unauthenticated poll that the
 * agent reports, not a board that stops polling. The failure surfaces where it is true — at
 * the agent — instead of being guessed at here.
 */
export async function getToken(id) {
  if (!isAgentId(id)) return '';
  try {
    const parsed = JSON.parse(await readFile(tokenPath(id), 'utf8'));
    return typeof parsed?.token === 'string' ? parsed.token : '';
  } catch {
    return '';
  }
}

/**
 * The token an environment variable supplies, or `''`.
 *
 * A board pointed at one real agent would otherwise need the same token pasted into every
 * Bubble's card, and re-entered for each new one. `BLACKBOARD_AGENT_TOKEN` is that value set
 * once. It is a **fallback** rather than a default that is copied into a document: it is read
 * here and spent on the hop, and a token stored for one Bubble overrides it
 * (`api/server.js#handleAgent`). Keeping it a fallback is also what keeps the secret out of
 * every place a copied token would reach — the poll body, `GET /api/board`, and the autosave.
 */
export function envAgentToken(value = process.env.BLACKBOARD_AGENT_TOKEN) {
  return String(value ?? '').trim();
}

/**
 * Store a token for one Bubble, or clear it when `token` is blank.
 *
 * Blank means *remove the file*, not *store an empty string*: "no credential" and "a
 * credential that is the empty string" must not be two states, or the card could not tell
 * the user which one they are in.
 */
export async function setToken(id, token) {
  if (!isAgentId(id)) throw new Error('invalid bubble id');

  const text = String(token ?? '').trim();
  if (!text) {
    await rm(tokenPath(id), { force: true });
    return { id, has: false };
  }

  await mkdir(tokenDir(), { recursive: true });
  const record = { id, token: text, createdAt: new Date().toISOString() };
  await writeFile(tokenPath(id), JSON.stringify(record, null, 2), 'utf8');
  return { id, has: true };
}

/**
 * The ids that have a token, and never the tokens themselves.
 *
 * This is what the view reads to draw "set" against a Bubble. It is deliberately a list of
 * ids and not a map of credentials: a route that returned the secrets would hand them to
 * anything that could load the board, which is the whole thing this module exists to avoid.
 */
export async function listTokenIds() {
  try {
    const entries = await readdir(tokenDir());
    return entries
      .filter((name) => name.endsWith('.json'))
      .map((name) => name.slice(0, -'.json'.length))
      .filter(isAgentId)
      .sort();
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}
