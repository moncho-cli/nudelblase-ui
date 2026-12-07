/**
 * The agent round-trip, proved end to end against a real HTTP server.
 *
 * This does not mock the transport: it boots the blackboard server and a stub
 * agent on ephemeral ports and drives the real `pingAgent` through the real
 * `/api/agent` proxy, so a break in the proxy, the client or the merge shows up
 * here rather than in the browser.
 */
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import { after, before, describe, it } from 'node:test';

import { createBlackboardServer } from '../api/server.js';
import { createBubble, createMessage } from '../app/src/board/factory.ts';
import { agentEndpoint, mergeAgentReply, pingAgent } from '../app/src/board/merge.ts';
import { SESSION_HEADER } from '../nudelblase/protocol.ts';
import { boardReducer } from '../app/src/board/store.ts';
import { normalizeBoard, normalizeAsset } from '../app/src/board/factory.ts';
import { resolveAssetUrl, assetNeedsCredential, assetBytes } from '../app/src/board/assetFetch.ts';
import { byteSource, cacheKeyFor, memoryCache } from '../app/src/board/assetCache.ts';
import { activityLabel, activityLevel } from '../app/src/board/activity.ts';
import { drawableKind } from '../app/src/board/model.ts';
import { declaredDigest, digestOfUri, isDigestUri, isSha256Hex, verifySha256 } from '../nudelblase/digest.ts';
import { DEFAULT_PROTOCOL_CONFIG } from '../app/src/board/model.ts';

/** A stub agent whose behaviour each test sets. */
let agentHandler = (req, res) => {
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({}));
};
let agentPort = 0;
let blackboardPort = 0;
let agentCalls = 0;

let agentServer;
let blackboardServer;

before(async () => {
  agentServer = createServer((req, res) => {
    agentCalls += 1;
    agentHandler(req, res);
  });
  await new Promise((ready) => agentServer.listen(0, ready));
  agentPort = agentServer.address().port;

  blackboardServer = createBlackboardServer();
  await new Promise((ready) => blackboardServer.listen(0, ready));
  blackboardPort = blackboardServer.address().port;
});

after(async () => {
  await new Promise((done) => agentServer.close(done));
  await new Promise((done) => blackboardServer.close(done));
});

/** A Bubble whose agent url points at the stub, via its absolute origin. */
function bubbleWithAgent(path = '/') {
  const bubble = createBubble({ x: 0, y: 0 });
  bubble.config.agentUri = `http://127.0.0.1:${agentPort}${path}`;
  return bubble;
}

const proxy = () => `http://127.0.0.1:${blackboardPort}/api/agent`;

describe('what the agent is doing, for the composer indicator', () => {
  it('lets an open request outrank everything, since it is the only live fact', () => {
    // `inFlight` is the transport's report about *now*; a phase is the agent's report about
    // the last poll. A request open this instant wins, and the agent saying it errored on its
    // previous turn does not stop that being true.
    assert.equal(activityLevel({ inFlight: true }), 'working');
    assert.equal(activityLevel({ inFlight: true, phase: 'error' }), 'working');
    assert.equal(activityLevel({ inFlight: true, lastStatus: 'error' }), 'working');
  });

  it('counts the agent saying it is working, even with no request open', () => {
    // The gap `state` exists to cover: the agent may be finishing work the poll has not seen.
    assert.equal(activityLevel({ inFlight: false, phase: 'working' }), 'working');
  });

  it('shows an error for the reported phase, or for a failed exchange', () => {
    assert.equal(activityLevel({ inFlight: false, phase: 'error' }), 'error');
    assert.equal(activityLevel({ inFlight: false, lastStatus: 'error' }), 'error');
  });

  it('does not shout about an agent that says it does not know', () => {
    // `unknown` is the agent admitting it cannot say; drawing it red would cry wolf.
    assert.equal(activityLevel({ inFlight: false, phase: 'unknown' }), 'none');
    assert.equal(activityLevel({ inFlight: false }), 'none');
  });

  it('prefers the reported words for the tooltip, and falls back to a plain one', () => {
    assert.equal(activityLabel({ inFlight: false, phase: 'working', detail: 'reading logs' }, 'working'), 'reading logs');
    assert.equal(activityLabel({ inFlight: true }, 'working'), 'working…');
    assert.equal(activityLabel({ inFlight: false, lastStatus: 'error', lastError: 'fetch failed' }, 'error'), 'fetch failed');
  });
});

