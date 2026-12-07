// First import on purpose: it loads the board's own `.env` before anything reads a variable.
import './env.js';
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, resolve } from 'node:path';

import { readBoard, writeBoard } from './board-store.js';
import { getContent, putContent } from './content-store.js';
import { envAgentToken, getToken, isAgentId, listTokenIds, setToken } from './agent-tokens.js';
import { createMockRouter, matchMockRoute } from './mock-agent.js';
import { SESSION_HEADER } from '../nudelblase/protocol.ts';

const PORT = Number(process.env.PORT ?? 34001);
const DEFAULT_DIST = resolve(process.cwd(), 'dist');

/**
 * Whether the scripted mock paths are served at all.
 *
 * **Off by default**, because the board is for talking to real agents and a mock path that
 * answers on its own is a silent second opinion nobody asked for. The demo is opt-in for
 * the case it exists for: showing what a served agent looks like with no key, no model and
 * no second process to start. `BLACKBOARD_MOCKS=1` is that opt-in.
 *
 * Off means **not mounted** — `/api/mock/*` then falls through to the ordinary
 * unknown-endpoint 404 rather than answering. That is deliberate rather than a
 * convenience: a Bubble still pointed at a mock fails loudly on its own instead of
 * looking like a real agent, and nothing has to rewrite a saved document to achieve it.
 *
 * Any spelling of "yes" turns it on (`1`, `true`, `on`, `yes`, `enabled`); anything else,
 * including an unset variable, leaves it off.
 */
/**
 * Whether a variable reads as "yes".
 *
 * One spelling rule for every switch, so two flags cannot drift into meaning different things
 * and so the accepted spellings are stated once rather than remembered per flag.
 */
export function envYes(value) {
  const text = String(value ?? '').trim().toLowerCase();
  return ['1', 'true', 'on', 'yes', 'enable', 'enabled'].includes(text);
}

export function mocksEnabled(value = process.env.BLACKBOARD_MOCKS) {
  return envYes(value);
}

/**
 * Whether a credential may be sent over an insecure hop anyway. **A development escape hatch.**
 *
 * `PROTOCOL.md` §12 says a credential MUST NOT cross an untrusted network in the clear, and
 * `api/server.js#credentialSafeFor` enforces it. That rule is right, and it also makes a
 * perfectly ordinary development setup impossible: an agent running on the host beside the
 * board, reached by a gateway name over plaintext http, is not loopback and not TLS, so its
 * token is refused — and there is no way to test a token against it.
 *
 * So the rule is *overridable*, by an explicit opt-in, and **everything about this is designed
 * to be loud** rather than convenient. A silent escape hatch is worse than none: the failure
 * mode is a real credential on a real wire, and the person who turned it on months ago is not
 * the person reading the log today. Concretely it is off unless set, it announces itself in the
 * server's own startup output, it is published on `GET /api/config`, and the board draws a
 * standing warning in its HUD.
 *
 * It does not weaken the rule, it records an exception to it — which is why §12 stays true as
 * written and this stays a named, visible deviation rather than a quiet redefinition of
 * "safe".
 */
export function insecureAgentAuthAllowed(value = process.env.BLACKBOARD_ALLOW_INSECURE_AGENT_AUTH) {
  return envYes(value);
}

/**
 * Who makes the agent request: the **browser** (direct) or this **server** (proxy).
 *
 * `direct` is the default because it is the arrangement the protocol describes — §3 names a
 * browser holder and §4.4 the preflight an agent owes one — and because it makes the URL mean
 * what the person typing it meant: the page resolves `agentUri` on *their* machine, so
 * `http://localhost:9001/` is the agent on their host. Through the proxy the same URL is
 * resolved inside this container, which is what `BLACKBOARD_HOST_GATEWAY` had to exist for.
 *
 * The proxy is kept, and is worth keeping: it is the only mode that reaches an agent which
 * sends no CORS headers, and the only one that can hold a credential the page cannot read.
 * Both are properties a real deployment may need, so the switch stays rather than the proxy
 * being deleted — direct is the default, not the only option.
 *
 * **What direct mode costs, stated plainly:** the browser must send the `Authorization` header
 * itself, so the token has to reach the page (`api/server.js#handleAgentTokens` serves it in
 * this mode). It stays out of the board document — the document is what travels to the agent,
 * and the header is not part of it — but it is now readable by any script running on the page.
 * That is a deliberate, documented trade for the transport that makes agent URLs mean what they
 * say, and it is the thing to revisit with a scheme that does not need the secret in the page.
 */
