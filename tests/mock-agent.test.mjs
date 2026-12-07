/**
 * The mock demo, proved end to end.
 *
 * The board is meant to be a demo of the *protocol*, and the mock paths are what make it
 * one without a model or a key: a Bubble is born pointed at a scripted agent, and that
 * agent answers the way a served one would — a beat of thinking, an acknowledgement, then
 * a result with an asset on the ring. This file drives that through real HTTP rather than
 * through a stub, because every part of the demo *is* the wire: the beats are decided from
 * the conversation that arrives, the asset is a URI the agent must serve itself, and the
 * assignment is just an ordinary `config.agentUri`.
 *
 * Three things it deliberately does not do: it never waits out a path's real `thinkMs`
 * (the clock is the demo, and `sleep` is injectable for exactly this), it never binds a
 * fixed port, and it never asserts on the exact shape of a drawing it only cares differs.
 */
import { strict as assert } from 'node:assert';
import { createServer } from 'node:http';
import { after, describe, it } from 'node:test';

import { pingsForDue, runDuePings } from '../app/src/board/agentLoop.ts';

import { createBlackboardServer, mocksEnabled } from '../api/server.js';
import {
  answerMock,
  assetUriFor,
  beatFor,
  createMockRouter,
  exchange,
  matchMockRoute,
} from '../api/mock-agent.js';
import { mockAssetMediaType, renderDocument, renderFigure, renderMockAsset } from '../api/mock-assets.js';
import { createBubble } from '../app/src/board/factory.ts';
import { mergeAgentReply, pingAgent } from '../app/src/board/merge.ts';
import {
  MOCK_AGENT_PREFIX,
  MOCK_ASSET_PREFIX,
  MOCK_PATHS,
  brief,
  mockAgentUri,
  mockAssetUri,
    mockBubbleInput,
    mockOpeningAssetUri,
    mockPathFor,
    mockPathForAgentUri,
    openingTextFor,
  pathIdFromAgentUri,
  pickMockPath,
  renderTemplate,
  seedFrom,
} from '../app/src/board/mockPaths.ts';
import { mergeReply } from '../nudelblase/exchange.ts';
import { PROTOCOL_VERSION_STRING } from '../nudelblase/protocol.ts';
import { validateReply } from '../nudelblase/validate.ts';

/** A nudelblase as the board would send one to its agent. */
function sent(path, { messages = [], assets = [] } = {}) {
  return {
    id: 'bub_mocktest',
    version: PROTOCOL_VERSION_STRING,
    type: 'group',
    x: 0,
    y: 0,
    width: 320,
    height: 220,
    color: path.color,
    label: path.title,
    conversation: { messages },
    assets,
    config: { agentUri: mockAgentUri(path, 'http://127.0.0.1:1'), pollMs: 2500, autoPoll: true },
  };
}

/** A user line. Ids are passed in so two identical questions stay two messages. */
const user = (text, id = `msg_${text}`) => ({
  id,
  role: 'user',
  text,
  createdAt: '2024-01-01T00:00:00.000Z',
});

/** An agent line, as a merged reply would have left it. */
const agent = (text, id = `msg_${text}_a`) => ({
  id,
  role: 'agent',
  text,
  createdAt: '2024-01-01T00:00:01.000Z',
});

/** One exchange with no waiting, since the pause is not what these cases are about. */
const ask = (path, bubble) => exchange(path, beatFor(path, bubble));

/** Mount the mock's own router on a bare server, with time taken out of it. */
async function withMockServer(run) {
  const server = createServer(createMockRouter({ sleep: () => Promise.resolve() }));
  await new Promise((ready) => server.listen(0, ready));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    return await run(base);
  } finally {
    await new Promise((done) => server.close(done));
  }
}

const metrics = mockPathFor('metrics');
const review = mockPathFor('incident');

