/**
 * A complete nudelblase agent, built from `SKILL.md` and nothing else.
 *
 * This is the skill's reference implementation and its conformance subject: if it
 * can be written in this file, with no dependency and no build step, the skill is
 * sufficient to attach an agent to a board.
 *
 *   node nudelblase/nudelblase-agent/runner.ts          # listens on :9101
 *   node nudelblase/nudelblase-agent/runner.ts 8123     # or a port of your choosing
 *
 * Then set a nudelblase's `config.agentUri` to http://localhost:9101/.
 *
 * The three rules the skill states are the three things done here: answer with a
 * patch (`answer`), never speak twice about the same thing (the `last.role` check,
 * plus the holder's idempotent merge), and check the patch before it leaves
 * (`validateReply`).
 */
import { createServer, type Server, type ServerResponse } from 'node:http';

import { replyAsset, replyMessage, type ReplyPatch } from '../exchange.ts';
import type { Nudelblase } from '../model.ts';
import { assertValid, validateReply } from '../validate.ts';

/**
 * Decide what to answer. Return `null` for "nothing to add", which is sent as `204`.
 *
 * Replace this with real work. The shape to keep is the one below: look at what the
 * user last said, and answer only when the last word was theirs — an agent that
 * replies to its own note would talk to itself forever.
 */
export function answer(nudelblase: Nudelblase): ReplyPatch | null {
  const last = nudelblase.conversation.messages.at(-1);
  if (last?.role !== 'user') return null;

  const said = last.text.trim();
  return {
    conversation: { messages: [replyMessage(`working on: ${said || 'it'}`)] },
    // An asset is a URI you serve yourself. This one is served by the route below.
    assets: [replyAsset('/skill/echo.svg', 'drawn from your last message')],
  };
}

/** The stand-in asset the default `answer` attaches, served from memory. */
const ECHO_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="240" height="160">
  <rect width="240" height="160" rx="12" fill="#1b1d24"/>
  <text x="16" y="30" fill="#6f8cff" font-family="sans-serif" font-size="13">echo</text>
  <polyline points="18,130 60,96 100,110 140,64 180,78 222,36"
            fill="none" stroke="#4fd1c5" stroke-width="3"/>
</svg>`;

async function readBody(req: AsyncIterable<Uint8Array>): Promise<string> {
  const chunks: Uint8Array[] = [];
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

function send(res: ServerResponse, status: number, body?: string, type = 'application/json'): void {
  if (body === undefined) {
    res.writeHead(status).end();
    return;
  }
  res.writeHead(status, { 'content-type': type, 'content-length': Buffer.byteLength(body) });
  res.end(body);
}

/**
 * The exchange, as one function of the body.
 *
 * Separate from the socket so it can be proven without a port: it is the whole
 * protocol in four steps — read, decide, validate, answer.
 */
export async function handle(body: string): Promise<{ status: number; body?: string }> {
  let bubble: Nudelblase;
  try {
    bubble = JSON.parse(body).bubble;
  } catch {
    return { status: 400, body: JSON.stringify({ error: 'expected { bubble }' }) };
  }

  const patch = answer(bubble);
  if (!patch) return { status: 204 };

  // The skill's third rule: a malformed reply is dropped silently by the holder, so
  // checking here is the only place the defect can be caught.
  assertValid(validateReply(patch));

  return { status: 200, body: JSON.stringify(patch) };
}

/** The agent as a server, so a caller can drive it directly instead of guessing a port. */
export function createAgentServer(): Server {
  return createServer(async (req, res) => {
    if (req.method === 'GET' && req.url === '/skill/echo.svg') {
      send(res, 200, ECHO_SVG, 'image/svg+xml');
      return;
    }
    if (req.method !== 'POST') {
      send(res, 405, JSON.stringify({ error: 'POST a bubble to this route' }));
      return;
    }
    const answered = await handle(await readBody(req));
    send(res, answered.status, answered.body);
  });
}

const invokedDirectly = process.argv[1] && import.meta.url === `file://${process.argv[1]}`;
if (invokedDirectly) {
  const port = Number(process.argv[2] ?? 9101);
  createAgentServer().listen(port, () => {
    console.log(`nudelblase agent on http://localhost:${port}/`);
  });
}