export function agentTransport(value = process.env.BLACKBOARD_AGENT_TRANSPORT) {
  const text = String(value ?? '').trim().toLowerCase();
  return text === 'proxy' ? 'proxy' : 'direct';
}

/**
 * The agent a new Bubble should point at, from the environment, or `''`.
 *
 * One real agent is the ordinary case now, and pointing every new Bubble at it by hand —
 * pasting the same URL into each card — is the friction this removes. `BLACKBOARD_AGENT_URL`
 * is that URL set once, and the view reads it off `GET /api/config` when it builds a Bubble.
 *
 * It is a *default for a new Bubble*, not a claim about the board: a saved Bubble keeps the
 * `agentUri` it already has, and editing one in the card still wins. It is safe to publish on
 * the config route precisely because a URL is not a secret — the token beside it is, and is
 * deliberately never published (`api/agent-tokens.js#envAgentToken`).
 */
export function agentUrlDefault(value = process.env.BLACKBOARD_AGENT_URL) {
  return String(value ?? '').trim();
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
};

function sendJson(res, status, body, headers = {}) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    ...headers,
  });
  res.end(payload);
}

/**
 * Read and parse a JSON request body, answering with a result rather than throwing.
 *
 * Two things here are deliberate, and both were bugs before they were decisions:
 *
 *   - A bad body returns a result instead of throwing. Throwing inside a `for await`
 *     over the request destroys the stream, so the refusal that follows can no longer
 *     drain it and the answer becomes a 500 instead of the 400 or 413 it should be.
 *   - An oversized body is read and *discarded* rather than abandoned. Answering while
 *     the client is still sending leaves its `fetch` unsettled — the response is written
 *     but the request never completes — so the refusal looks like a hang from outside.
 *     Consuming the remainder is what lets the client finish and read the answer.
 */
async function readBody(req, limit = 8 * 1024 * 1024) {
  const chunks = [];
  let size = 0;
  let overflow = false;

  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) overflow = true;
    if (!overflow) chunks.push(chunk);
  }

  if (overflow) return { ok: false, status: 413, error: 'payload too large' };

  const text = Buffer.concat(chunks).toString('utf8');
  if (!text) return { ok: true, value: {} };

  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false, status: 400, error: 'invalid JSON body' };
  }
}

/**
 * Read a raw request body, for bytes that are not JSON.
 *
 * Separate from `readBody` because an uploaded asset is arbitrary bytes, not a
 * document: decoding it as UTF-8 would corrupt it. The same two rules apply — an
 * oversized body is consumed and refused rather than abandoned, so the client's
 * request can finish and read the answer instead of looking like a hang.
 */
async function readRawBody(req, limit) {
  const chunks = [];
  let size = 0;
  let overflow = false;

  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) overflow = true;
    if (!overflow) chunks.push(chunk);
  }

  if (overflow) return { ok: false, status: 413, error: 'payload too large' };
  return { ok: true, bytes: Buffer.concat(chunks) };
}

/**
 * The persisted board document, exchanged whole. The view loads it once at
 * startup and autosaves it back; there is no per-asset route because the browser
 * owns the board and the server is its durable copy.
 */
async function handleBoard(req, res) {
  if (req.method === 'GET') {
    sendJson(res, 200, await readBoard());
    return;
  }
  if (req.method === 'PUT') {
    const read = await readBody(req);
    if (!read.ok) {
      const headers = read.status === 413 ? { connection: 'close' } : {};
      sendJson(res, read.status, { error: read.error }, headers);
      return;
    }
    const result = await writeBoard(read.value);
    sendJson(res, 200, { ok: true, ...result });
    return;
  }
  sendJson(res, 405, { error: 'method not allowed' });
}

/**
 * Whether a credential may be sent to this agent URL at all.
 *
 * `PROTOCOL.md` §12 states the rule the two cases encode: a credential MUST NOT cross an
 * untrusted network in the clear. `https` is safe by definition, and a **loopback** address
 * is safe because the request never reaches a network — which is the case a local agent is
 * served from, and the one that must keep working or the rule would forbid the ordinary
 * `http://localhost:9001/agent` a reader copies out of the skill. Anything else is an
 * unencrypted hop over a real network, and there the token is refused rather than sent.
 *
 * Exported so the rule can be proved on its own rather than only through a live request.
 */