describe('mock paths: the catalogue', () => {
  it('offers ten paths, each with a unique id, a name and an accent', () => {
    assert.equal(MOCK_PATHS.length, 10, 'the demo is a spread of ten, not one script');
    assert.equal(new Set(MOCK_PATHS.map((path) => path.id)).size, 10, 'ids key the agent URI');
    for (const path of MOCK_PATHS) {
      assert.ok(path.title.length > 2, `${path.id} needs a name to show on the Bubble`);
      assert.match(path.color, /^#[0-9a-f]{6}$/i, `${path.id} needs a real tint`);
    }
  });

  it('names every path for what it produces, and says what that is', () => {
    // The label is the only affordance on a demo board, so a path with no name or no
    // blurb is a path a user cannot choose between.
    for (const path of MOCK_PATHS) {
      assert.ok(path.blurb.length > 10, `${path.id} needs a blurb worth reading`);
      assert.notEqual(path.blurb, path.title);
    }
    assert.equal(new Set(MOCK_PATHS.map((path) => path.title)).size, 10, 'names are how they differ');
  });

  it('gives every path a thinking time and two lines, so the pause is seen', () => {
    for (const path of MOCK_PATHS) {
        // The band is the demo: below it the thinking is over before it registers, and above
      // it a Bubble looks wedged rather than busy. The board shows "working" only while the
      // request is open, so a path that answered instantly would never be seen to think.
      assert.ok(
        path.thinkMs >= 2000 && path.thinkMs <= 3000,
        `${path.id} thinks for ${path.thinkMs}ms, outside the 2-3s a Bubble reads as working`,
      );
      assert.match(path.ack, /\{said\}/, `${path.id}'s acknowledgement must answer in the user's words`);
      assert.match(path.answer, /\{asset\}/, `${path.id}'s result must name what it hung`);
    }
  });

  it('produces a conforming reply for every path, at both beats', () => {
    for (const path of MOCK_PATHS) {
      const bubble = sent(path, { messages: [user('the deploy was slow')] });
      const first = ask(path, bubble);
      assert.equal(first.status, 200, `${path.id}: the acknowledgement is a patch`);
      assert.equal(validateReply(first.body).ok, true, `${path.id}: ${JSON.stringify(first.body)}`);
      assert.equal(first.body.assets, undefined, `${path.id}: nothing is hung until the result`);

      const second = ask(path, { ...bubble, conversation: { messages: [user('the deploy was slow'), agent(first.body.conversation.messages[0].text)] } });
      assert.equal(second.status, 200);
      assert.equal(validateReply(second.body).ok, true);
      assert.equal(second.body.assets.length, 1, `${path.id}: the result carries exactly one asset`);
    }
  });

  it('splits the catalogue across figures and documents, so both assets are exercised', () => {
    const kinds = new Set(MOCK_PATHS.map((path) => path.asset.kind));
    assert.deepEqual([...kinds].sort(), ['image', 'text'], 'a demo of charts alone shows half of an asset');

    for (const path of MOCK_PATHS) {
      const { asset } = path;
      assert.ok(asset.slug && asset.label && asset.note, `${path.id} needs a named, explained asset`);
      if (asset.kind === 'text') {
        // A document is only *read* at 2x or more, so a text asset that did not state a
        // scale would render as a three-letter glyph and say nothing.
        assert.ok((asset.scale ?? 1) >= 2, `${path.id} states no scale, so its document is unreadable`);
        assert.ok(asset.body.includes('{said}'), `${path.id}'s document must be about the question`);
      } else {
        assert.ok(asset.figure, `${path.id} is an image with nothing to draw`);
      }
    }
  });
});

describe('mock paths: the pure helpers', () => {
  it('picks a path from a random source, clamped to the list', () => {
    assert.equal(pickMockPath(() => 0), MOCK_PATHS[0]);
    assert.equal(pickMockPath(() => 0.999), MOCK_PATHS[MOCK_PATHS.length - 1]);
    // A source that hands back exactly 1, or a negative, must still land in the list.
    assert.equal(pickMockPath(() => 1), MOCK_PATHS[MOCK_PATHS.length - 1]);
    assert.equal(pickMockPath(() => -1), MOCK_PATHS[0]);
  });

  it('round-trips a path through its agent URI', () => {
    const uri = mockAgentUri(metrics, 'http://localhost:34001');
    assert.match(uri, /^http:\/\/localhost:34001\/api\/mock\/agent\/metrics$/);
    assert.equal(pathIdFromAgentUri(uri), 'metrics');
    assert.equal(mockPathForAgentUri(uri), metrics);
    // A trailing slash on the origin must not double up in the route.
    assert.match(mockAgentUri(metrics, 'http://localhost:34001/'), /\/api\/mock\/agent\/metrics$/);
  });

  it('reads a path out of an agent URI and nothing else out of any URL', () => {
    assert.equal(pathIdFromAgentUri('http://localhost:9000/agent'), null);
    assert.equal(mockPathForAgentUri('http://localhost:9000/agent'), undefined);
    assert.equal(pathIdFromAgentUri(''), null);
    assert.equal(MOCK_AGENT_PREFIX, '/api/mock/agent/');
  });

  it('makes one asset URI per turn and question, so a repeat is the same asset', () => {
    const once = mockAssetUri(metrics, { turn: 1, said: 'why is it slow' });
    assert.equal(mockAssetUri(metrics, { turn: 1, said: 'why is it slow' }), once, 'a repeat poll is the same asset');
    assert.notEqual(mockAssetUri(metrics, { turn: 2, said: 'why is it slow' }), once, 'a second turn is a second asset');
    assert.notEqual(mockAssetUri(metrics, { turn: 1, said: 'why is it fast' }), once, 'a second question redraws');
    // The words travel inside the URI, because the route is asked for an address and
    // nothing else — there is no session for them to arrive in.
    assert.match(once, /^\/api\/mock\/asset\/metrics\/throughput\.svg\?t=1&q=/);
  });

  it('shortens a long message rather than quoting a wall of it', () => {
    assert.equal(brief('   '), 'that');
    assert.equal(brief('short and sweet'), 'short and sweet');
    const long = brief('x'.repeat(400));
    assert.ok(long.length <= 64, 'the brief must fit inside a sentence');
    assert.ok(long.endsWith('…'), 'and say that it was cut');
  });

  it('fills a template from the three placeholders it has, and no more', () => {
    assert.equal(renderTemplate('about “{said}” — see {asset}', { said: 'latency', asset: 'a.svg' }), 'about “latency” — see a.svg');
    assert.equal(renderTemplate('{said} {said} {turn}', { said: 'x', turn: 4 }), 'x x 4');
    // A typo for a placeholder is not a placeholder, and must stay visible rather than
    // being silently replaced with something plausible.
    assert.equal(renderTemplate('{sayd}', { said: 'x' }), '{sayd}');
  });

  it('seeds a picture from the message, so the same words redraw the same chart', () => {
    assert.equal(seedFrom('the deploy was slow'), seedFrom('the deploy was slow'));
    assert.notEqual(seedFrom('the deploy was slow'), seedFrom('the deploy was fast'));
    assert.ok(Number.isInteger(seedFrom('')) && seedFrom('') >= 0);
  });
});

describe('mock paths: a Bubble born attached to one', () => {
  it('names, tints and points a new Bubble at the path it was given', () => {
    const input = mockBubbleInput({ x: 12, y: -30 }, { origin: 'http://localhost:34001', path: metrics });
    assert.equal(input.x, 12);
    assert.equal(input.y, -30);
    assert.equal(input.title, metrics.title, 'the name is how the path is recognised');
    assert.equal(input.color, metrics.color);
    assert.equal(mockPathForAgentUri(input.config.agentUri), metrics);
    assert.equal(input.config.pollMs, 2500);
  });

  it('gives a new Bubble a path of its own when none was named', () => {
    const seen = new Set();
    for (let attempt = 0; attempt < 200; attempt += 1) {
      const input = mockBubbleInput({ x: 0, y: 0 }, { origin: 'http://localhost:34001' });
      assert.ok(mockPathForAgentUri(input.config.agentUri), 'every Bubble must point at a real path');
      seen.add(input.title);
    }
    assert.ok(seen.size > 1, 'the assignment must actually vary, or the board is ten of one Bubble');
  });

  it('leaves the position, identity and agent of a loaded board alone', () => {
    // Assignment is only for the moment a Bubble is added. A Bubble a peer saved carries
    // its own label and its own agent URI, and nothing here rewrites them.
    const bubble = createBubble({ x: 4, y: 9 });
    bubble.label = 'Hand written';
    bubble.config.agentUri = 'http://localhost:9000/agent';
    assert.equal(bubble.label, 'Hand written');
    assert.equal(mockPathForAgentUri(bubble.config.agentUri), undefined);
    assert.equal(pathIdFromAgentUri(bubble.config.agentUri), null);
  });
});

describe('mock agent: the beats', () => {
  it('opens before it is asked, then says nothing after it has answered', () => {
    // A Bubble is never a blank circle: the first thing a path does is introduce itself.
    assert.equal(beatFor(metrics, sent(metrics)).beat, 3, 'a fresh Bubble is owed an opening');
    // And only once: with the opening asset already on the ring, the next poll is quiet.
    assert.equal(
      beatFor(metrics, { ...sent(metrics), assets: [{ uri: mockOpeningAssetUri(metrics) }] }).beat,
      0,
      'the opening is said exactly once',
    );

    const asked = sent(metrics, { messages: [user('hi')] });
    const answered = {
      messages: [user('hi'), agent('done')],
      assets: [{ uri: assetUriFor(metrics, { said: 'hi', turn: 1 }) }],
    };
    assert.equal(
      beatFor(metrics, { ...asked, conversation: { messages: answered.messages }, assets: answered.assets }).beat,
      0,
      'once the turn is answered there is nothing to add',
    );
  });

  it('acknowledges first, then answers with an asset', () => {
    const first = ask(metrics, sent(metrics, { messages: [user('why is checkout slow?')] }));
    assert.equal(first.status, 200);
    assert.match(first.body.conversation.messages[0].text, /why is checkout slow\?/, 'the user is answered in their own words');
    assert.equal(first.body.conversation.messages[0].role, 'agent');

    const acked = sent(metrics, {
      messages: [user('why is checkout slow?'), agent(first.body.conversation.messages[0].text)],
    });
    const second = ask(metrics, acked);
    assert.equal(second.status, 200);
    assert.equal(second.body.assets.length, 1);
    assert.equal(second.body.assets[0].source, 'agent');
    assert.equal(second.body.assets[0].uri, assetUriFor(metrics, { said: 'why is checkout slow?', turn: 1 }));
  });

  it('waits out the thinking time before it answers, and not a tick longer', async () => {
    const waited = [];
    await answerMock(metrics, sent(metrics, { messages: [user('go')] }), {
      sleep: (ms) => {
        waited.push(ms);
        return Promise.resolve();
      },
    });
    // The pause *is* the demo: the board shows a Bubble working while the request is open.
    assert.deepEqual(waited, [metrics.thinkMs]);
    // An already-opened, already-answered Bubble has nothing to add, so there is no pause
    // at all — an idle Bubble must not be held open on every tick of the loop.
    const settled = { ...sent(metrics), assets: [{ uri: mockOpeningAssetUri(metrics) }] };
    assert.equal(
      (await answerMock(metrics, settled, { sleep: () => { throw new Error('must not wait'); } })).status,
      204,
    );
  });

  it('answers a second question as its own turn, not as a correction of the first', () => {
    // Driven one merge at a time, the way the polling loop would, so "a second question"
    // is proved rather than assumed.
    let bubble = sent(metrics, { messages: [user('one', 'm1')] });
    bubble = mergeReply(bubble, ask(metrics, bubble).body);
    bubble = mergeReply(bubble, ask(metrics, bubble).body);
    const firstAsset = bubble.assets[0].uri;

    bubble = { ...bubble, conversation: { messages: [...bubble.conversation.messages, user('two', 'm2')] } };
    const secondAck = ask(metrics, bubble);
    assert.equal(secondAck.status, 200, 'the second turn gets its own acknowledgement');
    assert.match(secondAck.body.conversation.messages[0].text, /two/);
    assert.equal(secondAck.body.assets, undefined, 'and hangs nothing until its own result');

    bubble = mergeReply(bubble, secondAck.body);
    bubble = mergeReply(bubble, ask(metrics, bubble).body);
    assert.equal(bubble.assets.length, 2, 'two questions are two assets, not one updated in place');
    assert.notEqual(bubble.assets[1].uri, firstAsset, 'or the second chart would overwrite the first');
  });

  it('repeats itself safely: merging the same reply twice changes nothing', () => {
    const bubble = sent(metrics, { messages: [user('chart it')] });
    const { body } = ask(metrics, bubble);
    const once = mergeReply(bubble, body);
    const twice = mergeReply(once, body);
    assert.equal(twice.conversation.messages.length, once.conversation.messages.length);
    assert.equal(twice.assets.length, once.assets.length);
  });

  it('refuses a route that names a path the catalogue does not have', () => {
    assert.deepEqual(matchMockRoute('/api/mock/agent/metrics'), { kind: 'agent', pathId: 'metrics' });
    assert.deepEqual(matchMockRoute('/api/mock/agent/metrics/'), { kind: 'agent', pathId: 'metrics' });
    assert.deepEqual(matchMockRoute('/api/mock/asset/metrics/throughput.svg'), {
      kind: 'asset',
      pathId: 'metrics',
      slug: 'throughput.svg',
    });
    assert.equal(matchMockRoute('/api/board'), null, 'the mock claims its prefix and nothing else');
    assert.equal(matchMockRoute('/api/mock/asset/metrics'), null, 'an asset route needs a file');
  });
});

describe('mock agent: over HTTP', () => {
  it('completes a whole path through a real socket, from 204 to an asset', async () => {
    await withMockServer(async (base) => {
      const route = `${base}${MOCK_AGENT_PREFIX}${metrics.id}`;
      const post = (bubble) =>
        fetch(route, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ bubble }) });

        // A fresh Bubble is introduced, unprompted, with the sample the path named.
        const opening = await post(sent(metrics));
        assert.equal(opening.status, 200, 'a new Bubble is opened, not left blank');
        const openingPatch = await opening.json();
        assert.equal(validateReply(openingPatch).ok, true);
        assert.equal(openingPatch.assets.length, 1, 'the opening hangs its sample');
        const opened = mergeReply(sent(metrics), openingPatch);
        assert.equal((await post(opened)).status, 204, 'the opening is said once, not every tick');

        const ack = await post(sent(metrics, { messages: [user('where is the time going?')] }));
      assert.equal(ack.status, 200);
      const ackPatch = await ack.json();
      assert.equal(validateReply(ackPatch).ok, true);

      const toResult = sent(metrics, {
        messages: [user('where is the time going?'), agent(ackPatch.conversation.messages[0].text)],
      });
      const result = await post(toResult);
      assert.equal(result.status, 200);
      const resultPatch = await result.json();
      assert.equal(resultPatch.assets.length, 1);

      // The word of the asset route: the URI just handed out must resolve, or the demo
      // shows an "unreachable" tile where a chart should be.
      const assetUri = resultPatch.assets[0].uri;
      const bytes = await fetch(`${base}${assetUri}`);
      assert.equal(bytes.status, 200);
      assert.match(bytes.headers.get('content-type'), /image\/svg\+xml/);
      assert.match(await bytes.text(), /<svg/);

      // And once merged, the turn is finished: the next poll is quiet again.
      const merged = mergeReply(toResult, resultPatch);
      assert.equal((await post(merged)).status, 204);
    });
  });

  it('serves the document a text path wrote, with the words that were asked', async () => {
    await withMockServer(async (base) => {
      const uri = mockAssetUri(review, { turn: 1, said: 'the checkout deploy' });
      const response = await fetch(`${base}${uri}`);
      assert.equal(response.status, 200);
      assert.match(response.headers.get('content-type'), /text\/markdown/);
      const body = await response.text();
      assert.match(body, /the checkout deploy/, 'a review that did not say what was reported is a blank form');
      assert.match(body, /# Incident review/);
    });
  });

  it('answers a HEAD without drawing the picture it would throw away', async () => {
    await withMockServer(async (base) => {
      const uri = mockAssetUri(metrics, { turn: 1, said: 'head please' });
      const response = await fetch(`${base}${uri}`, { method: 'HEAD' });
      assert.equal(response.status, 200);
      assert.match(response.headers.get('content-type'), /image\/svg\+xml/);
      assert.equal(await response.text(), '');
    });
  });

  it('draws a different picture for a different question, and the same one for the same', () => {
    const first = renderMockAsset(metrics, { turn: 1, said: 'checkout' }).body;
    assert.equal(renderMockAsset(metrics, { turn: 1, said: 'checkout' }).body, first, 'a reload must not shuffle the chart');
    assert.notEqual(renderMockAsset(metrics, { turn: 1, said: 'search' }).body, first);
    assert.notEqual(renderMockAsset(metrics, { turn: 2, said: 'checkout' }).body, first);
  });

  it('reaches the mock through the blackboard server, on the same address the view uses', async () => {
    // This is the mount, proved: the view POSTs to `/api/agent`, the server forwards to the
    // Bubble's `agentUri`, and that URI is the mock's own route on this very process.
    const server = createBlackboardServer({ mocks: true });
    await new Promise((ready) => server.listen(0, ready));
    const base = `http://127.0.0.1:${server.address().port}`;
    try {
      const bubble = createBubble({ x: 0, y: 0 });
      bubble.label = metrics.title;
      bubble.config.agentUri = `${base}${MOCK_AGENT_PREFIX}${metrics.id}`;

        // A fresh Bubble is opened by its path rather than left blank — a real patch over
        // the real proxy, which is the cold open proved end to end.
        const opening = await pingAgent(bubble, { proxy: `${base}/api/agent` });
        assert.equal(validateReply(opening).ok, true);
        assert.match(opening.conversation.messages[0].text, /Try/);
        assert.equal(opening.assets.length, 1);

        const asked = mergeAgentReply(bubble, opening);
      asked.conversation.messages.push({
        id: 'msg_asked',
        role: 'user',
        text: 'where is the time going?',
        createdAt: '2024-01-01T00:00:00.000Z',
      });
      const patch = await pingAgent(asked, { proxy: `${base}/api/agent` });
      assert.equal(validateReply(patch).ok, true);
      const merged = mergeAgentReply(asked, patch);
      assert.equal(merged.conversation.messages.at(-1).role, 'agent');
      assert.match(merged.conversation.messages.at(-1).text, /where is the time going\?/);
    } finally {
      await new Promise((done) => server.close(done));
    }
  });
});

