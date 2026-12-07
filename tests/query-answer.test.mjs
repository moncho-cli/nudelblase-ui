/**
 * The holder's answers to §6 queries.
 *
 * These import the real `app/src/board/queryAnswer.ts` — Node strips the types itself — so the
 * test exercises what ships. The byte read is a parameter, which is the whole reason these can
 * be proved without a server: the rules decide *what* to answer, and the fetch is a detail
 * supplied from outside.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  MAX_INLINE_BYTES,
  answerFor,
  answerQueries,
  deliverMethod,
  matchSources,
  matchesFor,
  needsAnswer,
  toBase64,
  withoutSentContent,
} from '../app/src/board/queryAnswer.ts';
import { normalizeBubble } from '../app/src/board/factory.ts';

/** A query as an agent sends one, so the fixture is the protocol's own shape. */
function query(overrides = {}) {
  return { id: 'q1', kind: 'fetch', state: 'requested', ...overrides };
}

/** The bytes read, as if the holder had fetched them. */
const reads = (text, contentType = 'text/plain') => async () => ({
  bytes: new TextEncoder().encode(text),
  contentType,
});

describe('query answers: the encoding', () => {
  it('base64-encodes like every other implementation, padding and all', () => {
    // The encoder is written out rather than borrowed (`btoa` cannot carry bytes above 0xFF and
    // `Buffer` does not exist in a browser), so it is checked against the platform's own — the
    // one place a hand-rolled encoder is proved rather than trusted. Lengths 1–4 cover every
    // padding case there is.
    for (const text of ['', 'a', 'ab', 'abc', 'abcd', 'turkey, sprouts, brandy']) {
      const bytes = new TextEncoder().encode(text);
      assert.equal(toBase64(bytes), Buffer.from(bytes).toString('base64'), `"${text}"`);
    }
  });

  it('round-trips bytes that are not text, which is what base64 is for', () => {
    const bytes = new Uint8Array([0, 127, 128, 255, 1, 2, 3]);
    assert.equal(toBase64(bytes), Buffer.from(bytes).toString('base64'));
  });
});

describe('query answers: what a match finds', () => {
  it('searches the label, the uri and the note, case-insensitively', () => {
    const sources = matchSources({
      assets: [
        { id: 'a1', uri: '/api/content/a1', label: 'revenue.csv', kind: 'text' },
        { id: 'a2', uri: '/api/content/a2', label: 'expenses.csv', kind: 'text' },
        { id: 'a3', uri: '/api/content/revenue-notes', label: 'notes', note: 'revenue caveats' },
      ],
    });

    assert.deepEqual(
      matchesFor('revenue', sources).map((match) => match.uri),
      ['/api/content/a1', '/api/content/revenue-notes'],
      'the label and the note are both searched',
    );
    assert.equal(matchesFor('REVENUE', sources).length, 2, 'the search is case-insensitive');
    assert.deepEqual(matchesFor('nothing-like-it', sources), [], 'nothing matched is an empty list');
    assert.deepEqual(matchesFor('   ', sources), [], 'a blank pattern matches nothing, not everything');
  });

  it('searches the loose assets too, so a file the user dropped on the plane is findable', () => {
    // The case this whole kind exists for: a file the user added in the UI that belongs to no
    // Bubble. Leaving loose assets out would make the most obvious thing invisible.
    const sources = matchSources(
      { assets: [{ id: 'a1', uri: '/api/content/a1', label: 'inside.csv' }] },
      [{ id: 'l1', uri: '/api/content/l1', label: 'dropped-on-the-plane.csv' }],
    );
    assert.deepEqual(
      matchesFor('plane', sources).map((match) => match.uri),
      ['/api/content/l1'],
    );
  });

  it('reports the size and kind it knows, so an agent can choose before fetching', () => {
    const [match] = matchesFor('chart', matchSources({
      assets: [{ id: 'a1', uri: '/api/content/a1', label: 'chart.svg', kind: 'image', bytes: 4096 }],
    }));
    assert.deepEqual(match, { uri: '/api/content/a1', label: 'chart.svg', kind: 'image', bytes: 4096 });
  });
});

