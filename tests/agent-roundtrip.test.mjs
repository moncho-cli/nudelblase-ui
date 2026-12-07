/**
 * The agent round-trip, proved end to end against a real HTTP server.
 *
 * This does not mock the transport: it boots the blackboard server and a stub
 * agent on ephemeral ports and drives the real `pingAgent` through the real
 * `/api/agent` proxy, so a break in the proxy, the client or the merge shows up
 * here rather than in the browser.
 */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { after, before, describe, it } from 'node:test';

import { createBlackboardServer } from '../api/server.js';
import { createBubble, createMessage } from '../app/src/board/factory.ts';
import { agentEndpoint, mergeAgentReply, pingAgent } from '../app/src/board/merge.ts';
import { boardReducer } from '../app/src/board/store.ts';
import { normalizeBoard } from '../app/src/board/factory.ts';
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

    const patch = await pingAgent(bubble, { proxy: proxy() });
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
      () => pingAgent(bubbleWithAgent(), { proxy: proxy() }),
      /agent replied 500/,
    );
  });

  it('reports an unreachable agent as a proxy failure', async () => {
    const bubble = createBubble({ x: 0, y: 0 });
    // Port 1 on loopback refuses connections.
    bubble.config.agentUri = 'http://127.0.0.1:1/agent';

    await assert.rejects(() => pingAgent(bubble, { proxy: proxy() }), /agent unreachable/);
  });

  it('refuses a bubble with no agent url instead of calling the proxy', async () => {
    const before = agentCalls;
    await assert.rejects(
      () => pingAgent(createBubble({ x: 0, y: 0 }), { proxy: proxy() }),
      /no agent URI/,
    );
    assert.equal(agentCalls, before, 'no request should have been made');
  });

  it('treats an empty 204 answer as no change, not as a failure', async () => {
    agentHandler = (req, res) => {
      res.writeHead(204).end();
    };

    // A 204 has no body, and it is the protocol's own "nothing to add". The client must
    // therefore resolve to a null patch — parsing the empty body as JSON would turn a
    // correct agent into an error chip on every idle poll.
    assert.equal(await pingAgent(bubbleWithAgent(), { proxy: proxy() }), null);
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

  it('keeps agent defaults sane', () => {
    assert.equal(DEFAULT_PROTOCOL_CONFIG.autoPoll, true);
    assert.ok(DEFAULT_PROTOCOL_CONFIG.pollMs >= 250, 'polling faster than 4Hz is abusive');
  });
});