describe('mock assets: the drawing', () => {
  it('draws every figure style the catalogue can ask for', () => {
    for (const style of ['line', 'bars', 'scatter', 'steps', 'gauge']) {
      const svg = renderFigure({ style, caption: style, points: [0.2, 0.5, 0.8], accent: '#6f8cff' });
      assert.match(svg, /^<svg /, `${style} must produce a picture`);
      assert.match(svg, new RegExp(`>${style}<`), `${style} must caption itself`);
      assert.ok(!svg.includes('NaN'), `${style} drew a coordinate nobody can render`);
    }
  });

  it('escapes the caption rather than letting a mark break the picture', () => {
    const svg = renderFigure({ style: 'line', caption: '</text><script>x</script>', points: [0.5], accent: '#6f8cff' });
    assert.ok(!svg.includes('<script>'), 'a caption is data, not markup');
    assert.match(svg, /&lt;script&gt;/);
  });

  it('states the media type its bytes must be served as', () => {
    assert.match(mockAssetMediaType(metrics), /^image\/svg\+xml/);
    assert.match(mockAssetMediaType(review), /^text\/markdown/);
    assert.equal(renderDocument(review.asset, { said: 'x' }), review.asset.body.replace('{said}', 'x'));
  });
});

describe('the cold open: a new Bubble is not left blank', () => {
  it('introduces every path by name, with a sample question to try', () => {
    for (const path of MOCK_PATHS) {
      const line = openingTextFor(path);
      // The opening doubles as an example of what to type, so the sample must be in it —
      // a greeting with no invitation is a Bubble the user still has to guess at.
      assert.match(line, /Try/, `${path.id} must invite the user in`);
      assert.ok(line.includes(path.sample), `${path.id} must show its sample question`);
      assert.ok(path.sample.length > 10, `${path.id}'s sample must be a plausible question`);
    }
  });

  it('hangs the sample as turn 0, so it is never mistaken for an answer', () => {
    const opening = mockOpeningAssetUri(metrics);
    assert.match(opening, /[?&]t=0&/, 'the opening is turn 0');
    // No user turn can be 0 — `turn` counts user messages — so the sample and every real
    // answer are different assets, and neither overwrites the other on the ring.
    assert.notEqual(opening, mockAssetUri(metrics, { said: metrics.sample, turn: 1 }));
    assert.equal(mockOpeningAssetUri(metrics), mockOpeningAssetUri(metrics), 'and the same once said');
  });

  it('opens with a conforming patch for every path, then falls quiet', () => {
    for (const path of MOCK_PATHS) {
      const opened = exchange(path, beatFor(path, sent(path)));
      assert.equal(opened.status, 200, `${path.id} must open rather than wait`);
      assert.equal(validateReply(opened.body).ok, true, `${path.id}: ${JSON.stringify(opened.body)}`);
      assert.equal(opened.body.assets.length, 1, `${path.id} opens with exactly one sample asset`);

      // Once merged, the opening is behind it: the next poll has nothing to add, so a
      // Bubble does not repeat its greeting every interval.
      const merged = mergeReply(sent(path), opened.body);
      assert.equal(beatFor(path, merged).beat, 0, `${path.id} must open exactly once`);
    }
  });
});

