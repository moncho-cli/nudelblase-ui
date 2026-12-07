/**
 * Agent credentials: where a token is stored, and where it is spent.
 *
 * The credential is the one thing on the board that must never enter the document. These
 * cases prove the three claims that make that true rather than merely intended: the store
 * keeps a token and can tell "none" from "set"; the list route hands out ids and never
 * values; the proxy attaches the credential on the way out and refuses to spend it over an
 * insecure hop. The docs realm links them from
 * `docs/agent/agent-credential/spec.yaml`.
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';

import { envAgentToken, getToken, isAgentId, listTokenIds, setToken } from '../api/agent-tokens.js';
import {
  agentUrlDefault,
  createBlackboardServer,
  credentialSafeFor,
  hostGateway,
  resolveAgentTarget,
} from '../api/server.js';
import { isAgentTokenId } from '../app/src/board/agentTokenStore.ts';

// The store reads its directory lazily, so pointing it at a scratch directory here keeps
// `data/` untouched and lets the suite run beside a board that is actually serving.
let dir;
before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'blackboard-tokens-'));
  process.env.BLACKBOARD_TOKEN_DIR = dir;
});
after(async () => {
  delete process.env.BLACKBOARD_TOKEN_DIR;
  await rm(dir, { recursive: true, force: true });
});

describe('the token store', () => {
  it('stores a token and removes it when the value is blank', async () => {
    assert.deepEqual(await setToken('bub_a', 'secret-one'), { id: 'bub_a', has: true });
    assert.equal(await getToken('bub_a'), 'secret-one');

    // Blank means cleared, not stored as an empty string: "no credential" and "a credential
    // that is the empty string" must not be two states the card has to tell apart.
    assert.deepEqual(await setToken('bub_a', '   '), { id: 'bub_a', has: false });
    assert.equal(await getToken('bub_a'), '', 'a cleared token must read as none');
  });

  it('lists the ids that have a token, and never a token value', async () => {
    await setToken('bub_b', 'secret-two');
    await setToken('bub_c', 'secret-three');

    const ids = await listTokenIds();
    assert.ok(ids.includes('bub_b') && ids.includes('bub_c'));
    assert.ok(
      !ids.some((id) => id.includes('secret')),
      'the list must carry ids, never the secrets they stand for',
    );
  });

  it('refuses an id that is not safe to use as a filename', async () => {
    assert.equal(isAgentId('../escape'), false, 'a traversal is refused, not sanitised');
    assert.equal(isAgentId('a/b'), false);
    assert.equal(isAgentId(''), false);
    assert.equal(isAgentId('bub_ok-1'), true);
    await assert.rejects(() => setToken('../escape', 'x'), /invalid bubble id/);
    assert.equal(await getToken('../escape'), '', 'an unusable id reads as no token');
  });

  it('agrees with the view on which ids are usable', () => {
    for (const id of ['bub_a', 'bub_ok-1', 'x']) assert.equal(isAgentTokenId(id), isAgentId(id));
    for (const id of ['../escape', 'a/b', '']) assert.equal(isAgentTokenId(id), isAgentId(id));
  });
});

describe('where a credential may be spent', () => {
  it('allows a credential to a loopback agent, and over https', () => {
    // The ordinary local agent a reader copies out of the skill must keep working, or the
    // rule would forbid its own documented example.
    for (const url of [
      'http://localhost:9001/agent',
      'http://127.0.0.1:9001/agent',
      'http://127.0.0.1:9001/agent',
      'http://[::1]:9001/agent',
      'https://agent.example/nudelblase',
    ]) {
      assert.equal(credentialSafeFor(new URL(url)), true, `${url} must be safe for a token`);
    }
  });

  it('refuses a credential over plaintext to a host on the network', () => {
    for (const url of ['http://agent.example/agent', 'http://10.0.0.5:9001/agent', 'ftp://a.test']) {
      assert.equal(credentialSafeFor(new URL(url)), false, `${url} must not carry a token`);
    }
  });
});

/** An agent that records the `Authorization` it was handed, then answers 204. */
async function recordingAgent() {
  let seen = null;
  const server = createServer((req, res) => {
    seen = req.headers.authorization ?? null;
    res.writeHead(204).end();
  });
  await new Promise((ready) => server.listen(0, '127.0.0.1', ready));
  return {
    base: `http://127.0.0.1:${server.address().port}/agent`,
    seen: () => seen,
    close: () => new Promise((done) => server.close(done)),
  };
}