describe('a digest-addressed asset, which is a name and not a locator', () => {
  const holder = 'http://board.example';
  const bubbleWithAgent = (agentUri) => ({ config: { agentUri } });
  const DIGEST = '9f2c' + '0'.repeat(60);

  it('reads a digest from the uri, or from the sha256 member', () => {
    // section 5.3 gives the digest two spellings: the `sha256:` uri is the address, and the
    // `sha256` member is the integrity claim. An asset may carry either, and a reader that
    // only recognised one would miss the other's bytes entirely.
    assert.equal(isDigestUri(`sha256:${DIGEST}`), true);
    assert.equal(digestOfUri(`sha256:${DIGEST}`), DIGEST);
    assert.equal(declaredDigest({ uri: `sha256:${DIGEST}` }), DIGEST);
    assert.equal(declaredDigest({ uri: '/api/content/a1', sha256: DIGEST }), DIGEST);
    assert.equal(declaredDigest({ uri: '/api/content/a1' }), null, 'a plain uri makes no claim');
  });

  it('folds case rather than refusing a digest it can verify', () => {
    // 5.3 requires lowercase of a producer. A reader that refused `SHA256:…` would be
    // refusing bytes it can check perfectly well, which is a rule about publishing applied
    // to reading.
    assert.equal(isDigestUri(`SHA256:${DIGEST.toUpperCase()}`), true);
    assert.equal(digestOfUri(`sha256:${DIGEST.toUpperCase()}`), DIGEST);
  });

  it('refuses a digest-shaped string that is not 64 hex characters', () => {
    assert.equal(isDigestUri('sha256:abcd'), false, 'too short');
    assert.equal(isDigestUri('sha256:' + 'z'.repeat(64)), false, 'not hex');
    assert.equal(isSha256Hex('abc'), false);
    assert.equal(digestOfUri('https://cdn.example/a1'), null, 'not a digest at all');
  });

  it('resolves a digest uri through the serving peer byte route, which the id names', () => {
    // The digest says *which* bytes and never *where* (5.3), so the path comes from the byte
    // route of the peer named by `source` (5.1) and the `id` names it. Hard-coding the digest
    // as a path would invent an address the protocol does not define.
    const agentAsset = { id: 'a1', source: 'agent', uri: `sha256:${DIGEST}` };
    assert.equal(
      resolveAssetUrl(agentAsset, bubbleWithAgent('https://agent.example/nudelblase'), holder),
      'https://agent.example/asset/a1',
    );

    const heldAsset = { id: 'a2', source: 'holder', uri: `sha256:${DIGEST}` };
    assert.equal(resolveAssetUrl(heldAsset, bubbleWithAgent('https://agent.example'), holder), `${holder}/api/content/a2`);
  });

  it('verifies bytes against the digest, and treats an unverifiable one as unverified', async () => {
    // section 5.3: "a peer that cannot verify the digest MUST report the asset unreachable, never
    // render it as present". `null` is "could not check" — not a third verdict, and not a pass.
    const bytes = new TextEncoder().encode('hello').buffer;
    const good = await crypto.subtle.digest('SHA-256', bytes);
    const hex = [...new Uint8Array(good)].map((b) => b.toString(16).padStart(2, '0')).join('');

    assert.equal(await verifySha256(bytes, hex), true, 'the right digest agrees');
    assert.equal(await verifySha256(bytes, DIGEST), false, 'a wrong digest does not');
    assert.equal(await verifySha256(bytes, 'nonsense'), null, 'an unusable digest is not a verdict');
  });
});