/** Whether a hostname means "this machine, from inside here". */
export function isLoopbackHost(hostname) {
  const host = String(hostname).replace(/^\[|\]$/g, '').toLowerCase();
  return (
    host === 'localhost' ||
    host === '::1' ||
    host.endsWith('.localhost') ||
    /^127\./.test(host) ||
    // The IPv6 loopback is written in more than one way; every form means the same host.
    host === '0:0:0:0:0:0:0:1'
  );
}

export function credentialSafeFor(target) {
  if (target.protocol === 'https:') return true;
  if (target.protocol !== 'http:') return false;
  return isLoopbackHost(target.hostname);
}

/**
 * How this container must name the **host**, so a `localhost` agent URL reaches the machine the
 * user meant rather than the container itself.
 *
 * Unset means no rewrite: `localhost` is the container's own loopback, which is exactly where
 * an agent started *inside* the container is (the reference agent, `examples/agent.js`). Set it
 * and a loopback host in an agent URL is replaced by it — because the agent request is made in
 * here (`api/server.js#handleAgent`), where `localhost` is this container, while a person
 * writing `localhost` almost always means their own machine, as it would mean in a browser.
 *
 * It is a value and not a constant because the name differs by runtime: `host.docker.internal`
 * on Docker Desktop, the bridge gateway on Linux, your own domain on a remote host.
 */
export function hostGateway(value = process.env.BLACKBOARD_HOST_GATEWAY) {
  return String(value ?? '').trim();
}

/**
 * Point a loopback agent URL at the host, when the environment names the host.
 *
 * Returns `{ url, rewritten }` rather than a bare URL, and the flag is load-bearing: turning
 * `localhost` into a network name is what changes "loopback, so a credential is safe" into "a
 * real hop", so the caller must still refuse a token on the result (§12). Silently satisfying
 * the rule by handing it a URL that no longer *looks* local is precisely the failure it exists
 * to prevent.
 *
 * Scheme, port and path are kept: only the host is remapped.
 */
export function resolveAgentTarget(target, gateway = hostGateway()) {
  if (!gateway || !isLoopbackHost(target.hostname)) return { url: target, rewritten: false };
  const url = new URL(target.href);
  url.hostname = gateway;
  return { url, rewritten: true };
}

/**
 * Proxy one agent turn. A Bubble carries `config.agentUri`; the view POSTs the
 * whole Bubble there every `config.pollMs` and merges what comes back. Proxying
 * keeps a remote or cross-origin agent reachable without the agent implementing
 * CORS, and gives one place to time out a slow agent.
 *
 * The session header is **passed through**, not rewritten from the body. It is the one
 * thing an agent needs to route a request to the right session before reading the body,
 * so a proxy that dropped it would take the choice away — and a proxy that invented its
 * own value would be answering about a different session than the one asked.
 *
 * **The credential is attached here, not by the view.** A token entered on the Bubble's agent
 * card is kept by `api/agent-tokens.js`, keyed by the Bubble's `id`, and read back only on
 * this hop. That is the only arrangement in which it never enters the document: not into
 * `GET /api/board`, not into the autosave on disk, and — because the request body is the
 * nudelblase the agent is handed — never into the very message the credential authenticates.
 * `PROTOCOL.md` §9 names the header this sends; §1.2 is why it cannot be a `config` key.
 */