describe('the credential on the wire', () => {
  it('attaches the bearer token to the agent hop, from the store not the body', async () => {
    const agent = await recordingAgent();
    const board = createBlackboardServer({ mocks: false });
    await new Promise((ready) => board.listen(0, '127.0.0.1', ready));
    const base = `http://127.0.0.1:${board.address().port}`;

    try {
      await setToken('bub_wire', 'wire-secret');
      const response = await fetch(`${base}/api/agent`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ agentUrl: agent.base, bubble: { id: 'bub_wire' } }),
      });
      assert.equal(response.status, 204, 'the agent answered, so the hop went through');
      assert.equal(agent.seen(), 'Bearer wire-secret', 'the credential must reach the agent');

      // The same poll without a stored token must carry no `Authorization` at all — an
      // empty header is something an agent could read as a credential and refuse.
      await setToken('bub_wire', '');
      await fetch(`${base}/api/agent`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ agentUrl: agent.base, bubble: { id: 'bub_wire' } }),
      });
      assert.equal(agent.seen(), null, 'no token must mean no header, not an empty one');
    } finally {
      await new Promise((done) => board.close(done));
      await agent.close();
    }
  });

  it('serves the credential routes, and answers with ids rather than values', async () => {
    const board = createBlackboardServer({ mocks: false });
    await new Promise((ready) => board.listen(0, '127.0.0.1', ready));
    const base = `http://127.0.0.1:${board.address().port}`;

    try {
      const put = await fetch(`${base}/api/agent-token/bub_route`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ token: 'route-secret' }),
      });
      assert.deepEqual(await put.json(), { id: 'bub_route', has: true });

      const list = await (await fetch(`${base}/api/agent-token`)).json();
      assert.ok(list.ids.includes('bub_route'));
      assert.ok(!JSON.stringify(list).includes('route-secret'), 'the list must expose no secret');

      const del = await fetch(`${base}/api/agent-token/bub_route`, { method: 'DELETE' });
      assert.deepEqual(await del.json(), { id: 'bub_route', has: false });
      assert.equal(await getToken('bub_route'), '');
    } finally {
      await new Promise((done) => board.close(done));
    }
  });

  it('refuses to send a stored token over an insecure hop, naming the reason', async () => {
    const board = createBlackboardServer({ mocks: false });
    await new Promise((ready) => board.listen(0, '127.0.0.1', ready));
    const base = `http://127.0.0.1:${board.address().port}`;

    try {
      await setToken('bub_plain', 'plain-secret');
      const response = await fetch(`${base}/api/agent`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        // A host on the network over plaintext: the credential must not be spent here.
        body: JSON.stringify({ agentUrl: 'http://agent.example/agent', bubble: { id: 'bub_plain' } }),
      });
      assert.equal(response.status, 400, 'an insecure hop must be refused, not attempted');
      const body = await response.json();
      assert.match(body.error, /credential/);
      assert.match(body.detail, /https|loopback/);
    } finally {
      await new Promise((done) => board.close(done));
    }
  });
});

