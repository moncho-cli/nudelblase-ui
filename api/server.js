import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, resolve } from 'node:path';

import { readBoard, writeBoard } from './board-store.js';
import { getContent, putContent } from './content-store.js';
import { createMockRouter, matchMockRoute } from './mock-agent.js';

const PORT = Number(process.env.PORT ?? 34001);
const DEFAULT_DIST = resolve(process.cwd(), 'dist');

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
 * Proxy one agent turn. A Bubble carries `config.agentUrl`; the view POSTs the
 * whole Bubble there every `config.pollMs` and merges what comes back. Proxying
 * keeps a remote or cross-origin agent reachable without the agent implementing
 * CORS, and gives one place to time out a slow agent.
 */
async function handleAgent(req, res) {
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
  let target;
  try {
    target = new URL(agentUrl);
  } catch {
    sendJson(res, 400, { error: 'agentUrl is not a valid URL' });
    return;
  }
  if (target.protocol !== 'http:' && target.protocol !== 'https:') {
    sendJson(res, 400, { error: 'agentUrl must be http or https' });
    return;
  }

  try {
    const upstream = await fetch(target, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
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

export function createBlackboardServer({ distDir = DEFAULT_DIST } = {}) {
  return createServer(async (req, res) => {
    try {
      const path = new URL(req.url, 'http://localhost').pathname;
      if (path === '/api/board') return await handleBoard(req, res);
      if (path === '/api/agent') return await handleAgent(req, res);
      const content = /^\/api\/content\/([^/]+)$/.exec(path);
      if (content) return await handleContent(req, res, decodeURIComponent(content[1]));
      // The mock's two routes — its agent and the assets it serves — sit under `/api/mock/`,
      // which is also what the dev proxy forwards wholesale, so a Bubble assigned a path
      // reaches it in dev and in the built board through the same address.
      if (matchMockRoute(path)) return await mock(req, res);
      if (path.startsWith('/api/')) return sendJson(res, 404, { error: 'unknown endpoint' });
      return await serveStatic(req, res, distDir);
    } catch (error) {
      sendJson(res, 500, { error: 'internal error', detail: String(error.message ?? error) });
    }
  });
}

const isMain = process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop());
if (isMain) {
  createBlackboardServer().listen(PORT, () => {
    console.log(`blackboard server on http://localhost:${PORT}`);
  });
}