describe('the polling loop', () => {
  /** A Bubble due for a ping, with an agent that answers with a fixed patch. */
  const dueBubble = (id) => ({
    ...createBubble({ x: 0, y: 0, config: { agentUri: 'http://localhost:9000/agent', pollMs: 2500 } }),
    id,
  });

  it('asks once and never abandons the reply, however the due set changes', async () => {
    // This is the bug that made a Bubble show as working for ever: the reply was dropped
    // when the due set changed — which dispatching `agentStart` itself causes — leaving the
    // Bubble marked in flight, and an in-flight Bubble is never due again.
    const bubble = dueBubble('b1');
    const dispatches = [];
    const pending = new Set();
    let pings = 0;

    await runDuePings([bubble], Date.now(), true, {
      ping: async () => {
        pings += 1;
        // The due set changes out from under the request, exactly as the hook's re-render
        // does it: the bubble is now in flight and no longer wants a ping, so it is not due
        // any more. The answer that is already on its way must still be merged.
        bubble.agent = { ...bubble.agent, inFlight: true, needsPing: false };
        return { conversation: { messages: [{ id: 'm', role: 'agent', text: 'the answer' }] } };
      },
      dispatch: (action) => dispatches.push(action.type),
      pending,
    });

    assert.equal(pings, 1);
    assert.deepEqual(dispatches, ['agentStart', 'agentResult'], 'the reply is merged, not dropped');
    assert.equal(pending.size, 0, 'the Bubble is free to be asked again');
  });

  it('drops a reply only when the board is gone, so an unmount cannot update state', async () => {
    const dispatches = [];
    await runDuePings([dueBubble('b1')], Date.now(), true, {
      ping: async () => ({ conversation: { messages: [{ id: 'm', role: 'agent', text: 'x' }] } }),
      dispatch: (action) => dispatches.push(action.type),
      pending: new Set(),
      mounted: () => false,
    });
    assert.deepEqual(dispatches, ['agentStart'], 'nothing is dispatched into an unmounted board');
  });

  it('never asks a Bubble twice at once, even within a single commit', () => {
    // `agent.inFlight` is only true on the next render, so it cannot stop a second request
    // issued in the same commit — which is what a double-invoked effect attempts. The
    // pending set is what makes it impossible.
    const bubble = dueBubble('b1');
    assert.deepEqual(pingsForDue([bubble], Date.now(), true, new Set()).map((b) => b.id), ['b1'], 'due alone');
    assert.deepEqual(
      pingsForDue([bubble], Date.now(), true, new Set(['b1'])),
      [],
      'a Bubble already being asked is not asked again',
    );
    assert.deepEqual(pingsForDue([bubble], Date.now(), false, new Set()), [], 'and not when polling is off');
  });
});

