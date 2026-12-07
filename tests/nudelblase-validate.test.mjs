/**
 * The protocol's validation suite: proof that the shipped validator accepts what
 * conforms and refuses what does not.
 *
 * These matter more than most tests here, because the validator is the thing an
 * outside agent author runs. A validator that passes a malformed reply is worse
 * than none at all: it tells an implementer they are correct when they are not.
 * Every refusal below therefore also checks *where* and *why* it refused, not just
 * that it did.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { DEFAULT_PROTOCOL_CONFIG, inferAssetKind } from '../nudelblase/model.ts';
import { PROTOCOL_VERSION, PROTOCOL_VERSION_STRING } from '../nudelblase/protocol.ts';
import {
  assertValid,
  describeResult,
  validateAsset,
  validateAssets,
  validateNudelblase,
  validateOneMessage,
  validateProtocolConfig,
  validateReply,
} from '../nudelblase/validate.ts';

/** A conforming nudelblase, as a holder would send one. */
function nudelblase(overrides = {}) {
  return {
    id: 'nud_1',
    version: PROTOCOL_VERSION_STRING,
    x: 120,
    y: -40,
    conversation: { messages: [] },
    assets: [],
    config: { ...DEFAULT_PROTOCOL_CONFIG },
    ...overrides,
  };
}

/** The paths a result complained about, for asserting on location. */
const pathsOf = (result) => result.issues.map((issue) => issue.path);
const errorsOf = (result) => result.issues.filter((issue) => issue.severity === 'error');
const warningsOf = (result) => result.issues.filter((issue) => issue.severity === 'warning');