describe('query answers: what the holder answers', () => {
  it('answers a match with the matches, and never hides "I did not look" behind an empty list', async () => {
    const sources = matchSources({ assets: [{ id: 'a1', uri: '/api/content/a1', label: 'revenue.csv' }] });
    const answered = await answerFor(
      query({ kind: 'match', pattern: 'revenue', uri: undefined }),
      sources,
      { readBytes: reads('') },
    );

    assert.equal(answered.state, 'fulfilled');
    assert.deepEqual(answered.content.matches.map((match) => match.uri), ['/api/content/a1']);
    // The question travels with the answer, because the reply merges by id and a reader of the
    // merged document should see what was asked next to what came back.
    assert.equal(answered.pattern, 'revenue');
  });

  it('refuses a match with no pattern rather than answering every asset', async () => {
    const answered = await answerFor(query({ kind: 'match' }), [], { readBytes: reads('') });
    assert.equal(answered.state, 'refused');
    assert.match(answered.detail, /pattern/);
  });

  it('answers a fetch with the bytes inline, which needs no path between the peers', async () => {
    const answered = await answerFor(
      query({ uri: '/api/content/a1', deliver: 'content' }),
      [],
      { readBytes: reads('turkey, sprouts, brandy') },
    );

    assert.equal(answered.state, 'fulfilled');
    assert.equal(answered.content.base64, Buffer.from('turkey, sprouts, brandy').toString('base64'));
    assert.equal(answered.content.bytes, 23, 'the decoded length, so a truncation is detectable');
    assert.equal(answered.content.contentType, 'text/plain');
  });

  it('reports unreadable bytes as unreachable, with a detail, rather than dropping the query', async () => {
    // §6: a holder that cannot answer MUST say so. A silently dropped query leaves the agent
    // waiting for something that will never arrive.
    const answered = await answerFor(query({ uri: '/api/content/gone' }), [], {
      readBytes: async () => null,
    });
    assert.equal(answered.state, 'unreachable');
    assert.match(answered.detail, /could not be read/);
  });

  it('refuses bytes past its inline limit, naming the size, instead of inlining a payload', async () => {
    const big = 'x'.repeat(MAX_INLINE_BYTES + 1);
    const answered = await answerFor(query({ uri: '/api/content/big' }), [], {
      readBytes: reads(big),
    });
    assert.equal(answered.state, 'refused');
    assert.match(answered.detail, /inline limit/, 'the refusal names the limit');
    assert.equal(answered.content, undefined, 'nothing is inlined past the limit');
  });

  it('refuses a fetch with no uri, and a deliver method this holder does not offer', async () => {
    const noUri = await answerFor(query({ uri: undefined }), [], { readBytes: reads('') });
    assert.equal(noUri.state, 'refused');

    const upload = await answerFor(
      query({ uri: '/api/content/a1', deliver: 'upload', uploadUri: 'http://agent.test/put' }),
      [],
      { readBytes: reads('x') },
    );
    assert.equal(upload.state, 'refused');
    assert.match(upload.detail, /upload/);
  });

  it('answers only the queries that are waiting, and keeps asking one recoverable', async () => {
    assert.equal(needsAnswer(query()), true, 'requested is waiting');
    // §6.3's recovery is this predicate turning true again: an agent that lost the bytes re-issues
    // the same id as `requested`, and the holder answers it a second time.
    for (const state of ['fulfilled', 'refused', 'unreachable']) {
      assert.equal(needsAnswer(query({ state })), false, `${state} is answered`);
    }

    // `normalizeBubble` rather than `createBubble`: a query is not part of what the board
    // creates, it is what an agent sent, so the fixture comes in the way a stored document does.
    const bubble = normalizeBubble({
      x: 0,
      y: 0,
      query: [
        query({ id: 'q1', uri: '/api/content/a1' }),
        query({ id: 'q2', kind: 'match', pattern: 'revenue', uri: undefined, state: 'fulfilled' }),
      ],
    });
    const answers = await answerQueries(bubble, [], { readBytes: reads('done') });
    assert.equal(answers.length, 1, 'the answered query is not answered again');
    assert.equal(answers[0].id, 'q1');
  });
});

describe('query answers: delivering once', () => {
  it('clears content that has been sent, and leaves a re-asked query alone', () => {
    const sent = query({ state: 'fulfilled', content: { base64: 'YWJj', bytes: 3 } });
    const waiting = query({ id: 'q2', state: 'requested', content: { base64: 'eHl6', bytes: 3 } });

    const cleared = withoutSentContent([sent, waiting]);
    assert.equal('content' in cleared[0], false, 'the bytes rode the poll and are gone after it');
    assert.equal(cleared[0].state, 'fulfilled', 'the answer stands; only its payload is dropped');
    // A `requested` query keeps its content: that state is the agent asking again, and clearing
    // it there would empty the very answer recovery just produced.
    assert.deepEqual(cleared[1].content, { base64: 'eHl6', bytes: 3 });
  });

  it('leaves an array with nothing to clear identical, so a poll does not re-render for it', () => {
    const queries = [query({ state: 'fulfilled' }), query({ id: 'q2' })];
    assert.equal(withoutSentContent(queries), queries, 'the same array is returned');
  });

  it('prefers an inline answer for a fetch, since it is the method that needs no path', () => {
    // §6.1's three methods are not equal behind a container: `asset` needs the agent to reach the
    // holder, `upload` needs the holder to reach the agent. `content` needs neither.
    assert.equal(deliverMethod(query({ uri: '/x' })), 'content');
    assert.equal(deliverMethod(query({ uri: '/x', deliver: 'content' })), 'content');
    assert.equal(deliverMethod(query({ uri: '/x', deliver: 'asset' })), 'asset', 'an explicit ask is honoured');
    assert.equal(
      deliverMethod(query({ uri: '/x', deliver: 'upload', uploadUri: 'http://agent.test/put' })),
      'upload',
    );
    // An upload with nowhere to POST is not an upload; the inline answer is the fallback.
    assert.equal(deliverMethod(query({ uri: '/x', deliver: 'upload' })), 'content');
  });
});
