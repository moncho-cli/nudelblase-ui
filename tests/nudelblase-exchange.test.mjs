/**
 * The exchange channel's contract.
 *
 * These cases are written against the protocol realm alone — no board, no React,
 * no `app/` — because that is the claim being made: an agent can be built and
 * tested against the protocol with nothing else installed. If a rule here needs
 * the board to be true, it is not a protocol rule and does not belong here.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { DEFAULT_PROTOCOL_CONFIG } from '../nudelblase/model.ts';
import {
  REPLY_RESERVED_CONFIG_KEYS,
  mergeAssets,
  mergeMessages,
  mergeReply,
  mergeQueries,
  replyAsset,
  replyMessage,
  replyQuery,
} from '../nudelblase/exchange.ts';
import { PROTOCOL_VERSION_STRING } from '../nudelblase/protocol.ts';

/** A minimal nudelblase, so a case states only what it is about. */
function nudelblase(overrides = {}) {
  return {
    id: 'nud_1',
    version: PROTOCOL_VERSION_STRING,
    x: 100,
    y: 200,
    conversation: { messages: [] },
    assets: [],
    config: { ...DEFAULT_PROTOCOL_CONFIG },
    ...overrides,
  };
}

describe('exchange: messages', () => {
  it('appends a message the holder has not seen', () => {
    const merged = mergeMessages([], [{ id: 'm1', role: 'agent', text: 'working on it' }]);

    assert.equal(merged.length, 1);
    assert.equal(merged[0].text, 'working on it');
    assert.equal(merged[0].role, 'agent');
    assert.ok(merged[0].createdAt, 'a message without a timestamp is given one');
  });

  it('is idempotent: the same reply twice changes nothing', () => {
    const once = mergeMessages([], [{ id: 'm1', role: 'agent', text: 'added such and such' }]);
    const twice = mergeMessages(once, [{ id: 'm1', role: 'agent', text: 'added such and such' }]);

    assert.equal(once.length, 1);
    assert.deepEqual(twice, once);
  });

  it('dedupes by what was said, not only by id', () => {
    // An agent is not obliged to give its notes stable ids, and one that re-sends
    // the same sentence every poll must not grow the conversation.
    const base = mergeMessages([], [{ id: 'm1', role: 'agent', text: 'still going' }]);
    const again = mergeMessages(base, [{ id: 'a-different-id', role: 'agent', text: 'still going' }]);

    assert.equal(again.length, 1);
  });

  it('allows the same words twice under a different role', () => {
    // Deduping on text alone would swallow the user echoing the agent.
    const base = mergeMessages([], [{ id: 'm1', role: 'agent', text: 'done' }]);
    const echoed = mergeMessages(base, [{ id: 'm2', role: 'user', text: 'done' }]);

    assert.equal(echoed.length, 2);
  });

  it('keeps the holder order and appends new messages at the end', () => {
    const base = mergeMessages([], [{ id: 'm1', role: 'user', text: 'first' }]);
    const merged = mergeMessages(base, [
      { id: 'm3', role: 'agent', text: 'third' },
      { id: 'm2', role: 'agent', text: 'second' },
    ]);

    assert.deepEqual(merged.map((m) => m.text), ['first', 'third', 'second']);
  });

  it('ignores an entry with no text rather than adding a blank', () => {
    const merged = mergeMessages([], [{ id: 'm1', role: 'agent' }, { role: 'agent', text: 42 }]);

    assert.deepEqual(merged, []);
  });

  it('treats an unknown role as the user, never as the agent', () => {
    // Guessing "agent" would let a malformed reply forge the user's own words.
    const merged = mergeMessages([], [{ id: 'm1', role: 'root', text: 'hi' }]);

    assert.equal(merged[0].role, 'user');
  });
});