describe('validate: a whole nudelblase', () => {
  it('accepts a conforming nudelblase with no issues at all', () => {
    const result = validateNudelblase(nudelblase());
    assert.equal(result.ok, true);
    assert.deepEqual(result.issues, [], 'a clean document must not even warn');
  });

  it('accepts one carrying assets and a conversation', () => {
    const result = validateNudelblase(
      nudelblase({
        conversation: {
          messages: [{ id: 'm1', role: 'user', text: 'chart this', createdAt: new Date().toISOString() }],
        },
        assets: [
          {
            id: 'a1',
            kind: 'image',
            uri: 'http://localhost:9001/chart.svg',
            label: 'chart.svg',
            angle: 90,
            distance: 210,
            width: 96,
            height: 96,
            source: 'agent',
            createdAt: new Date().toISOString(),
          },
        ],
      }),
    );
    assert.equal(result.ok, true, describeResult(result));
  });

  it('names the field and the reason when something is missing', () => {
    const result = validateNudelblase({ ...nudelblase(), id: '' });
    assert.equal(result.ok, false);
    assert.deepEqual(pathsOf(result), ['id']);
    assert.match(result.issues[0].message, /non-empty/);
  });

  it('refuses a document that is not an object at all', () => {
    for (const bad of [null, undefined, 42, 'a nudelblase', []]) {
      const result = validateNudelblase(bad);
      assert.equal(result.ok, false, `${JSON.stringify(bad)} must be refused`);
      assert.equal(result.issues[0].path, '', 'a whole-document failure points at the root');
    }
  });

  it('requires a readable version and locates the failure at `version`', () => {
    const result = validateNudelblase({ ...nudelblase(), version: 'latest' });
    assert.equal(result.ok, false);
    assert.deepEqual(pathsOf(result), ['version']);
    assert.match(result.issues[0].message, /semver/);
  });

  it('refuses a foreign major, and accepts a higher minor of its own', () => {
    const foreign = validateNudelblase({ ...nudelblase(), version: '2.0.0' }, PROTOCOL_VERSION);
    assert.equal(foreign.ok, false);
    assert.match(errorsOf(foreign)[0].message, /version 2\.0\.0/);

    // Pre-1.0 a patch bump is the additive one; a minor bump is breaking (PROTOCOL.md section 10),
    // which is the case that makes this differ from a bare major compare.
    const ahead = validateNudelblase({ ...nudelblase(), version: '0.1.9' }, PROTOCOL_VERSION);
    assert.equal(ahead.ok, true, describeResult(ahead));

    const breaking = validateNudelblase({ ...nudelblase(), version: '0.2.0' }, PROTOCOL_VERSION);
    assert.equal(breaking.ok, false, 'a pre-1.0 minor bump may break a peer');
  });
  it('requires a numeric position, since a nudelblase is positioned', () => {
    const result = validateNudelblase({ ...nudelblase(), x: 'left', y: Number.NaN });
    assert.equal(result.ok, false);
    assert.deepEqual(pathsOf(result).sort(), ['x', 'y']);
  });

  it('requires the three parts to be present and of the right type', () => {
    const result = validateNudelblase({ ...nudelblase(), conversation: null, assets: 'none' });
    assert.equal(result.ok, false);
    assert.deepEqual(pathsOf(result).sort(), ['assets', 'conversation']);
  });

  it('validates every message and locates the bad one by index', () => {
    const result = validateNudelblase(
      nudelblase({
        conversation: {
          messages: [
            { id: 'm1', role: 'user', text: 'fine', createdAt: new Date().toISOString() },
            { id: 'm2', role: 'robot', text: 'wrong role', createdAt: new Date().toISOString() },
            { id: 'm3', role: 'agent', text: '', createdAt: new Date().toISOString() },
          ],
        },
      }),
    );
    assert.equal(result.ok, false);
    assert.deepEqual(pathsOf(result).sort(), ['conversation.messages[1].role', 'conversation.messages[2].text']);
  });

  it('validates every asset and locates the bad one by index', () => {
    const result = validateNudelblase(
      nudelblase({
        assets: [
          { id: 'a1', uri: 'https://cdn.example/ok.svg', label: 'ok' },
          { id: 'a2', uri: '', label: 'missing uri' },
        ],
      }),
    );
    assert.equal(result.ok, false);
    assert.deepEqual(pathsOf(result), ['assets[1].uri']);
  });

  it('warns — but does not fail — on a duplicated id, which a merge would collapse', () => {
    const result = validateNudelblase(
      nudelblase({
        assets: [
          { id: 'same', uri: 'https://cdn.example/a.svg', label: 'a' },
          { id: 'same', uri: 'https://cdn.example/b.svg', label: 'b' },
        ],
      }),
    );
    assert.equal(result.ok, true, 'a duplicate id is suspicious, not fatal');
    assert.equal(warningsOf(result).length, 1);
    assert.match(warningsOf(result)[0].message, /unique/);
  });

  it('accepts the four agent phases and refuses anything outside them', () => {
    for (const phase of ['idle', 'working', 'error', 'unknown']) {
      const result = validateNudelblase(nudelblase({ state: { phase } }));
      assert.equal(result.ok, true, `"${phase}" is a phase the protocol names`);
    }

    const bad = validateNudelblase(nudelblase({ state: { phase: 'thinking' } }));
    assert.equal(bad.ok, false);
    assert.deepEqual(pathsOf(bad), ['state.phase']);
  });

  it('lets an agent report its own state in a reply, since the holder never writes it', () => {
    const result = validateReply({ state: { phase: 'working', detail: 'running the parser tests' } });
    assert.equal(result.ok, true, describeResult(result));

    // A shape the holder could not draw is still refused, even though it may set the key.
    assert.equal(validateReply({ state: { phase: 'busy' } }).ok, false);
  });

  it('only enforces the protocol config keys, never the view ones', () => {
    // A view may put anything it likes in config; the protocol has no opinion.
    const withViewKeys = nudelblase({
      config: { ...DEFAULT_PROTOCOL_CONFIG, tint: 'not even a colour', width: 'wide', bubblegum: true },
    });
    assert.equal(validateNudelblase(withViewKeys).ok, true, 'view keys are not the protocol\'s business');

    const withBadProtocolKeys = nudelblase({
      config: { ...DEFAULT_PROTOCOL_CONFIG, pollMs: -1, autoPoll: 'yes' },
    });
    const result = validateNudelblase(withBadProtocolKeys);
    assert.equal(result.ok, false);
    assert.deepEqual(pathsOf(result).sort(), ['config.autoPoll', 'config.pollMs']);
  });
});