describe('where an agent-hosted asset bytes are', () => {
  const holder = 'http://board.example';
  const bubbleWithAgent = (agentUri) => ({ config: { agentUri } });

  it('resolves a relative agent URI against the agent, not the board', () => {
    // section 5: a consumer resolves the URI as given, a relative one against the serving peer.
    const asset = { id: 'a1', uri: '/asset/a1', source: 'agent' };
    assert.equal(
      resolveAssetUrl(asset, bubbleWithAgent('https://agent.example/nudelblase'), holder),
      'https://agent.example/asset/a1',
    );
  });

  it('resolves a relative agent URI against the serving origin, not the endpoint path', () => {
    // The live bug: an agent at `http://host:32456/api/agent` handed over a bare filename, and
    // resolving it against the *full* `agentUri` dropped `/agent` and asked for `/api/<file>` —
    // a path no agent serves, while the poll itself was healthy. section 5 says the serving
    // peer's **origin**, and 5.1 puts the agent's byte route under it.
    const asset = { id: 'a1', uri: 'list.txt', source: 'agent' };
    assert.equal(
      resolveAssetUrl(asset, bubbleWithAgent('http://host:32456/api/agent'), holder),
      'http://host:32456/list.txt',
    );

    // A rooted path the agent named is joined to that origin rather than dropped.
    assert.equal(
      resolveAssetUrl(
        { id: 'a2', uri: '/asset/a2.svg', source: 'agent' },
        bubbleWithAgent('https://agent.example/api/agent'),
        holder,
      ),
      'https://agent.example/asset/a2.svg',
    );
  });

  it('resolves a relative holder URI against the board, and leaves an absolute one alone', () => {
    const held = { id: 'a2', uri: '/api/content/a2', source: 'holder' };
    assert.equal(resolveAssetUrl(held, bubbleWithAgent('https://agent.example'), holder), `${holder}/api/content/a2`);

    const absolute = { id: 'a3', uri: 'https://cdn.example/a3.png', source: 'agent' };
    assert.equal(resolveAssetUrl(absolute, bubbleWithAgent('https://agent.example'), holder), 'https://cdn.example/a3.png');
  });

  it('draws an unrecognised kind by what its URI says, since the vocabulary is open', () => {
    // section 5 keeps `kind` free-form and a peer MUST NOT refuse an unrecognised one, so a
    // live agent sent `document` for a `.txt` file and the tile came out a three-letter glyph
    // on an asset that was perfectly readable text. The declared kind is kept; only the
    // *drawing* falls back to the URI, and a kind this view knows is never second-guessed.
    assert.equal(drawableKind({ kind: 'document', uri: 'christmas-shopping-list.txt' }), 'text');

    // A declared kind wins, including the two that carry no rendering: overruling a stated
    // `file` or `unknown` would discard a producer's own word about bytes nobody described.
    assert.equal(drawableKind({ kind: 'image', uri: 'notes.txt' }), 'image');
    assert.equal(drawableKind({ kind: 'file', uri: 'opaque' }), 'file');
    assert.equal(drawableKind({ kind: 'unknown', uri: 'opaque' }), 'unknown');

    // The one kind deliberately excluded: a capability is declared, not drawn (section 5.4),
    // so re-reading it as its URI's media type would draw a tile the protocol says is not.
    assert.equal(drawableKind({ kind: 'capability', uri: 'skill.md' }), 'capability');
  });

  it('spends the credential only on an agent asset that has a token', () => {
    const agentAsset = { id: 'a1', uri: 'https://agent.example/a1', source: 'agent' };
    const heldAsset = { id: 'a2', uri: '/api/content/a2', source: 'holder' };

    assert.equal(assetNeedsCredential(agentAsset, 'https://agent.example/a1', 'secret'), true);
    assert.equal(assetNeedsCredential(agentAsset, 'https://agent.example/a1', undefined), false, 'no token, nothing to spend');
    assert.equal(assetNeedsCredential(heldAsset, '/api/content/a2', 'secret'), false, 'the board serves these itself');
  });
});

describe('the asset shape the protocol now defines', () => {
  it('reads a `view` object, which is where section 5 nests presentation', () => {
    // The protocol carries presentation nested; this board stores it flat. An agent that sends
    // the shape the document describes must not have its geometry silently dropped.
    const asset = normalizeAsset({
      id: 'a1',
      kind: 'image',
      uri: 'https://board.example/content/a1',
      source: 'agent',
      view: { angle: 90, distance: 240, width: 240, height: 160 },
    });
    assert.equal(asset.angle, 90);
    assert.equal(asset.distance, 240);
    assert.equal(asset.width, 240);
    assert.equal(asset.height, 160);
  });

  it('still reads the flat spelling, and lets `view` win when both are present', () => {
    const flat = normalizeAsset({ id: 'a2', uri: 'https://x/a2', angle: 30, distance: 100 });
    assert.equal(flat.angle, 30, 'the legacy flat spelling must keep opening unchanged');

    const both = normalizeAsset({
      id: 'a3',
      uri: 'https://x/a3',
      angle: 30,
      view: { angle: 90 },
    });
    assert.equal(both.angle, 90, 'a document carrying the protocol shape is saying it deliberately');
  });

  it('keeps the geometry a partial update left out, through a reply', () => {
    const bubble = createBubble({ x: 0, y: 0 });
    bubble.assets = [normalizeAsset({ id: 'a1', uri: 'https://x/a1', angle: 45, distance: 240 })];

    // A patch naming only the label: the protocol says a reply carries what changed, so the
    // angle must survive rather than reset to 0.
    const merged = mergeAgentReply(bubble, { assets: [{ id: 'a1', label: 'renamed' }] });
    assert.equal(merged.assets[0].angle, 45);
    assert.equal(merged.assets[0].distance, 240);
  });

  it('carries `sha256` when a producer supplies it', () => {
    const asset = normalizeAsset({
      id: 'a4',
      uri: 'https://x/a4',
      bytes: 284113,
      sha256: 'a'.repeat(64),
    });
    assert.equal(asset.sha256, 'a'.repeat(64));
    assert.equal(asset.bytes, 284113);
  });
});