describe('the environment default, so a URL and a token are entered once', () => {
  it('reads the agent URL default from the environment, trimmed, or empty when unset', () => {
    assert.equal(agentUrlDefault('  http://localhost:9001/agent  '), 'http://localhost:9001/agent');
    assert.equal(agentUrlDefault(''), '', 'an empty variable is no default at all');
    assert.equal(agentUrlDefault(undefined), '', 'unset is no default, not a guess');
  });

  it('reads the board-wide token from the environment, trimmed, or empty when unset', () => {
    assert.equal(envAgentToken(' shell-secret '), 'shell-secret');
    assert.equal(envAgentToken(''), '', 'an empty variable is no credential');
    assert.equal(envAgentToken(undefined), '', 'unset is no credential, not an empty one');
  });

  it('publishes the default URL and only whether a token is set, never its value', async () => {
    // The URL is safe to publish — it is not a secret — and the token is published as a
    // boolean. A route that returned the token would hand the secret to anything that could
    // load the board, which is the whole thing `api/agent-tokens.js` exists to avoid.
    const board = createBlackboardServer({
      mocks: false,
      agentUrl: 'http://localhost:9001/agent',
    });
    await new Promise((ready) => board.listen(0, '127.0.0.1', ready));
    const base = `http://127.0.0.1:${board.address().port}`;

    const previous = process.env.BLACKBOARD_AGENT_TOKEN;
    process.env.BLACKBOARD_AGENT_TOKEN = 'board-secret';
    try {
      const config = await (await fetch(`${base}/api/config`)).json();
      assert.equal(config.agentUrl, 'http://localhost:9001/agent', 'the default URL is published');
      assert.equal(config.agentToken, true, 'the token is published as presence, not value');
      assert.ok(
        !JSON.stringify(config).includes('board-secret'),
        'the config route must never carry the token itself',
      );
    } finally {
      if (previous === undefined) delete process.env.BLACKBOARD_AGENT_TOKEN;
      else process.env.BLACKBOARD_AGENT_TOKEN = previous;
      await new Promise((done) => board.close(done));
    }
  });

  it('lets the dev hatch excuse an insecure hop, while still refusing by default', async () => {
    // The rule is right and it also makes the ordinary host-side dev agent untestable: it is
    // not loopback from in here and it is plaintext, so its token is refused with no way round.
    // The hatch is that way round — and the claims here are about it staying *loud*: an opt-in
    // that is off unless set, that the server reports, and that changes only the refusal, never
    // whether a token is attached at all.
    const board = createBlackboardServer({ mocks: false });
    await new Promise((ready) => board.listen(0, '127.0.0.1', ready));
    const base = `http://127.0.0.1:${board.address().port}`;

    await setToken('bub_hatch', 'hatch-secret');
    const previous = process.env.BLACKBOARD_ALLOW_INSECURE_AGENT_AUTH;
    try {
      const body = {
        agentUrl: 'http://host.containers.internal:32456/',
        bubble: { id: 'bub_hatch' },
      };
      const send = () =>
        fetch(`${base}/api/agent`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        });

      // Off by default: the same hop is refused, and the refusal now names the way round it.
      delete process.env.BLACKBOARD_ALLOW_INSECURE_AGENT_AUTH;
      const refused = await send();
      assert.equal(refused.status, 400, 'the hatch must be off unless set');
      assert.match(
        (await refused.json()).detail,
        /to override it in development/,
        'the refusal must name the way round it',
      );

      // On: the hop is attempted rather than refused, so the failure is the agent's answer (or
      // its absence) and no longer ours. A 400 here would mean the hatch did nothing.
      process.env.BLACKBOARD_ALLOW_INSECURE_AGENT_AUTH = '1';
      const allowed = await send();
      assert.notEqual(allowed.status, 400, 'the hatch excuses the refusal it was set for');

      // And it is published, so the board can warn rather than the user having to remember.
      const config = await (await fetch(`${base}/api/config`)).json();
      assert.equal(config.insecureAgentAuth, true, 'the hatch must report itself');
    } finally {
      if (previous === undefined) delete process.env.BLACKBOARD_ALLOW_INSECURE_AGENT_AUTH;
      else process.env.BLACKBOARD_ALLOW_INSECURE_AGENT_AUTH = previous;
      await setToken('bub_hatch', '');
      await new Promise((done) => board.close(done));
    }
  });

  it('spends the environment token when a Bubble has none of its own', async () => {
    const agent = await recordingAgent();
    const board = createBlackboardServer({ mocks: false });
    await new Promise((ready) => board.listen(0, '127.0.0.1', ready));
    const base = `http://127.0.0.1:${board.address().port}`;

    const previous = process.env.BLACKBOARD_AGENT_TOKEN;
    process.env.BLACKBOARD_AGENT_TOKEN = 'env-secret';
    try {
      // A Bubble with no stored token: the environment stands in, so the same credential is
      // not pasted into every card.
      await fetch(`${base}/api/agent`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ agentUrl: agent.base, bubble: { id: 'bub_env' } }),
      });
      assert.equal(agent.seen(), 'Bearer env-secret', 'the environment token must be spent');

      // A token stored for this Bubble overrides it: the more specific credential wins, so a
      // single Bubble can still be pointed at a different agent with its own token.
      await setToken('bub_env', 'own-secret');
      await fetch(`${base}/api/agent`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ agentUrl: agent.base, bubble: { id: 'bub_env' } }),
      });
      assert.equal(agent.seen(), 'Bearer own-secret', "a Bubble's own token must win");
    } finally {
      if (previous === undefined) delete process.env.BLACKBOARD_AGENT_TOKEN;
      else process.env.BLACKBOARD_AGENT_TOKEN = previous;
      await new Promise((done) => board.close(done));
      await agent.close();
    }
  });

  it('refuses the environment token over an insecure hop just as it refuses a stored one', async () => {
    const board = createBlackboardServer({ mocks: false });
    await new Promise((ready) => board.listen(0, '127.0.0.1', ready));
    const base = `http://127.0.0.1:${board.address().port}`;

    const previous = process.env.BLACKBOARD_AGENT_TOKEN;
    process.env.BLACKBOARD_AGENT_TOKEN = 'board-secret';
    try {
      const response = await fetch(`${base}/api/agent`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ agentUrl: 'http://agent.example/agent', bubble: { id: 'bub_env' } }),
      });
      assert.equal(response.status, 400, 'the rule binds the environment token too');
      assert.match((await response.json()).error, /credential/);
    } finally {
      if (previous === undefined) delete process.env.BLACKBOARD_AGENT_TOKEN;
      else process.env.BLACKBOARD_AGENT_TOKEN = previous;
      await new Promise((done) => board.close(done));
    }
  });
});