describe('validate: an agent reply', () => {
  it('accepts an empty reply, which is how an agent says it has nothing to add', () => {
    for (const empty of [undefined, null, {}]) {
      const result = validateReply(empty);
      assert.equal(result.ok, true, `${JSON.stringify(empty)} must be a valid no-op`);
      assert.deepEqual(result.issues, []);
    }
  });

  it('accepts the reference two-beat reply: a note, then a note with an asset', () => {
    const first = validateReply({ conversation: { messages: [{ id: 'm1', role: 'agent', text: 'working on it' }] } });
    assert.equal(first.ok, true, describeResult(first));

    const second = validateReply({
      conversation: { messages: [{ id: 'm2', role: 'agent', text: 'added chart.svg' }] },
      assets: [{ uri: 'http://localhost:9001/chart.svg', label: 'chart.svg', source: 'agent' }],
    });
    assert.equal(second.ok, true, describeResult(second));
  });

  it('accepts a partial asset that only names a URI, since a reply carries changes', () => {
    const result = validateReply({ assets: [{ uri: 'http://localhost:9001/new.png' }] });
    assert.equal(result.ok, true, describeResult(result));
  });

  it('warns rather than fails when a reply tries to set what the holder owns', () => {
    // The merge discards these, so the reply is not dangerous — but the author has
    // misunderstood the protocol, which is worth saying now rather than later.
    const result = validateReply({ x: 999, y: 999, id: 'other', version: '9.9.9' });
    assert.equal(result.ok, true);
    assert.deepEqual(pathsOf(result).sort(), ['id', 'version', 'x', 'y']);
    assert.ok(result.issues.every((issue) => issue.severity === 'warning'));
  });

  it('warns when a reply tries to set a reserved config key', () => {
    const result = validateReply({ config: { locked: false, opacity: 0.01 } });
    assert.equal(result.ok, true);
    assert.deepEqual(pathsOf(result).sort(), ['config.locked', 'config.opacity']);
    assert.ok(result.issues.every((issue) => issue.severity === 'warning'));
  });

  it('refuses a malformed asset inside an otherwise fine reply', () => {
    const result = validateReply({ assets: [{ uri: '  ' }] });
    assert.equal(result.ok, false);
    assert.deepEqual(pathsOf(result), ['assets[0].uri']);
  });

  it('refuses a reply whose parts are the wrong type', () => {
    const result = validateReply({ conversation: 'hello', assets: {} });
    assert.equal(result.ok, false);
    assert.deepEqual(pathsOf(result).sort(), ['assets', 'conversation']);
  });

  it('refuses a reply that is not an object, rather than ignoring it', () => {
    for (const bad of [42, 'a reply', true]) {
      assert.equal(validateReply(bad).ok, false, `${JSON.stringify(bad)} must be refused`);
    }
  });
});