describe('exchange: assets', () => {
  it('appends an asset the holder does not have', () => {
    const merged = mergeAssets([], [{ uri: 'http://localhost:9000/chart.svg' }]);

    assert.equal(merged.length, 1);
    assert.equal(merged[0].uri, 'http://localhost:9000/chart.svg');
    assert.equal(merged[0].source, 'agent', 'an asset from a reply comes from the agent');
  });

  it('updates an existing asset in place rather than appending a twin', () => {
    const first = mergeAssets([], [{ id: 'a1', uri: 'a.png' }]);
    const updated = mergeAssets(first, [{ id: 'a1', uri: 'a.png', note: 'ready' }]);

    assert.equal(updated.length, 1);
    assert.equal(updated[0].note, 'ready');
  });

  it('keeps what a partial update left out instead of blanking it', () => {
    // A reply carries what changed. An update that names only the note must not
    // wipe the URI or reset the placement the holder already has.
    const base = mergeAssets([], [
      { id: 'a1', uri: 'http://localhost:9000/a.png', label: 'a.png', distance: 240, angle: 90 },
    ]);
    const patched = mergeAssets(base, [{ id: 'a1', note: 'ready' }]);

    assert.equal(patched[0].uri, 'http://localhost:9000/a.png');
    assert.equal(patched[0].label, 'a.png');
    assert.equal(patched[0].distance, 240);
    assert.equal(patched[0].angle, 90);
  });

  it('is idempotent for a repeated asset reply', () => {
    const once = mergeAssets([], [{ id: 'a1', uri: 'a.png' }]);
    const twice = mergeAssets(once, [{ id: 'a1', uri: 'a.png' }]);

    assert.deepEqual(twice, once);
  });

  it('keeps the holder order and appends new assets after them', () => {
    const base = mergeAssets([], [{ id: 'a1', uri: 'one.png' }]);
    const merged = mergeAssets(base, [{ id: 'a2', uri: 'two.png' }]);

    assert.deepEqual(merged.map((a) => a.uri), ['one.png', 'two.png']);
  });

  it('never lets a reply relabel the holder own asset as its own', () => {
    const base = mergeAssets([], [{ id: 'a1', uri: 'mine.png', source: 'holder' }]);
    const merged = mergeAssets(base, [{ id: 'a1', note: 'annotated' }]);

    assert.equal(merged[0].source, 'holder');
  });
});