describe('naming the host from inside the container', () => {
  it('remaps a loopback agent URL to the host, keeping the scheme, port and path', () => {
    // The request is made in the container, where `localhost` is the container. A person who
    // wrote `localhost` in a browser meant their own machine, and the gateway is how they say so.
    const { url, rewritten } = resolveAgentTarget(new URL('http://localhost:9001/agent'), 'host.docker.internal');
    assert.equal(rewritten, true);
    assert.equal(url.href, 'http://host.docker.internal:9001/agent');

    // Every loopback spelling means the same thing, so every one of them is remapped.
    for (const loop of ['127.0.0.1', '::1', 'localhost']) {
      const target = resolveAgentTarget(new URL(`http://${loop === '::1' ? '[::1]' : loop}:9001/`), 'host.docker.internal');
      assert.equal(target.url.hostname, 'host.docker.internal', `${loop} must be remapped`);
    }

    // A real host is left alone, and so is everything when no gateway is configured — an agent
    // started inside the container must keep reaching `localhost`, which is where it listens.
    assert.equal(resolveAgentTarget(new URL('http://agent.example/'), 'host.docker.internal').rewritten, false);
    assert.equal(resolveAgentTarget(new URL('http://localhost:9001/'), '').rewritten, false);
    assert.equal(hostGateway('  host.docker.internal  '), 'host.docker.internal', 'trimmed like the rest');
  });

  it('refuses a token once the gateway has remapped the hop off this machine', async () => {
    // The rewrite is exactly how a loopback URL becomes a network hop, so the §12 check must run
    // against the *resolved* URL. Testing the original would let the rewrite launder a token out
    // of the loopback exemption and straight onto the wire — the failure the rule exists for.
    const board = createBlackboardServer({ mocks: false });
    await new Promise((ready) => board.listen(0, '127.0.0.1', ready));
    const base = `http://127.0.0.1:${board.address().port}`;

    await setToken('bub_gateway', 'gateway-secret');
    const previous = process.env.BLACKBOARD_HOST_GATEWAY;
    process.env.BLACKBOARD_HOST_GATEWAY = 'host.docker.internal';
    try {
      const response = await fetch(`${base}/api/agent`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ agentUrl: 'http://localhost:9001/agent', bubble: { id: 'bub_gateway' } }),
      });
      assert.equal(response.status, 400, 'the remapped hop is no longer local, so the token is refused');
      assert.match((await response.json()).detail, /gateway/i, 'and the reason says which remap caused it');
    } finally {
      if (previous === undefined) delete process.env.BLACKBOARD_HOST_GATEWAY;
      else process.env.BLACKBOARD_HOST_GATEWAY = previous;
      await setToken('bub_gateway', '');
      await new Promise((done) => board.close(done));
    }
  });
});