export async function handleAgent(req, res) {
  if (req.method !== 'POST') {
    sendJson(res, 405, { error: 'method not allowed' });
    return;
  }
  const read = await readBody(req);
  if (!read.ok) {
    const headers = read.status === 413 ? { connection: 'close' } : {};
    sendJson(res, read.status, { error: read.error }, headers);
    return;
  }

  const { agentUrl, bubble } = read.value;
  let parsed;
  try {
    parsed = new URL(agentUrl);
  } catch {
    sendJson(res, 400, { error: 'agentUrl is not a valid URL' });
    return;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    sendJson(res, 400, { error: 'agentUrl must be http or https' });
    return;
  }

  // The request is made **in here**, so a loopback host in the URL means this container — while
  // the person who typed it, looking at a board in their own browser, meant their own machine.
  // `BLACKBOARD_HOST_GATEWAY` is how they say which one they meant (`api/server.js#hostGateway`),
  // and remapping changes `localhost` from "loopback, a token is safe" into "a real hop".
  const { url: target, rewritten } = resolveAgentTarget(parsed);

  // The credential for this Bubble. A token stored for this Bubble wins; otherwise the one
  // set once in the environment stands in (`api/agent-tokens.js#envAgentToken`), which is what
  // spares the user pasting the same token into every card. It comes from the store and the
  // environment, never the request, so the view cannot be the thing that decides to send it.
  const token = (await getToken(bubble?.id)) || envAgentToken();
  // Checked against the **resolved** target, not the one that arrived. The rewrite is exactly
  // how a loopback URL becomes a network hop, so testing the original would let it launder a
  // token out of the loopback exemption and straight onto the wire — the failure §12 names.
  //
  // The override is checked here and only here, in the one branch that would otherwise refuse:
  // it can excuse a token on an insecure hop and can do nothing else, which is what keeps it a
  // named exception to §12 rather than a switch that turns the rule off.
  if (token && !credentialSafeFor(target) && !insecureAgentAuthAllowed()) {
    const detail = rewritten
      ? 'the host gateway remapped a loopback agent URL off this machine, so the hop is no longer local'
      : 'use https, or a loopback address, for a Bubble whose token is set';
    sendJson(res, 400, {
      error: 'refusing to send a credential over an insecure agent URL',
      detail: `${detail} — or set BLACKBOARD_ALLOW_INSECURE_AGENT_AUTH=1 to override it in development`,
    });
    return;
  }
  if (token && !credentialSafeFor(target)) {
    // Reached only with the override on, and logged rather than silent: a credential crossing a
    // network in the clear is the one event in this file worth a line of its own in the log.
    console.warn(
      `[blackboard] sending an agent token over an insecure hop to ${target.host} — ` +
        'BLACKBOARD_ALLOW_INSECURE_AGENT_AUTH is on. Development only; do not deploy this.',
    );
  }
  try {
    const upstream = await fetch(target, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        // Forwarded as it arrived, when it arrived: absent stays absent, so a peer that
        // does not send one is not silently given a session it never asked for.
        ...(req.headers[SESSION_HEADER] ? { [SESSION_HEADER]: String(req.headers[SESSION_HEADER]) } : {}),
        // §9's bearer token, attached server-side. Falsy stays absent, so an agent with no
        // credential set is never handed an empty `Authorization` it might read as one.
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ bubble }),
      signal: AbortSignal.timeout(20_000),
    });
    const text = await upstream.text();
    res.writeHead(upstream.status, {
      'content-type': upstream.headers.get('content-type') ?? 'application/json',
      'content-length': Buffer.byteLength(text),
    });
    res.end(text);
  } catch (error) {
    sendJson(res, 502, { error: 'agent unreachable', detail: String(error.message ?? error) });
  }
}

/**
 * Serve the built view, falling back to the shell for any path it does not own.
 *
 * The root is a parameter rather than a constant so this can be proved against a
 * temporary directory: `dist/` is a build artifact and is not in the repository,
 * so a test that needed the real one could not run on a clean checkout.
 */
async function serveStatic(req, res, distDir) {
  const requested = new URL(req.url, 'http://localhost').pathname;
  const relative = normalize(decodeURIComponent(requested)).replace(/^(\.\.[/\\])+/, '');
  let filePath = join(distDir, relative);

  try {
    const info = await stat(filePath);
    if (info.isDirectory()) filePath = join(filePath, 'index.html');
  } catch {
    // Unknown path: this is a single-page app, so fall back to the shell.
    filePath = join(distDir, 'index.html');
  }

  try {
    const body = await readFile(filePath);
    res.writeHead(200, { 'content-type': MIME[extname(filePath)] ?? 'application/octet-stream' });
    res.end(body);
  } catch {
    sendJson(res, 404, { error: 'not built yet — run `npm run build` first' });
  }
}

/**
 * The asset channel's server side: store bytes, and serve them at a stable URI.
 *
 * `POST /api/content/<id>` writes the bytes; `GET /api/content/<id>` reads them
 * back. This is what makes a dropped file portable: it used to exist only inside
 * the tab that dropped it, so no agent could fetch it.
 */