describe('validate: assets and messages on their own', () => {
  it('validates a single asset and reports where and why', () => {
    assert.equal(validateAsset({ id: 'a', uri: 'http://x/y.png' }, 'asset').length, 0);

    const issues = validateAsset({ id: 'a', uri: 'x y.png' }, 'asset');
    assert.equal(issues.length, 1);
    assert.match(issues[0].message, /whitespace/);
  });

  it('flags a blob: URI, which no peer but the creating tab can fetch', () => {
    const issues = validateAsset({ id: 'a', uri: 'blob:http://localhost/abc' }, 'asset');
    assert.equal(issues.length, 1);
    assert.equal(issues[0].severity, 'warning', 'it is legal in a browser, so it warns rather than fails');
  });

  it('accepts a relative URI, which the protocol resolves against the serving peer', () => {
    assert.deepEqual(validateAsset({ id: 'a', uri: '/content/up_1/chart.svg' }, 'asset'), []);
  });

  it('warns on a localhost URI, which resolves to the reader and not the serving peer', () => {
    // §11 names this warning and §5 calls localhost "a trap": the agent publishes an address
    // that is true on its own host and false everywhere else, so the asset is unreachable for
    // a reason the URI does not reveal. It stays legal — hence a warning rather than an error.
    for (const uri of ['http://localhost:9001/a.svg', 'http://127.0.0.1/a.svg', 'https://[::1]/a.svg']) {
      const issues = validateAsset({ id: 'a', uri }, 'asset');
      assert.equal(issues.length, 1, `${uri} must be flagged once`);
      assert.equal(issues[0].severity, 'warning');
      assert.match(issues[0].message, /localhost/);
    }

    // A host that merely contains the word is not loopback, so it must not be caught.
    assert.deepEqual(validateAsset({ id: 'a', uri: 'https://localhost.example/a.svg' }, 'asset'), []);
  });

  it('warns on a large inline data: URI, which travels in the document on every poll', () => {
    const small = `data:image/png;base64,${'A'.repeat(64)}`;
    assert.deepEqual(validateAsset({ id: 'a', uri: small }, 'asset'), [], 'a small inline asset is a convenience');

    const large = `data:image/png;base64,${'A'.repeat(8192)}`;
    const issues = validateAsset({ id: 'a', uri: large }, 'asset');
    assert.equal(issues.length, 1);
    assert.equal(issues[0].severity, 'warning');
    assert.match(issues[0].message, /every poll/);
  });

  it('warns on a config key no side claims, but never on a view key', () => {
    // A view MAY put anything in config (§1.2), so the keys this view itself declares are
    // legitimate and must not be flagged; only a key neither side declares is a stray.
    assert.deepEqual(validateProtocolConfig({ agentUri: 'http://x/api', radius: 8, layout: 'rows' }), []);

    const issues = validateProtocolConfig({ agentUri: 'http://x/api', agnetUri: 'http://x/api' });
    assert.equal(issues.length, 1);
    assert.equal(issues[0].severity, 'warning');
    assert.equal(issues[0].path, 'config.agnetUri');
  });

  it('agrees with the realm on what a URI looks like', () => {
    // The validator and the kind inference must not disagree about the same URI.
    const issues = validateAsset({ id: 'a', uri: 'http://x/y.png', kind: 'image' }, 'asset');
    assert.deepEqual(issues, []);
    assert.equal(inferAssetKind('http://x/y.png'), 'image');
  });

  it('warns rather than fails on a kind it does not recognise, since the vocabulary is open', () => {
    // `PROTOCOL.md` §5: a peer must not refuse an asset for an unrecognised `kind`. The
    // asset is perfectly usable — a view draws its own stand-in — so this is a warning.
    const issues = validateAsset({ id: 'a', uri: 'http://x/y.pdf', kind: 'hologram' }, 'asset');
    assert.equal(issues.length, 1);
    assert.equal(issues[0].severity, 'warning');
    assert.equal(issues[0].path, 'asset.kind');
    assert.match(issues[0].message, /unrecognised/);

    // And it must not sink an otherwise fine document.
    assert.equal(validateNudelblase(nudelblase({ assets: [{ id: 'a1', uri: 'http://x/y.pdf', kind: 'hologram' }] })).ok, true);
  });

  it('warns when a declared kind contradicts the URI', () => {
    const issues = validateAsset({ id: 'a', uri: 'http://x/y.png', kind: 'video' }, 'asset');
    assert.equal(issues.length, 1);
    assert.equal(issues[0].severity, 'warning');
    assert.match(issues[0].message, /disagrees/);
  });

  it('refuses an assets list that is not a list', () => {
    assert.equal(validateAssets('nope').ok, false);
    assert.equal(validateAssets([]).ok, true);
  });

  it('refuses a query that names an unknown kind or state, a fetch with no uri, and a match with no pattern', () => {
    const badKind = validateNudelblase(
      nudelblase({ query: [{ id: 'q1', kind: 'teleport', state: 'requested' }] }),
    );
    assert.equal(badKind.ok, false);
    assert.deepEqual(pathsOf(badKind), ['query[0].kind']);

    const badState = validateNudelblase(
      nudelblase({ query: [{ id: 'q1', kind: 'fetch', uri: 'https://x/a.pdf', state: 'maybe' }] }),
    );
    assert.equal(badState.ok, false);
    assert.deepEqual(pathsOf(badState), ['query[0].state']);

    const noUri = validateNudelblase(nudelblase({ query: [{ id: 'q1', kind: 'fetch', state: 'requested' }] }));
    assert.equal(noUri.ok, false, 'a fetch with nothing to fetch is not a query');
    assert.deepEqual(pathsOf(noUri), ['query[0].uri']);

    // §6.2: a `match` with nothing to search for is the same class of defect as a `fetch`
    // with nothing to fetch — the holder cannot act on it.
    const noPattern = validateNudelblase(nudelblase({ query: [{ id: 'q2', kind: 'match', state: 'requested' }] }));
    assert.equal(noPattern.ok, false, 'a match with nothing to search for is not a query');
    assert.deepEqual(pathsOf(noPattern), ['query[0].pattern']);
  });

  it('accepts a conforming query, and a branch needs neither a uri nor a pattern', () => {
    const fetch = validateNudelblase(
      nudelblase({
        query: [{ id: 'q1', kind: 'fetch', uri: 'https://x/spec.pdf', state: 'requested', why: 'spec' }],
      }),
    );
    assert.equal(fetch.ok, true, describeResult(fetch));

    const branch = validateNudelblase(
      nudelblase({ query: [{ id: 'q2', kind: 'branch', state: 'requested' }] }),
    );
    assert.equal(branch.ok, true, describeResult(branch));
  });

  it('validates the three delivery methods, and an upload with nowhere to POST', () => {
    const content = validateNudelblase(
      nudelblase({ query: [{ id: 'q1', kind: 'fetch', uri: 'sha256:abc', deliver: 'content', state: 'requested' }] }),
    );
    assert.equal(content.ok, true, describeResult(content));

    const badDeliver = validateNudelblase(
      nudelblase({ query: [{ id: 'q1', kind: 'fetch', uri: 'https://x/a.pdf', deliver: 'teleport', state: 'requested' }] }),
    );
    assert.equal(badDeliver.ok, false);
    assert.deepEqual(pathsOf(badDeliver), ['query[0].deliver']);

    // §6.1: `upload` means POST to the agent's own route, so a query asking for it without
    // naming one is asking for something impossible.
    const noUploadUri = validateNudelblase(
      nudelblase({ query: [{ id: 'q1', kind: 'fetch', uri: 'https://x/a.pdf', deliver: 'upload', state: 'requested' }] }),
    );
    assert.equal(noUploadUri.ok, false);
    assert.deepEqual(pathsOf(noUploadUri), ['query[0].uploadUri']);
  });

  it('refuses `content` on a requested query, since an answer is not a question (§6.3)', () => {
    const contradictory = validateNudelblase(
      nudelblase({
        query: [
          { id: 'q1', kind: 'fetch', uri: 'https://x/a.pdf', state: 'requested', content: { base64: 'AAA=' } },
        ],
      }),
    );
    assert.equal(contradictory.ok, false);
    assert.deepEqual(pathsOf(contradictory), ['query[0].content']);
  });

  it('refuses a `content` that carries nothing, and accepts both of the things it may carry', () => {
    // §6.3: `content` exists to carry bytes or matches. An empty one would let a holder say
    // `fulfilled` while handing over nothing, which reads to the agent exactly like an answer
    // that never arrived — so it is the one shape worth refusing.
    const empty = validateNudelblase(
      nudelblase({ query: [{ id: 'q1', kind: 'fetch', uri: 'https://x/a.pdf', state: 'fulfilled', content: {} }] }),
    );
    assert.equal(empty.ok, false);
    assert.deepEqual(pathsOf(empty), ['query[0].content']);

    const bytes = validateNudelblase(
      nudelblase({
        query: [{ id: 'q1', kind: 'fetch', uri: 'https://x/a.pdf', state: 'fulfilled', content: { base64: 'AAA=', bytes: 3 } }],
      }),
    );
    assert.equal(bytes.ok, true, describeResult(bytes));

    const matches = validateNudelblase(
      nudelblase({
        query: [
          {
            id: 'q2',
            kind: 'match',
            pattern: 'revenue',
            state: 'fulfilled',
            content: { matches: [{ uri: 'https://board.test/api/content/a1', label: 'revenue.csv' }] },
          },
        ],
      }),
    );
    assert.equal(matches.ok, true, describeResult(matches));

    const matchWithoutUri = validateNudelblase(
      nudelblase({
        query: [{ id: 'q2', kind: 'match', pattern: 'x', state: 'fulfilled', content: { matches: [{ label: 'nameless' }] } }],
      }),
    );
    assert.equal(matchWithoutUri.ok, false, 'a match that does not say where it matched is useless');
    assert.deepEqual(pathsOf(matchWithoutUri), ['query[0].content.matches[0].uri']);
  });

  it('requires a query to name itself, since the id is what it merges on', () => {
    const result = validateNudelblase(
      nudelblase({ query: [{ kind: 'fetch', uri: 'https://x/a.pdf', state: 'requested' }] }),
    );
    assert.equal(result.ok, false);
    assert.deepEqual(pathsOf(result), ['query[0].id']);
  });

  it('validates a lone message, for an agent checking its own note', () => {
    assert.equal(validateOneMessage({ role: 'agent', text: 'working on it' }).ok, true);
    assert.equal(validateOneMessage({ role: 'agent' }).ok, false);
  });
});

describe('validate: the reporting helpers', () => {
  it('assertValid throws a message naming every defect, not just the first', () => {
    const result = validateNudelblase({ ...nudelblase(), id: '', x: 'left' });
    assert.throws(
      () => assertValid(result, 'the nudelblase'),
      (error) => {
        assert.match(error.message, /the nudelblase does not conform/);
        assert.match(error.message, /id:/);
        assert.match(error.message, /x:/);
        return true;
      },
    );
  });

  it('assertValid passes a conforming document through without throwing', () => {
    assert.doesNotThrow(() => assertValid(validateNudelblase(nudelblase())));
  });

  it('describeResult says OK for a clean document and lists the rest', () => {
    assert.equal(describeResult(validateNudelblase(nudelblase())), 'document: OK');

    const described = describeResult(validateReply({ x: 1 }), 'reply');
    assert.match(described, /^reply: OK — 1 warning\(s\)/);
    assert.match(described, /\[warning\] x:/);
  });

  it('counts errors and warnings apart in the summary', () => {
    const described = describeResult(validateNudelblase({ ...nudelblase(), id: '', assets: [] }), 'doc');
    assert.match(described, /INVALID — 1 error\(s\)/);
  });
});
