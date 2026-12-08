/**
 * The mock agent: a scripted path, served as if it were a real one.
 *
 * The board talks to its agents over one route — POST a nudelblase, get a patch or a
 * `204` back (`nudelblase/nudelblase-agent/SKILL.md`) — and this is that route, answered from a
 * catalogue instead of from a model. Nothing about it is special-cased in the board: the
 * Bubble carries an ordinary `config.agentUri`, the view polls it on the ordinary
 * schedule, and the replies are merged by the ordinary rules. A mock that needed the
 * board to know it was a mock would be a worse demo, because it would prove nothing.
 *
 * ## The three beats, and why the timing is the demo
 *
 * The shape is the one the reference agents already use — an acknowledgement, then a
 * result with an asset (`examples/agent.js`) — stretched over the polling loop:
 *
 *   1. nothing has been asked yet          → *think*, then the opening and a sample asset;
 *   2. the user's word is the newest       → *think*, then the acknowledgement line;
 *   3. the acknowledgement is the newest   → *think*, then the result and its asset;
 *   4. the result is the newest            → `204`, nothing to add.
 *
 * The opening is why a Bubble is never a blank circle waiting for the user to guess what it
 * wants: a Bubble born attached to a path says so within a couple of seconds, in its own
 * voice, and hangs the sample it just described. It is turn `0`, so it can never be
 * mistaken for an answer to a question nobody asked (`app/src/board/mockPaths.ts#MOCK_PATHS`).
 *
 * The pauses are what make it read as an agent rather than an echo. The board shows a
 * Bubble as working for as long as its request is open
 * (`app/src/board/useAgentPolling.ts`), so a reply that arrived instantly would never be
 * *seen* to think — the path's own `thinkMs` is served here as a real delay, and the
 * answer beat is half of it because work that is nearly done reads as almost finished.
 *
 * ## Why there is no state
 *
 * The agent holds nothing between polls and does not need to: which beat to answer is
 * decided from the conversation in the nudelblase it was handed, which is exactly how the
 * skill says an agent should behave ("an agent holds no state about the board"). That is
 * what makes the replies idempotent for free — the same question produces the same two
 * lines, so a repeated poll is merged as a repeat
 * (`nudelblase/exchange.ts#mergeMessages`) rather than growing the conversation.
 *
 * ## Why it parses its own request body
 *
 * So it can be mounted anywhere — the blackboard server, or a bare `http.Server` in a
 * test — without importing the server's transport helpers. A peer that can only run
 * inside one host is not a peer. The handling of an oversized body is the same as
 * `api/server.js#readBody`, and for the same reason: the body is consumed rather than
 * abandoned, so the client's request finishes and reads the refusal instead of hanging.
 */
import { validateReply } from '../nudelblase/validate.ts';
import {
  MOCK_AGENT_PREFIX,
  MOCK_ASSET_PREFIX,
  mockAssetUri,
  mockOpeningAssetUri,
  mockPathFor,
  openingTextFor,
  renderTemplate,
} from '../app/src/board/mockPaths.ts';
import { mockAssetMediaType, renderMockAsset } from './mock-assets.js';

/** "The agent has nothing to add", which the protocol spells as a 204. */
const NO_CHANGE = 204;
/** What the protocol says a patch is answered with. */
const OK = 200;

/** Wait, for real. Injected as a parameter so a test can decline to. */
const realSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Which of the mock's two routes a pathname names, or `null` when it names neither. */
export function matchMockRoute(pathname) {
  const path = String(pathname ?? '');

  if (path.startsWith(MOCK_AGENT_PREFIX)) {
    const id = path.slice(MOCK_AGENT_PREFIX.length).split('/')[0];
    return id ? { kind: 'agent', pathId: decodeURIComponent(id) } : null;
  }

  if (path.startsWith(MOCK_ASSET_PREFIX)) {
    const parts = path.slice(MOCK_ASSET_PREFIX.length).split('/').filter(Boolean);
    if (parts.length < 2) return null;
    return {
      kind: 'asset',
      pathId: decodeURIComponent(parts[0]),
      slug: parts.slice(1).map(decodeURIComponent).join('/'),
    };
  }

  return null;
}

/**
 * Where this Bubble is in the path's script, read from the conversation it arrived with.
 *
 * `beat` is `0` when there is nothing to answer — nothing has been asked, or both lines
 * are already there. An agent that answered on every tick would talk to itself forever,
 * so "the newest word must be the user's" is the rule, and the extra beats follow from it.
 *
 * `turn` counts the user messages so far, so a second question is a second turn: its
 * asset is a new URI rather than an update to the first one's, which is what keeps two
 * answers to two questions from landing on top of each other.
 *
 * **Which beat is next is read from what the transcript already holds**, and deliberately
 * not from a count of the agent's lines. The holder's merge dedupes agent messages by
 * role *and text* (`nudelblase/exchange.ts#mergeMessages`), so a user who asks the same
 * question twice has the second acknowledgement folded into the first: a count would read
 * "no acknowledgement yet" forever and the Bubble would sit working for good. Asking the
 * transcript two direct questions instead — is this turn's asset here, has this turn's
 * acknowledgement been said — gives an answer the merge cannot lose, because a replay of
 * an already-present line is precisely the case the merge makes a no-op of.
 */