describe('exchange: merging a reply', () => {
  it('returns the nudelblase unchanged for a null, empty or unreadable reply', () => {
    const original = nudelblase();
    for (const reply of [null, undefined, {}]) {
      assert.deepEqual(mergeReply(original, reply), original);
    }
    assert.deepEqual(mergeReply(original, 'nonsense'), original);
  });

  it('preserves position and identity against an agent that sends its own', () => {
    const merged = mergeReply(nudelblase(), {
      id: 'someone-else',
      x: 99_999,
      y: 99_999,
      version: '9.9.9',
      conversation: { messages: [replyMessage('added such and such')] },
    });

    assert.equal(merged.id, 'nud_1');
    assert.equal(merged.x, 100);
    assert.equal(merged.y, 200);
    assert.equal(merged.version, PROTOCOL_VERSION_STRING);
    assert.equal(merged.conversation.messages.length, 1);
  });

  it('refuses to let a reply set a reserved config key', () => {
    const merged = mergeReply(nudelblase({ config: { ...DEFAULT_PROTOCOL_CONFIG, locked: true } }), {
      config: { locked: false, opacity: 0, pollMs: 500 },
    });

    assert.equal(merged.config.locked, true, 'lock belongs to the holder');
    assert.equal(merged.config.opacity, undefined, 'opacity belongs to the view');
    assert.equal(merged.config.pollMs, 500, 'pollMs is a protocol key and may be set');
  });

  it('names the reserved keys in one place, so a peer can implement the rule', () => {
    assert.deepEqual([...REPLY_RESERVED_CONFIG_KEYS], ['locked', 'opacity']);
  });

  it('leaves the placement of an appended asset to the view', () => {
    // The protocol merges; it does not lay anything out. A board arranges the
    // assets it draws, so `mergeReply` must not pretend to know a ring radius.
    const merged = mergeReply(nudelblase(), { assets: [replyAsset('http://x/a.png')] });

    assert.equal(merged.assets[0].distance, 0, 'the protocol places nothing');
    assert.equal(merged.assets[0].angle, 0);
  });

  // The holder is one layer above the agent, so validating a reply is the agent's
  // job, not this one's. These cases pin that down as a guarantee: a reply that
  // violates the shape is salvaged where it can be and ignored where it cannot,
  // and is never allowed to corrupt the nudelblase or the holder's own ordering.
  describe('exchange: a malformed reply is salvaged, never trusted or fatal', () => {
    it('never lets a non-list assets field manufacture assets out of characters', () => {
      // `for (const c of 'nope')` walks the string's characters. Without a guard a
      // peer answering with a string where a list belongs would conjure four junk
      // assets, which is the opposite of lenient.
      const merged = mergeReply(nudelblase(), { assets: 'nope' });

      assert.deepEqual(merged.assets, [], 'a string is not a list of assets');
    });

    it('never lets a non-list messages field manufacture messages', () => {
      const merged = mergeReply(nudelblase(), { conversation: { messages: 'hello' } });

      assert.deepEqual(merged.conversation.messages, []);
    });

    it('salvages the usable parts of a reply and ignores the unusable ones', () => {
      const merged = mergeReply(nudelblase(), {
        conversation: { messages: [{ text: 42 }, { text: 'a real note' }] },
        assets: [{ uri: 7 }, { uri: 'http://localhost:9000/ok.svg' }],
        config: 'not an object',
      });

      assert.deepEqual(merged.conversation.messages.map((m) => m.text), ['a real note']);
      assert.equal(merged.assets.length, 1, 'the usable asset survives');
      assert.equal(merged.assets[0].uri, 'http://localhost:9000/ok.svg');
    });

    it('keeps the holder untouched when a reply is a scalar or a list', () => {
      const original = nudelblase();
      for (const reply of [42, true, 'nope', [], [1, 2]]) {
        assert.deepEqual(mergeReply(original, reply), original, `${JSON.stringify(reply)} must be a no-op`);
      }
    });

    it('survives a config that is not an object rather than spreading it', () => {
      const merged = mergeReply(nudelblase(), { config: 42 });

      assert.deepEqual(merged.config, DEFAULT_PROTOCOL_CONFIG, 'the holder config is intact');
    });

    it('salvages an asset that names only a URI, since a patch carries changes', () => {
      const merged = mergeReply(nudelblase(), { assets: [{ uri: 'http://localhost:9000/only.svg' }] });

      assert.equal(merged.assets.length, 1, 'a partial asset is usable');
      assert.equal(merged.assets[0].uri, 'http://localhost:9000/only.svg');
      assert.equal(merged.assets[0].source, 'agent');
    });

    it('replaces the agent state wholesale, so a phase can move without a stale detail', () => {
      const base = mergeReply(nudelblase(), {
        state: { phase: 'working', since: '2026-01-01T00:00:00.000Z', detail: 'running the parser tests' },
      });
      assert.equal(base.state.phase, 'working');

      // A key-by-key merge would leave the old `detail` sitting beside the new `idle`.
      const moved = mergeReply(base, { state: { phase: 'idle', since: '2026-01-01T00:01:00.000Z' } });
      assert.deepEqual(moved.state, { phase: 'idle', since: '2026-01-01T00:01:00.000Z' });
    });

    it('leaves a held state alone when the reply says nothing about it', () => {
      const base = mergeReply(nudelblase(), { state: { phase: 'working' } });
      const merged = mergeReply(base, { conversation: { messages: [{ text: 'still here' }] } });
      assert.equal(merged.state.phase, 'working', 'an agent that does not report keeps its last phase');
    });

    it('ignores a duplicate id in a reply instead of collapsing the holder list', () => {
      // Both entries name `a1`. The second updates the first in place; the holder
      // must still end with one asset, not two or zero.
      const base = mergeReply(nudelblase(), { assets: [{ id: 'a1', uri: 'first.png' }] });
      const merged = mergeReply(base, {
        assets: [
          { id: 'a1', uri: 'second.png' },
          { id: 'a1', uri: 'third.png' },
        ],
      });

    assert.equal(merged.assets.length, 1);
    assert.equal(merged.assets[0].uri, 'third.png', 'the last write wins');
  });
});

describe('exchange: the query channel', () => {
  it('appends a query the holder has not seen', () => {
    const merged = mergeQueries([], [{ id: 'q1', kind: 'fetch', uri: 'https://x/spec.pdf', state: 'requested' }]);

    assert.equal(merged.length, 1);
    assert.equal(merged[0].kind, 'fetch');
    assert.equal(merged[0].state, 'requested');
  });

  it('is idempotent: a re-issued query is the same query, not a twin', () => {
    // The agent has no memory of asking, so it asks again on every poll. The id is
    // what makes the second ask an update to the first rather than a second query.
    const once = mergeQueries([], [{ id: 'q1', kind: 'fetch', uri: 'https://x/spec.pdf' }]);
    const twice = mergeQueries(once, [{ id: 'q1', kind: 'fetch', uri: 'https://x/spec.pdf' }]);

    assert.equal(twice.length, 1);
    assert.deepEqual(twice, once);
  });

  it('keeps the outcome the holder recorded when the agent re-issues the query', () => {
    // This is the piggyback closing: the holder answers the fetch and marks the query
    // fulfilled; the agent sees the outcome on the next poll because its own re-issue
    // does not reset the state it already has.
    const fulfilled = mergeQueries(
      [{ id: 'q1', kind: 'fetch', uri: 'https://x/spec.pdf', state: 'fulfilled' }],
      [{ id: 'q1', kind: 'fetch', uri: 'https://x/spec.pdf', state: 'requested' }],
    );

    assert.equal(fulfilled.length, 1);
    assert.equal(fulfilled[0].state, 'requested', 'the reply is the newer word on its own query');
  });

  it('never lets a reply manufacture a query out of an idless entry', () => {
    const merged = mergeQueries([], [{ kind: 'fetch', uri: 'https://x/spec.pdf' }]);
    assert.deepEqual(merged, [], 'an unkeyable query cannot be merged, so it is dropped');
  });

  it('drops a scalar query field rather than reading characters as queries', () => {
    assert.deepEqual(mergeQueries([], 'nope'), []);
  });

  it('builds a query an agent can hand back', () => {
    const query = replyQuery('fetch', { uri: 'https://x/spec.pdf', why: 'the parser spec' });

    assert.equal(query.kind, 'fetch');
    assert.equal(query.state, 'requested');
    assert.equal(query.uri, 'https://x/spec.pdf');
    assert.ok(query.id, 'a query needs an id to merge onto');
  });

  it('builds a match with the pattern it searches for', () => {
    const query = replyQuery('match', { pattern: 'revenue', why: 'which asset holds the numbers' });

    assert.equal(query.kind, 'match');
    assert.equal(query.pattern, 'revenue');
    assert.equal(query.state, 'requested');
  });

  it('merges a reply carrying queries into the nudelblase', () => {
    const base = mergeReply(nudelblase(), {
      query: [{ id: 'q1', kind: 'branch', state: 'requested', why: 'outgrew one bubble' }],
    });

    assert.equal(base.query.length, 1);
    assert.equal(base.query[0].kind, 'branch');
  });

  it('leaves no query key at all when nobody has asked for anything', () => {
    const merged = mergeReply(nudelblase(), { conversation: { messages: [{ text: 'hello' }] } });
    assert.equal('query' in merged, false, 'absent, not an empty array');
  });

  it('carries the new members through a reply, so an agent can set them all', () => {
    const merged = mergeQueries([], [
      {
        id: 'q1',
        kind: 'fetch',
        uri: 'sha256:9f2c…',
        deliver: 'content',
        uploadUri: 'https://agent.test/upload/q1',
        state: 'requested',
      },
    ]);

    assert.equal(merged[0].deliver, 'content', '§6.1 lets the agent choose how the bytes arrive');
    assert.equal(merged[0].uploadUri, 'https://agent.test/upload/q1');
  });

  it('delivers `content` once: the held bytes are not reinstated by a reply that omits them', () => {
    // §6.3's rule, and the reason it is in the merge rather than only in the validator: the
    // holder answers with `content`, then keeps the `state` and drops the bytes. A fallback
    // that carried the old `content` forward would re-send the payload on every poll, which
    // is exactly the problem §5.3 exists to solve.
    const answered = mergeQueries([], [
      { id: 'q1', kind: 'fetch', uri: 'https://x/a.pdf', state: 'fulfilled', content: { base64: 'AAA=', bytes: 3 } },
    ]);
    assert.deepEqual(answered[0].content, { base64: 'AAA=', bytes: 3 }, 'the answer is on the document');

    const next = mergeQueries(answered, [{ id: 'q1', kind: 'fetch', uri: 'https://x/a.pdf', state: 'fulfilled' }]);
    assert.equal(next[0].state, 'fulfilled', 'the state that says it was answered survives');
    assert.equal('content' in next[0], false, 'the bytes do not ride a second poll');
  });

  it('keeps a match the holder reported, which is an answer rather than bytes', () => {
    const merged = mergeQueries([], [
      {
        id: 'q2',
        kind: 'match',
        pattern: 'revenue',
        state: 'fulfilled',
        content: {
          matches: [{ uri: 'https://board.test/api/content/a1', label: 'revenue.csv', bytes: 18244 }],
        },
      },
    ]);

    assert.equal(merged[0].content.matches.length, 1);
    assert.equal(merged[0].content.matches[0].label, 'revenue.csv');
  });
});
});