async function handleContent(req, res, id) {
  if (req.method === 'POST' || req.method === 'PUT') {
    const read = await readRawBody(req, 32 * 1024 * 1024);
    if (!read.ok) {
      sendJson(res, read.status, { error: read.error }, read.status === 413 ? { connection: 'close' } : {});
      return;
    }
    try {
      const meta = await putContent(id, read.bytes, {
        mediaType: String(req.headers['content-type'] ?? ''),
        name: String(req.headers['x-content-name'] ?? ''),
      });
      sendJson(res, 201, { ok: true, uri: `/api/content/${id}`, ...meta });
    } catch (error) {
      const message = String(error.message ?? error);
      sendJson(res, message === 'content too large' ? 413 : 400, { error: message });
    }
    return;
  }

  if (req.method === 'GET' || req.method === 'HEAD') {
    const found = await getContent(id);
    if (!found) {
      sendJson(res, 404, { error: 'no content under that id' });
      return;
    }
    res.writeHead(200, {
      'content-type': found.meta.mediaType || 'application/octet-stream',
      'content-length': found.bytes.length,
    });
    res.end(req.method === 'HEAD' ? undefined : found.bytes);
    return;
  }

  sendJson(res, 405, { error: 'method not allowed' });
}

/**
 * The mock agent's route prefix, served by this same process.
 *
 * The board reaches an agent over HTTP and merges what comes back, so a demo agent only
 * has to be *an agent* — and the cheapest honest place for one is the server the board is
 * already talking to. It is reached through the ordinary proxy like any other agent, so
 * nothing in the view knows it is a mock: the Bubble carries a real `config.agentUri` and
 * the polling loop is unchanged. `docs/agent/mock-agent/behaviour.md` is the contract.
 */
const mock = createMockRouter();

/**
 * How this server is configured, for a view that has to know before it can act.
 *
 * The server owns the mock switch, because the server is what actually mounts the mock
 * routes: a view that decided for itself could assign a mock path on a server that
 * refuses to serve it, and the Bubble would sit answering nothing. So the fact is
 * published here, once, and read by the view — rather than the same variable parsed twice
 * in two places and left to drift.
 */
function handleConfig(req, res, { mocks, agentUrl }) {
  if (req.method !== 'GET') {
    sendJson(res, 405, { error: 'method not allowed' });
    return;
  }
  // The token is published as a **boolean**, never its value: the card needs to draw "env"
  // against a Bubble the environment token covers, and handing the secret to the view would
  // undo the whole arrangement that keeps it out of the page (`api/agent-tokens.js`).
  //
  // The host gateway is published for a different reason: the view draws a warning beside a
  // loopback agent URL, because from in here `localhost` is this container and not the machine
  // the person typing it means (`api/server.js#hostGateway`). It is a hostname, not a secret.
  sendJson(res, 200, {
    mocks,
    agentUrl,
    agentToken: envAgentToken() !== '',
    hostGateway: hostGateway(),
    // Published so the board can draw a standing warning while it is on. A dev hatch nobody
    // can see is a dev hatch that ships — see `api/server.js#insecureAgentAuthAllowed`.
    insecureAgentAuth: insecureAgentAuthAllowed(),
    transport: agentTransport(),
  });
}

/**
 * The credential routes, so the card can set a token without the document ever holding one.
 *
 * `GET` returns the ids that *have* a token and never a token itself: the view needs to draw
 * "set" beside a Bubble, and a route that returned the secrets would hand them to anything
 * that can load the board — which is exactly what `api/agent-tokens.js` exists to prevent.
 * `PUT` writes one for a Bubble; a blank value clears it. The token is written straight to
 * the store, so it lives on disk beside the board and in no request body the agent sees.
 */