export function beatFor(path, bubble) {
  const messages = Array.isArray(bubble?.conversation?.messages) ? bubble.conversation.messages : [];
  const asked = messages.findLastIndex((message) => message?.role === 'user');

  // Nothing asked yet: introduce the path, once. The opening asset is the marker that it
  // has already happened, so this beat is taken exactly once and every later poll is quiet.
  if (asked === -1) {
    const assets = Array.isArray(bubble?.assets) ? bubble.assets : [];
    const opened = assets.some((asset) => asset?.uri === mockOpeningAssetUri(path));
    return { beat: opened ? 0 : 3, said: '', turn: 0 };
  }

  const said = String(messages[asked]?.text ?? '');
  const turn = messages.slice(0, asked + 1).filter((message) => message?.role === 'user').length;

  // The result has landed: the turn is answered, whatever the transcript looks like.
  const uri = assetUriFor(path, { said, turn });
  const assets = Array.isArray(bubble?.assets) ? bubble.assets : [];
  if (assets.some((asset) => asset?.uri === uri)) return { beat: 0, said, turn };

  const saidAlready = messages.some(
    (message) => message?.role === 'agent' && message?.text === ackTextFor(path, { said, turn }),
  );
  return { beat: saidAlready ? 2 : 1, said, turn };
}

/**
 * The URI this turn's asset will be served at.
 *
 * One function rather than three call sites, because the beat is decided by looking for
 * this exact URI in the Bubble's assets and the reply is decided by handing it over: a
 * beat that looked for one URI and answered with another would loop for ever.
 */
export function assetUriFor(path, { said, turn }) {
  return mockAssetUri(path, { turn, said });
}

/** The acknowledgement line for a turn, exactly as the reply will word it. */
export function ackTextFor(path, { said, turn }) {
  return renderTemplate(path.ack, { said, turn });
}

/** The closing line for a turn, exactly as the reply will word it. */
export function answerTextFor(path, { said, turn }) {
  return renderTemplate(path.answer, { said, turn, asset: path.asset.label });
}

/**
 * The reply for one beat, with no waiting — the whole exchange as a function of its inputs.
 *
 * The reply is validated before it is returned, because the skill makes that the agent's
 * job and because the holder merges leniently: a malformed patch is dropped silently, so
 * a typo in a path's `asset` would show up as a Bubble that quietly never gets its chart.
 * Here it comes back as a `500` naming the field. A catalogue defect must be loud.
 */
export function exchange(path, { beat, said, turn }) {
  if (beat !== 1 && beat !== 2 && beat !== 3) return { status: NO_CHANGE };

  // The opening hangs its sample under the same asset shape as any answer, from the same
  // figure or document — it is a real asset at a real URI, just at turn 0.
  if (beat === 3) {
    const openingAsset = {
      id: `mock_${path.id}_opening_asset`,
      uri: mockOpeningAssetUri(path),
      label: path.asset.label,
      kind: path.asset.kind,
      source: 'agent',
      note: 'the sample this path opens with, before you have asked anything',
      mediaType: mockAssetMediaType(path),
      ...(path.asset.scale ? { scale: path.asset.scale } : {}),
    };
    const intro = {
      conversation: {
        messages: [
          { id: `mock_${path.id}_opening`, role: 'agent', text: openingTextFor(path) },
        ],
      },
      assets: [openingAsset],
    };
    const verdict = validateReply(intro);
    if (!verdict.ok) {
      const detail = verdict.issues
        .filter((issue) => issue.severity === 'error')
        .map((issue) => `${issue.path || '<root>'}: ${issue.message}`)
        .join('; ');
      return { status: 500, body: { error: `mock path "${path.id}" produces a non-conforming opening`, detail } };
    }
    return { status: OK, body: intro };
  }

  const asset = {
    id: `mock_${path.id}_t${turn}_asset`,
    uri: assetUriFor(path, { said, turn }),
    label: path.asset.label,
    kind: path.asset.kind,
    source: 'agent',
    note: path.asset.note,
    mediaType: mockAssetMediaType(path),
    ...(path.asset.scale ? { scale: path.asset.scale } : {}),
  };

  const text =
    beat === 1 ? ackTextFor(path, { said, turn }) : answerTextFor(path, { said, turn });

  const body = {
    conversation: {
      messages: [
        {
          id: `mock_${path.id}_t${turn}_${beat === 1 ? 'ack' : 'answer'}`,
          role: 'agent',
          text,
        },
      ],
    },
    // The asset is hung on the *result* beat and not on the acknowledgement, so a Bubble
    // briefly shows the agent working before anything appears on its ring.
    ...(beat === 2 ? { assets: [asset] } : {}),
  };

  const verdict = validateReply(body);
  if (!verdict.ok) {
    const detail = verdict.issues
      .filter((issue) => issue.severity === 'error')
      .map((issue) => `${issue.path || '<root>'}: ${issue.message}`)
      .join('; ');
    return { status: 500, body: { error: `mock path "${path.id}" produces a non-conforming reply`, detail } };
  }

  return { status: OK, body };
}