describe('the mock switch, so a board can be pointed at a real agent', () => {
  it('defaults off, and turns on for any spelling of yes', () => {
    // Off by default: the board is for real agents, and a mock that answers on its own is a
    // silent second opinion nobody asked for. The demo is an opt-in, so a fresh server
    // never serves one until it is asked to.
    assert.equal(mocksEnabled(undefined), false, 'unset means the demo is off');
    assert.equal(mocksEnabled(''), false, 'empty means untouched');
    for (const on of ['1', 'true', 'on', 'yes', 'enabled', ' ON ']) {
      assert.equal(mocksEnabled(on), true, `${on} must switch the demo on`);
    }
    for (const off of ['0', 'false', 'off', 'no', 'disabled']) {
      assert.equal(mocksEnabled(off), false, `${off} must leave the demo off`);
    }
  });

  it('serves the mock routes when on, and not at all when off', async () => {
    // Off means *not mounted*, so the mock answers the ordinary unknown-endpoint 404 rather
    // than a scripted reply — a board pointed at a real agent has no silent second opinion.
    for (const [mocks, expected] of [
      [true, 200],
      [false, 404],
    ]) {
      const server = createBlackboardServer({ mocks });
      await new Promise((ready) => server.listen(0, ready));
      const base = `http://127.0.0.1:${server.address().port}`;
      try {
        const response = await fetch(`${base}${MOCK_ASSET_PREFIX}${metrics.id}/throughput.svg`);
        assert.equal(response.status, expected, `mocks=${mocks} must answer ${expected}`);
        if (!mocks) assert.match((await response.json()).error, /unknown endpoint/);
      } finally {
        await new Promise((done) => server.close(done));
      }
    }
  });

  it('advertises the same answer on the config route, so the view never has to guess', async () => {
    for (const mocks of [true, false]) {
      const server = createBlackboardServer({ mocks });
      await new Promise((ready) => server.listen(0, ready));
      const base = `http://127.0.0.1:${server.address().port}`;
      try {
        const config = await (await fetch(`${base}/api/config`)).json();
        assert.equal(config.mocks, mocks, 'the server owns the switch and says so');
      } finally {
        await new Promise((done) => server.close(done));
      }
    }
  });
});