describe('agent endpoint parsing', () => {
  it('accepts http and https, and rejects what it cannot call', () => {
    const bubble = createBubble({ x: 0, y: 0 });
    assert.equal(agentEndpoint(bubble), null, 'an empty url means no agent');

    bubble.config.agentUri = 'not a url';
    assert.equal(agentEndpoint(bubble), null);

    bubble.config.agentUri = 'file:///etc/passwd';
    assert.equal(agentEndpoint(bubble), null, 'only http(s) may be called');

    bubble.config.agentUri = 'http://localhost:9000/agent';
    assert.equal(agentEndpoint(bubble).href, 'http://localhost:9000/agent');
  });
});
describe('agent round-trip', () => {
  it('carries a Bubble out and a partial Bubble back', async () => {
    agentHandler = (req, res) => {
      assert.equal(req.method, 'POST');
      const chunks = [];
      req.on('data', (chunk) => chunks.push(chunk));
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        assert.ok(body.bubble, 'the agent must receive the Bubble');
        assert.equal(body.bubble.id, 'b1');

        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            conversation: { messages: [{ id: 'm1', role: 'agent', text: 'working on it' }] },
          }),
        );
      });
    };

    const bubble = bubbleWithAgent();
    bubble.id = 'b1';
    bubble.config.agentUri = `http://127.0.0.1:${agentPort}/`;

    const patch = await pingAgent(bubble, { transport: 'proxy', proxy: proxy() });
    const merged = mergeAgentReply(bubble, patch);

    assert.equal(merged.conversation.messages.length, 1);
    assert.equal(merged.conversation.messages[0].text, 'working on it');
    assert.equal(merged.conversation.messages[0].role, 'agent');
  });

  it('surfaces an agent error rather than hanging', async () => {
    agentHandler = (req, res) => {
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'model exploded' }));
    };

    await assert.rejects(
      () => pingAgent(bubbleWithAgent(), { transport: 'proxy', proxy: proxy() }),
      /agent replied 500/,
    );
  });

  it('reports an unreachable agent as a proxy failure', async () => {
    const bubble = createBubble({ x: 0, y: 0 });
    // Port 1 on loopback refuses connections.
    bubble.config.agentUri = 'http://127.0.0.1:1/agent';

    await assert.rejects(() => pingAgent(bubble, { transport: 'proxy', proxy: proxy() }), /agent unreachable/);
  });

  it('refuses a bubble with no agent url instead of calling the proxy', async () => {
    const before = agentCalls;
    await assert.rejects(
      () => pingAgent(createBubble({ x: 0, y: 0 }), { transport: 'proxy', proxy: proxy() }),
      /no agent URI/,
    );
    assert.equal(agentCalls, before, 'no request should have been made');
  });

  it('carries the Bubble id as a session header, so one port can serve many', async () => {
    // The header is what lets one agent process route a request to the right session
    // *before* it parses the body. It has to survive the board's own proxy, which is a hop
    // it did not have to cross before — and the body must still carry the same id, because
    // that is the fallback a peer without the header relies on.
    let header = null;
    let bodyId = null;
    agentHandler = (req, res) => {
      header = req.headers[SESSION_HEADER];
      const chunks = [];
      req.on('data', (chunk) => chunks.push(chunk));
      req.on('end', () => {
        bodyId = JSON.parse(Buffer.concat(chunks).toString('utf8')).bubble.id;
        res.writeHead(204).end();
      });
    };

    const bubble = bubbleWithAgent();
    bubble.id = 'bub_session_1';
    await pingAgent(bubble, { transport: 'proxy', proxy: proxy() });

    assert.equal(header, 'bub_session_1', 'the session must reach the agent through the proxy');
    assert.equal(bodyId, 'bub_session_1', 'and the body still carries it, as the fallback');
  });

  it('treats an empty 204 answer as no change, not as a failure', async () => {
    agentHandler = (req, res) => {
      res.writeHead(204).end();
    };

    // A 204 has no body, and it is the protocol's own "nothing to add". The client must
    // therefore resolve to a null patch — parsing the empty body as JSON would turn a
    // correct agent into an error chip on every idle poll.
    assert.equal(await pingAgent(bubbleWithAgent(), { transport: 'proxy', proxy: proxy() }), null);
  });
});