/** The reply this Bubble is owed right now, without serving any pause. */
export function replyFor(path, bubble) {
  return exchange(path, beatFor(path, bubble));
}

/**
 * The reply, paced by the path's own thinking time.
 *
 * `sleep` is a parameter so a test can drive the whole exchange without waiting out the
 * deliberate pause — the clock is the demo, and a test that waited for it would be a
 * slow test proving the wrong thing.
 */
export async function answerMock(path, bubble, { sleep = realSleep } = {}) {
  const beat = beatFor(path, bubble);
  if (beat.beat === 0) return { status: NO_CHANGE };

  // The opening thinks too, so a Bubble added to the board is seen working before it
  // speaks — the same reason every other beat pauses (`path.thinkMs`).
  if (beat.beat === 3) {
    await sleep(path.thinkMs);
    return exchange(path, beat);
  }

  await sleep(beat.beat === 1 ? path.thinkMs : Math.round(path.thinkMs / 2));
  return exchange(path, beat);
}

/** Read a JSON body, consuming it even when it is refused — see the note at the top. */
async function readJsonBody(req, limit = 1024 * 1024) {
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

function send(res, status, body, headers = {}) {
  // A 204 carries no body and must not claim a length for one.
  if (body === undefined) {
    res.writeHead(status, headers).end();
    return;
  }
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    ...headers,
  });
  res.end(payload);
}

/**
 * The mock's HTTP half, as a router a host can mount and drop.
 *
 * A factory rather than a bare handler so the host can hand it its own `sleep` — and so
 * a test can mount the very same router on a bare server and drive a whole path through
 * real HTTP, which is how the exchange is proved.
 */
export function createMockRouter({ sleep = realSleep } = {}) {
  return async function handleMock(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const route = matchMockRoute(url.pathname);
    if (!route) {
      send(res, 404, { error: 'not a mock route' });
      return;
    }

    const path = mockPathFor(route.pathId);
    if (!path) {
      // The URI named a path this catalogue does not have. Answering something plausible
      // would hide a stale board or a typo behind a Bubble that looks like it works.
      send(res, 404, { error: `no mock path "${route.pathId}"` });
      return;
    }

    if (route.kind === 'asset') {
      await serveAsset(req, res, path, url);
      return;
    }

    if (req.method !== 'POST') {
      send(res, 405, { error: 'POST a bubble to this route' });
      return;
    }

    const read = await readJsonBody(req);
    if (!read.ok) {
      send(res, read.status, { error: read.error }, read.status === 413 ? { connection: 'close' } : {});
      return;
    }

      const answered = await answerMock(path, unwrapNudelblase(read.value), { sleep });
    send(res, answered.status, answered.body);
  };
}

/**
 * The body a peer sent, as the nudelblase itself.
 *
 * §3.1 says the body **is** the whole nudelblase, and direct transport sends exactly that. The
 * proxy, though, wraps it as `{ agentUrl, bubble }`, because the server has to be told which URL
 * to forward to. Both arrive here, so this accepts both: a mock that only understood the
 * proxy's envelope would stop answering the moment the board switched to the transport the
 * protocol actually describes.
 */
function unwrapNudelblase(body) {
  if (body && typeof body === 'object' && body.bubble) return body.bubble;
  return body;
}

/**
 * The asset channel's other end: the bytes this path named in its reply.
 *
 * An asset *is* its URI, and whoever names one serves it, so this route is the mock
 * holding up its side of the protocol rather than a convenience. The turn and the words
 * arrive as query parameters because a URI is the only thing that travels here — the
 * route is asked for an address, not handed a session (see
 * `app/src/board/mockPaths.ts#mockAssetUri`).
 */
async function serveAsset(req, res, path, url) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    send(res, 405, { error: 'method not allowed' });
    return;
  }

  const turn = Number(url.searchParams.get('t') ?? 1) || 1;
  const said = url.searchParams.get('q') ?? '';
  const asset = renderMockAsset(path, { turn, said });
  const body = Buffer.from(asset.body, 'utf8');

  res.writeHead(200, {
    'content-type': asset.mediaType,
    'content-length': body.length,
    // A redraw is a function of the message, so caching it is safe — but the *demo* is
    // the point, and a stale chart after a re-ask would look like a broken agent.
    'cache-control': 'no-store',
  });
  res.end(req.method === 'HEAD' ? undefined : body);
}
