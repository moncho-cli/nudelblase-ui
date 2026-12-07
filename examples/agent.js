/**
 * A reference blackboard agent.
 *
 * The contract is one route: POST a Bubble, answer with a partial Bubble. That
 * is the whole integration — the board pings every `config.pollMs` and merges
 * the reply, so an agent may be a tiny local script like this one or a service
 * on another host. Nothing here is imported by the app; it exists so the
 * polling loop can be exercised by hand and copied as a starting point.
 *
 *   node examples/agent.js            # listens on :9001
 *   node examples/agent.js 8123       # or a port of your choosing
 *
 * Then set a Bubble's `config.agentUri` to http://localhost:9001/ and say something.
 *
 * What it does, deliberately slowly: on the first ping it answers "working on
 * it", and on a later ping it answers "added such and such" together with an
 * asset URL. That two-beat rhythm is what the board is designed around.
 */
import { createServer } from 'node:http';

const PORT = Number(process.argv[2] ?? 9001);

/** Bubbles we have already greeted, so the second answer can differ. */
const seen = new Map();

/** A tiny deterministic SVG, served straight from memory as a stand-in asset. */
function chartSvg(label) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="240" height="160">
  <rect width="240" height="160" rx="12" fill="#1b1d24"/>
  <text x="16" y="30" fill="#6f8cff" font-family="sans-serif" font-size="13">${label}</text>
  <polyline points="18,130 60,96 100,110 140,64 180,78 222,36"
            fill="none" stroke="#4fd1c5" stroke-width="3"/>
</svg>`;
}

function message(text) {
  return { id: `m_${Math.random().toString(36).slice(2, 8)}`, role: 'agent', text };
}

function answerFor(bubble) {
  const count = seen.get(bubble.id) ?? 0;
  seen.set(bubble.id, count + 1);

  if (count === 0) {
    return { conversation: { messages: [message('working on it')] } };
  }

  return {
    conversation: { messages: [message('added such and such')] },
    assets: [
      {
        uri: `http://localhost:${PORT}/chart.svg`,
        label: 'chart.svg',
        source: 'agent',
        note: 'rendered from your last message',
      },
    ],
  };
}

const server = createServer(async (req, res) => {
  if (req.method === 'GET' && req.url === '/chart.svg') {
    const body = chartSvg('revenue');
    res.writeHead(200, { 'content-type': 'image/svg+xml', 'content-length': Buffer.byteLength(body) });
    res.end(body);
    return;
  }

  if (req.method !== 'POST') {
    res.writeHead(405, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'POST a Bubble to this route' }));
    return;
  }

  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);

  let bubble;
  try {
    // §3.1: the body is the whole nudelblase, and direct transport sends exactly that. The
    // board's own proxy wraps it as `{ agentUrl, bubble }` because the server has to be told
    // where to forward, so both shapes arrive here and this agent answers either.
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    bubble = body?.bubble ?? body;
  } catch {
    res.writeHead(400, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'expected a nudelblase' }));
    return;
  }

  // Only answer when there is something to answer: an agent that replies on
  // every tick grows the conversation without limit.
  const last = bubble?.conversation?.messages?.at(-1);
  if (last?.role !== 'user') {
    res.writeHead(204).end();
    return;
  }

  const reply = answerFor(bubble);
  const body = JSON.stringify(reply);
  res.writeHead(200, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) });
  res.end(body);
});

server.listen(PORT, () => {
  console.log(`reference agent on http://localhost:${PORT}/`);
});