describe('polling stability', () => {
  it('leaves a Bubble untouched when the agent repeats itself', () => {
    const bubble = createBubble({ x: 0, y: 0 });
    const reply = {
      conversation: { messages: [{ id: 'fixed-1', role: 'agent', text: 'added such and such' }] },
      assets: [{ id: 'fixed-a', uri: 'http://localhost:9000/a.png', source: 'agent' }],
    };

    const once = mergeAgentReply(bubble, reply);
    const twice = mergeAgentReply(once, reply);
    const thrice = mergeAgentReply(twice, reply);

    assert.equal(once.conversation.messages.length, 1);
    assert.equal(thrice.conversation.messages.length, 1, 'a repeated message must not pile up');
    assert.equal(thrice.assets.length, 1, 'a repeated asset must not pile up');
    assert.deepEqual(
      thrice.assets.map((asset) => asset.id),
      once.assets.map((asset) => asset.id),
    );
  });

  it('stops a Bubble from growing its conversation without bound', () => {
    // Two user turns, each answered once, must leave four messages — not more.
    let state = {
      board: normalizeBoard(undefined),
      selectedId: null,
      lod: 'full',
    };
    state = boardReducer(state, { type: 'addBubble', input: { x: 0, y: 0 }, id: 'b1' });

    for (const turn of ['chart the revenue', 'now add a chart']) {
      state = boardReducer(state, { type: 'message', id: 'b1', role: 'user', text: turn });
      // The same reply is merged on every tick, as a real polling loop would.
      for (let tick = 0; tick < 5; tick += 1) {
        state = boardReducer(state, {
          type: 'agentResult',
          id: 'b1',
          patch: { conversation: { messages: [createMessage('agent', `ok: ${turn}`)] } },
        });
      }
    }

    const roles = state.board.objects[0].conversation.messages.map((m) => m.role);
    assert.deepEqual(roles, ['user', 'agent', 'user', 'agent']);
  });

  it('keys cached bytes by the digest, so a changed digest is a miss rather than a stale hit', () => {
    // The property the whole cache rests on: the key comes from the document as it is *now*.
    // A producer that republished the file names a new digest, which is a key nobody stored,
    // which is a re-fetch — no comparison of bytes is needed for the right thing to happen.
    const before = { uri: `sha256:${'a'.repeat(64)}` };
    const after = { uri: `sha256:${'b'.repeat(64)}` };

    const stored = { key: cacheKeyFor(before, 'http://agent.test/asset/a1') };
    assert.equal(cacheKeyFor(before, 'http://agent.test/asset/a1'), `sha256:${'a'.repeat(64)}`);

    assert.equal(byteSource(before, 'http://agent.test/asset/a1', stored), 'cache', 'the same digest is a hit');
    assert.equal(byteSource(after, 'http://agent.test/asset/a1', stored), 'fetch', 'a new digest re-fetches');
  });

  it('falls back to the URL when there is no digest, and refuses to cache an unaddressable asset', () => {
    const plain = { uri: 'chart.svg' };
    assert.equal(cacheKeyFor(plain, 'http://agent.test/chart.svg'), 'url:http://agent.test/chart.svg');
    // No digest and nothing to resolve: filing bytes under an empty key would let one
    // unaddressable asset answer for every other one, so there is no key at all.
    assert.equal(cacheKeyFor({ uri: 'chart.svg' }, ''), '');
    assert.equal(byteSource({ uri: 'chart.svg' }, '', null), 'none');
  });

  it('fetches an agent asset once, then serves the cached bytes', async () => {
    // Real digests, because §5.3 makes the fetch verify them: an invented one is not a lax
    // fixture, it is a digest the bytes genuinely fail, and the asset comes back unreachable.
    const first = '7f17932d48936fc66e5d26fe3dc2067b663274105ed14149a51371af7a053d93';
    const second = 'aeca78f3b61f105e82f938e27a61ce72c04d78e1bf0164c3e322e811d343aafd';
    const asset = { id: 'christmas-shopping-list', kind: 'document', uri: `sha256:${first}`, source: 'agent' };
    const bubble = createBubble({ x: 0, y: 0 });
    bubble.config.agentUri = 'http://agent.test/api/agent';

    let calls = 0;
    const bytes = new TextEncoder().encode('turkey, sprouts, brandy');
    const fetcher = async (url) => {
      calls += 1;
      assert.equal(url, 'http://agent.test/asset/christmas-shopping-list', 'the byte route is the peer origin plus /asset/:id');
      return new Response(bytes, { status: 200, headers: { 'content-type': 'text/plain' } });
    };

    const cache = memoryCache();
    const had = await assetBytes(asset, bubble, undefined, { cache, fetcher });
    assert.ok(had, 'the bytes must be had');
    assert.equal(calls, 1);
    assert.equal(await had.blob.text(), 'turkey, sprouts, brandy');

    // A second read — the next render, another tile, a download — must not go to the network.
    const again = await assetBytes(asset, bubble, undefined, { cache, fetcher });
    assert.ok(again);
    assert.equal(calls, 1, 'the second read is served from the cache');

    // The same asset republished under a new digest is a different key, so it re-fetches.
    const republished = { ...asset, uri: `sha256:${second}` };
    const third = await assetBytes(republished, bubble, undefined, {
      cache,
      fetcher: async () => {
        calls += 1;
        return new Response(new TextEncoder().encode('a different list'), { status: 200, headers: { 'content-type': 'text/plain' } });
      },
    });
    assert.ok(third);
    assert.equal(calls, 2, 'a changed digest must re-fetch from the agent');
    assert.equal(await third.blob.text(), 'a different list');
  });

  it('reports unreachable rather than drawing bytes that fail their own digest', async () => {
    // §5.3: bytes that do not hash to what the document names MUST NOT be drawn. The cache is
    // not exempt — an unverified blob written there would be served as the asset for ever.
    const asset = { id: 'a1', kind: 'image', uri: `sha256:${'e'.repeat(64)}`, source: 'agent' };
    const bubble = createBubble({ x: 0, y: 0 });
    bubble.config.agentUri = 'http://agent.test/api/agent';

    const cache = memoryCache();
    const got = await assetBytes(asset, bubble, undefined, {
      cache,
      fetcher: async () => new Response('not the bytes the digest names', { status: 200 }),
    });

    assert.equal(got, null, 'a digest mismatch is unreachable, not a hit');
    assert.equal(await cache.get(`sha256:${'e'.repeat(64)}`), undefined, 'unverified bytes are never cached');
  });

  it('keeps agent defaults sane', () => {
    assert.equal(DEFAULT_PROTOCOL_CONFIG.autoPoll, true);
    assert.ok(DEFAULT_PROTOCOL_CONFIG.pollMs >= 250, 'polling faster than 4Hz is abusive');
  });

  it('never hands a raw asset uri to a media element, in any view', async () => {
    // The bug this guards is silent rather than loud: a relative `uri` on a media element is
    // resolved by the *browser* against the board's own origin, so an agent's `chart.svg` is
    // asked of the board and the SPA shell comes back looking like a broken image. Both views
    // must go through `assetFetch.ts`, which resolves against the serving peer and verifies a
    // digest — so the rule is that no view reads `uri` for a `src` at all.
    const dir = 'app/src/board';
    const names = (await readdir(dir)).filter((name) => name.endsWith('.tsx'));
    const offenders = [];
    for (const name of names) {
      const source = await readFile(`${dir}/${name}`, 'utf8');
      if (/\b(src|href)=\{[^}]*\.uri\}/.test(source)) offenders.push(name);
    }

    assert.deepEqual(offenders, [], 'a media element must be given a resolved URL, never `asset.uri`');
  });
});
