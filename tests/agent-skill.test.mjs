/**
 * The skill's conformance suite.
 *
 * An agent built from `SKILL.md` alone must be able to complete a whole exchange
 * with a holder, so these cases drive the skill's own runner through one: send a
 * nudelblase, take the patch back, merge it, and check the result against the three
 * rules the skill states. If this file passes, the skill is sufficient — no board,
 * no build step and no dependency was involved.
 */
import { strict as assert } from 'node:assert';
import { readFile } from 'node:fs/promises';
import { after, before, describe, it } from 'node:test';

import { mergeReply } from '../nudelblase/exchange.ts';
import { PROTOCOL_VERSION_STRING } from '../nudelblase/protocol.ts';
import { handle, createAgentServer } from '../nudelblase/skill/runner.ts';
import { validateNudelblase, validateReply } from '../nudelblase/validate.ts';

/** A nudelblase as a board would send one: a JSON Canvas group with a live agent. */
function sent(overrides = {}) {
  return {
    id: 'bub_skilltest',
    version: PROTOCOL_VERSION_STRING,
    type: 'group',
    x: 120,
    y: -80,
    width: 320,
    height: 220,
    color: '#6f8cff',
    label: 'Skill test',
    conversation: {
      messages: [{ id: 'msg_1', role: 'user', text: 'draw me something', createdAt: '2024-01-01T00:00:00.000Z' }],
    },
    assets: [],
    config: { agentUri: 'http://localhost:9101/', pollMs: 3000, autoPoll: true },
    ...overrides,
  };
}

/** One exchange: hand the agent a body, get its patch back. */
async function exchange(bubble) {
  const answered = await handle(JSON.stringify({ bubble }));
  return {
    status: answered.status,
    patch: answered.body ? JSON.parse(answered.body) : null,
  };
}

describe('agent skill: the manifest', () => {
  it('names the protocol version it was written against, and accepts exactly that major', async () => {
    const manifest = JSON.parse(
      await readFile(new URL('../nudelblase/skill/manifest.json', import.meta.url), 'utf8'),
    );
    assert.equal(manifest.metadata.protocolVersion, PROTOCOL_VERSION_STRING);
    assert.equal(manifest.protocol.major, 0);
    assert.equal(manifest.protocol.nodeType, 'group');
    // Pre-1.0 the minor is part of the contract (PROTOCOL.md section 10), so the range is
    // pinned to this minor rather than to a whole major.
    assert.match(manifest.protocol.accepts, /^>=0\.1\.0 <0\.2\.0$/);
  });

  it('points at the realm for every rule rather than restating it', async () => {
    // Prose drifts; a reference cannot. Every deterministic claim in the manifest
    // must be a `path#symbol` a reader can open, so the manifest never becomes a
    // second, staler copy of the protocol.
    const manifest = JSON.parse(
      await readFile(new URL('../nudelblase/skill/manifest.json', import.meta.url), 'utf8'),
    );
    const refs = [
      manifest.exchange.patch,
      manifest.exchange.merge,
      manifest.reserved.configKeys,
      manifest.validation.checkOne,
      manifest.validation.assert,
      manifest.assets.shape,
      manifest.assets.helper,
    ];
    for (const ref of refs) {
      assert.match(ref, /^nudelblase\/[\w.-]+\.ts#\w+$/, `${ref} must be a path#symbol reference`);
    }
  });
});

describe('agent skill: a whole exchange', () => {
  it('completes an exchange: a user line, a patch back, a merged result', async () => {
    const bubble = sent();
    const { status, patch } = await exchange(bubble);

    assert.equal(status, 200);
    assertValidOrThrow(validateReply(patch));

    const merged = mergeReply(bubble, patch);
    assert.equal(merged.conversation.messages.length, 2, 'the agent added exactly one note');
    assert.equal(merged.conversation.messages.at(-1).role, 'agent');
    assert.equal(merged.assets.length, 1, 'the agent hung exactly one asset');
    assert.equal(merged.assets[0].uri, '/skill/echo.svg');
  });

  it('leaves the holder in charge of position, identity and the version', async () => {
    const bubble = sent();
    // An agent that tries to move the node or rename the protocol is ignored.
    const { patch } = await exchange(bubble);
    const hostile = { ...patch, x: 9999, y: 9999, id: 'bub_stolen', version: '9.9.9' };
    const merged = mergeReply(bubble, hostile);

    assert.equal(merged.x, 120);
    assert.equal(merged.y, -80);
    assert.equal(merged.id, 'bub_skilltest');
    assert.equal(merged.version, bubble.version);
  });

  it('says nothing when the last word was already its own', async () => {
    // The rule that makes polling safe, and the reason it is cheap to obey: answer
    // only when the newest message is the user's.
    const bubble = sent({
      conversation: {
        messages: [
          { id: 'msg_1', role: 'user', text: 'hi', createdAt: '2024-01-01T00:00:00.000Z' },
          { id: 'msg_2', role: 'agent', text: 'working on: hi', createdAt: '2024-01-01T00:00:01.000Z' },
        ],
      },
    });
    const { status, patch } = await exchange(bubble);
    assert.equal(status, 204, 'nothing to add is a 204');
    assert.equal(patch, null);
  });

  it('stays idempotent: merging the same patch twice changes nothing', async () => {
    const bubble = sent();
    const { patch } = await exchange(bubble);
    const once = mergeReply(bubble, patch);
    const twice = mergeReply(once, patch);

    assert.equal(twice.conversation.messages.length, once.conversation.messages.length);
    assert.equal(twice.assets.length, once.assets.length);
  });
});

describe('agent skill: assets', () => {
  let server;
  let base;

  before(async () => {
    server = createAgentServer();
    await new Promise((resolve) => server.listen(0, resolve));
    base = `http://localhost:${server.address().port}/`;
  });

  after(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  it('serves every URI it names, which is the one asset rule', async () => {
    // "Whoever creates an asset serves it" is only true if the agent does; this is
    // that rule, fetched.
    const response = await fetch(`${base}skill/echo.svg`);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /image\/svg\+xml/);
    assert.match(await response.text(), /<svg/);
  });

  it('round-trips over HTTP, not just through the handler', async () => {
    const bubble = sent({ config: { agentUri: base, pollMs: 3000, autoPoll: true } });
    const response = await fetch(base, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ bubble }),
    });
    assert.equal(response.status, 200);
    const patch = await response.json();
    assertValidOrThrow(validateReply(patch));

    const merged = mergeReply(bubble, patch);
    assertValidOrThrow(validateNudelblase(merged));
  });
});

/** Throw with the realm's own diagnosis, so a failure names the field and the reason. */
function assertValidOrThrow(result) {
  assert.equal(result.ok, true, JSON.stringify(result.issues, null, 2));
}