export async function handleAgentTokens(req, res, id) {
  if (!id) {
    if (req.method !== 'GET') {
      sendJson(res, 405, { error: 'method not allowed' });
      return;
    }
    // In direct mode the page makes the agent request, so it must hold the credential — there
    // is nowhere else for the `Authorization` header to come from. `values: true` is that read,
    // and it is deliberately conditional rather than a change to the default: in proxy mode the
    // server spends the token and the page still never sees one.
    const values = agentTransport() === 'direct' && new URL(req.url, 'http://localhost').searchParams.get('values') === 'true';
    if (!values) {
      sendJson(res, 200, { ids: await listTokenIds() });
      return;
    }
    const tokens = {};
    for (const tokenId of await listTokenIds()) tokens[tokenId] = await getToken(tokenId);
    // A board-wide token has no Bubble id to be keyed by, and the page needs it for the same
    // reason it needs the per-Bubble ones. Named under a key an id can never be, since ids are
    // `[A-Za-z0-9_-]` (`api/agent-tokens.js#isAgentId`) and this contains a dot.
    const boardWide = envAgentToken();
    if (boardWide) tokens['env'] = boardWide;
    sendJson(res, 200, { ids: await listTokenIds(), tokens });
    return;
  }

  if (req.method !== 'PUT' && req.method !== 'DELETE') {
    sendJson(res, 405, { error: 'method not allowed' });
    return;
  }
  if (!isAgentId(id)) {
    sendJson(res, 400, { error: 'invalid bubble id' });
    return;
  }

  try {
    if (req.method === 'DELETE') {
      await setToken(id, '');
      sendJson(res, 200, { id, has: false });
      return;
    }
    const read = await readBody(req, 8 * 1024);
    if (!read.ok) {
      sendJson(res, read.status, { error: read.error });
      return;
    }
    // The token travels in its own body, not in the board document, and the answer says
    // only whether one is now set — never echoing the secret back.
    const stored = await setToken(id, read.value?.token);
    sendJson(res, 200, stored);
  } catch (error) {
    sendJson(res, 400, { error: String(error.message ?? error) });
  }
}

export function createBlackboardServer({
  distDir = DEFAULT_DIST,
  mocks = mocksEnabled(),
  agentUrl = agentUrlDefault(),
} = {}) {
  return createServer(async (req, res) => {
    try {
      const path = new URL(req.url, 'http://localhost').pathname;
      if (path === '/api/board') return await handleBoard(req, res);
      if (path === '/api/agent') return await handleAgent(req, res);
      if (path === '/api/config') return handleConfig(req, res, { mocks, agentUrl });
      // `/api/agent-token` lists the ids that have a token; `/api/agent-token/<id>` sets or
      // clears one. A separate path from `/api/agent` so the credential and the poll never
      // confuse each other, and so the list can be read without guessing an id.
      if (path === '/api/agent-token') return await handleAgentTokens(req, res, null);
      const token = /^\/api\/agent-token\/([^/]+)$/.exec(path);
      if (token) return await handleAgentTokens(req, res, decodeURIComponent(token[1]));
      const content = /^\/api\/content\/([^/]+)$/.exec(path);
      if (content) return await handleContent(req, res, decodeURIComponent(content[1]));
      // The mock's two routes — its agent and the assets it serves — sit under `/api/mock/`,
      // which is also what the dev proxy forwards wholesale, so a Bubble assigned a path
      // reaches it in dev and in the built board through the same address. With the demo
      // switched off these are not mounted at all, so a request for one falls through to the
      // unknown-endpoint answer below rather than being quietly served.
      if (mocks && matchMockRoute(path)) return await mock(req, res);
      if (path.startsWith('/api/')) return sendJson(res, 404, { error: 'unknown endpoint' });
      return await serveStatic(req, res, distDir);
    } catch (error) {
      sendJson(res, 500, { error: 'internal error', detail: String(error.message ?? error) });
    }
  });
}

const isMain = process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop());
if (isMain) {
  if (insecureAgentAuthAllowed()) {
    // Said first and at length, because it is the one setting here that weakens a guarantee
    // rather than changing a behaviour. A warning that scrolls past on start is the least this
    // can do; `GET /api/config` and the HUD carry it for as long as the server runs.
    console.warn(
      '\n' +
        '  ⚠  BLACKBOARD_ALLOW_INSECURE_AGENT_AUTH is on.\n' +
        '     Agent tokens will be sent over plaintext http to non-loopback hosts —\n' +
        '     PROTOCOL.md §12 forbids exactly this. Use it for development only.\n',
    );
  }
  createBlackboardServer().listen(PORT, () => {
    console.log(`blackboard server on http://localhost:${PORT}`);
  });
}
