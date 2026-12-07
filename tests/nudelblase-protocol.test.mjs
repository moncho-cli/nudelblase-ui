/**
 * The protocol's own contract: version, compatibility, the config split and the
 * channels.
 *
 * These are the rules a peer implements against, so they are proved here rather
 * than in the board's suite: an agent written by someone else needs to be able to
 * trust them without importing anything from `app/`.
 */
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import {
  DEFAULT_PROTOCOL_CONFIG,
  PROTOCOL_CONFIG_KEYS,
  VIEW_CONFIG_KEYS,
  inferAssetKind,
} from '../nudelblase/model.ts';
import {
  CHANNELS,
  PROTOCOL_VERSION,
  PROTOCOL_VERSION_STRING,
  acceptableVersion,
  agentEndpoint,
  describeIncompatibility,
  hasAgent,
  isCompatible,
  parseVersion,
} from '../nudelblase/protocol.ts';

/** A minimal nudelblase, to prove the shape without a board. */
function nudelblase(overrides = {}) {
  return {
    id: 'nud_1',
    version: PROTOCOL_VERSION_STRING,
    x: 0,
    y: 0,
    conversation: { messages: [] },
    assets: [],
    config: { ...DEFAULT_PROTOCOL_CONFIG },
    ...overrides,
  };
}

describe('the realm stands alone', () => {
  // The realm is a protocol, not an app module: an agent written by someone else
  // copies these files and reads them without `app/` existing at all. A single
  // import of something under `app/` would quietly make that untrue, so the
  // dependency is asserted here rather than left to a comment.
  const REALM = new URL('../nudelblase', import.meta.url).pathname;

  it('imports nothing from the app, so it can be copied out and used alone', async () => {
    const offenders = [];
    for (const entry of await readdir(REALM, { withFileTypes: true })) {
      if (!entry.isFile() || !/\.[cm]?[jt]s$/.test(entry.name)) continue;
      const source = await readFile(join(REALM, entry.name), 'utf8');
      for (const match of source.matchAll(/from\s+'([^']+)'/g)) {
        const specifier = match[1];
        // A relative import that climbs out of the realm is the failure mode.
        if (specifier.startsWith('../') || specifier.includes('/app/')) {
          offenders.push(`${entry.name}: ${specifier}`);
        }
      }
    }
    assert.deepEqual(offenders, [], 'the realm must not import from outside itself');
  });
});

describe('protocol version', () => {
  it('parses a semver string into its parts', () => {
    assert.deepEqual(parseVersion('1.2.3'), { major: 1, minor: 2, patch: 3 });
    assert.deepEqual(parseVersion(' 2.0.0 '), { major: 2, minor: 0, patch: 0 });
    assert.deepEqual(parseVersion('1.0.0-beta.1'), { major: 1, minor: 0, patch: 0 });
    assert.deepEqual(parseVersion('0.4.12+build.7'), { major: 0, minor: 4, patch: 12 });
  });

  it('reads the reference version from the one declared string', () => {
    assert.deepEqual(PROTOCOL_VERSION, parseVersion(PROTOCOL_VERSION_STRING));
  });

  it('refuses anything it cannot read as a version', () => {
    for (const bad of ['', '1', '1.2', 'v1.2.3', 'latest', null, undefined, 'one.two.three']) {
      assert.equal(parseVersion(bad), null, `${String(bad)} must not parse`);
    }
  });

  it('decides compatibility on the major alone once past 1.0, so an additive bump still works', () => {
    const at1 = parseVersion('1.3.0');
    assert.equal(isCompatible('1.0.0', at1), true);
    assert.equal(isCompatible('1.9.4', at1), true, 'a minor or patch bump is additive');
    assert.equal(isCompatible('2.0.0', at1), false, 'a major bump is breaking');
    assert.equal(isCompatible('0.1.0', at1), false, 'a pre-1.0 peer is not this protocol');
  });

  it('decides compatibility on major.minor while the major is 0, since nothing is frozen', () => {
    // section 10: pre-1.0 a minor bump MAY break a peer, so major.minor is the contract.
    // Comparing majors alone would accept 0.2.0 as if it were this build's 0.1.0 — the
    // guess the version field exists to prevent. Only a patch bump is additive.
    const at01 = parseVersion('0.1.0');
    assert.equal(isCompatible('0.1.0', at01), true);
    assert.equal(isCompatible('0.1.7', at01), true, 'a patch bump is additive');
    assert.equal(isCompatible('0.2.0', at01), false, 'a pre-1.0 minor bump is breaking');
    assert.equal(isCompatible('1.0.0', at01), false, 'a major bump is breaking');
  });

  it('refuses an unreadable version rather than guessing at its shape', () => {
    assert.equal(isCompatible('not-a-version'), false);
    assert.equal(isCompatible(''), false);
    assert.equal(isCompatible('1'), false);
  });

  it('explains a refusal in terms a peer can act on', () => {
    assert.match(describeIncompatibility('2.0.0'), /version 2\.0\.0/);
    assert.match(describeIncompatibility('2.0.0'), new RegExp(PROTOCOL_VERSION_STRING));
    assert.match(describeIncompatibility('nonsense'), /not a version/);
  });

  it('accepts a document that predates versioning, so it can be stamped on arrival', () => {
    // Refusing an unversioned document would make every older copy unusable; the
    // holder stamps the current version on when it normalises. A version it cannot
    // work with, by contrast, may have changed shape in a way this build would misread.
    assert.deepEqual(acceptableVersion(''), { ok: true, reason: null });
    assert.deepEqual(acceptableVersion(undefined), { ok: true, reason: null });
    assert.equal(acceptableVersion('0.1.4').ok, true, 'a patch ahead is additive');

    const foreign = acceptableVersion('0.2.0');
    assert.equal(foreign.ok, false, 'a pre-1.0 minor bump must be refused');
    assert.match(foreign.reason, /0\.2\.0/, 'names the version that was refused');
    // The reason names what was compared, not just this build's number: while the major is
    // `0` the refusal is on `major.minor`, so a reader is not sent looking at the major,
    // which both sides share. Both versions are interpolated, so nothing hardcodes a release.
    assert.match(foreign.reason, /major\.minor/, 'names the scale it compared on');
    assert.match(foreign.reason, new RegExp(PROTOCOL_VERSION_STRING.replace(/\./g, '\\.')));
  });

  it('keeps the declared protocol version and the project version in step', async () => {
    // A nudelblase carries the *project* semver, so the two drifting apart is a real
    // defect: a document would be stamped with a version the project does not claim.
    // Kept here because nothing else couples a JSON file to the protocol.
    const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
    assert.equal(
      pkg.version,
      PROTOCOL_VERSION_STRING,
      'package.json and PROTOCOL_VERSION_STRING must agree — bump both together',
    );
  });
});

describe('protocol config split', () => {
  it('names every config key as either the protocol or a view, never both', () => {
    const overlap = PROTOCOL_CONFIG_KEYS.filter((key) => VIEW_CONFIG_KEYS.includes(key));
    assert.deepEqual(overlap, [], 'a key cannot belong to both sides');
  });

  it('keeps the keys that make an agent work on the protocol side', () => {
    for (const key of ['agentUri', 'pollMs', 'autoPoll']) {
      assert.ok(PROTOCOL_CONFIG_KEYS.includes(key), `${key} must be a protocol key`);
    }
  });

  it('leaves how a board draws a nudelblase to the view', () => {
    // `tint` and `width` are no longer config keys at all: they are JSON Canvas
    // node fields (`color`, `width`) carried on the node itself.
    for (const key of ['radius', 'layout', 'collapsed', 'locked', 'opacity']) {
      assert.ok(VIEW_CONFIG_KEYS.includes(key), `${key} must be a view key`);
      assert.ok(
        !PROTOCOL_CONFIG_KEYS.includes(key),
        `${key} must not be enforced by the protocol`,
      );
    }
  });});

describe('agent channel', () => {
  it('reads an agent endpoint from the config', () => {
    assert.equal(agentEndpoint({ agentUri: 'http://localhost:9001/agent' })?.toString(), 'http://localhost:9001/agent');
    assert.equal(agentEndpoint({ agentUri: 'https://example.test/agent' })?.href, 'https://example.test/agent');
  });

  it('treats a missing or unusable endpoint as no agent, not as an error', () => {
    assert.equal(agentEndpoint({ agentUri: '' }), null);
    assert.equal(agentEndpoint({ agentUri: '   ' }), null);
    assert.equal(agentEndpoint({ agentUri: 'not a uri' }), null);
    assert.equal(agentEndpoint({ agentUri: 'file:///tmp/agent' }), null);
    assert.equal(agentEndpoint({ agentUri: 'ftp://example.test' }), null);
  });

  it('knows whether a nudelblase has an agent attached', () => {
    assert.equal(hasAgent(nudelblase()), false);
    assert.equal(hasAgent(nudelblase({ config: { ...DEFAULT_PROTOCOL_CONFIG, agentUri: 'http://a.test/' } })), true);
  });
});

describe('channels', () => {
  it('declares both channels the protocol depends on', () => {
    assert.deepEqual(
      CHANNELS.map((channel) => channel.name).sort(),
      ['asset', 'exchange'],
    );
  });

  it('states what the exchange channel guarantees', () => {
    const exchange = CHANNELS.find((channel) => channel.name === 'exchange');
    assert.ok(exchange.guarantees.length >= 4, 'the exchange channel needs real guarantees');
    assert.ok(
      exchange.guarantees.some((line) => /holder always initiates|connects nothing/i.test(line)),
      'the pull direction is the decision that shapes the channel',
    );
    assert.ok(
      exchange.guarantees.some((line) => /twice changes nothing/i.test(line)),
      'idempotence is what lets a peer re-send a reply safely',
    );
  });

  it('states that assets are URIs served by whoever created them', () => {
    const asset = CHANNELS.find((channel) => channel.name === 'asset');
    assert.ok(asset.guarantees.some((line) => /uri/i.test(line)), 'assets are addressed by URI');
    assert.ok(
      asset.guarantees.some((line) => /never rendered as if present|unreachable/i.test(line)),
      'an unfetchable asset must degrade visibly',
    );
  });
});

describe('asset kind', () => {
  it('infers a kind from media type before the URI', () => {
    assert.equal(inferAssetKind('whatever.bin', 'image/png'), 'image');
    assert.equal(inferAssetKind('page.html', 'text/html'), 'iframe');
  });

  it('infers a kind from the URI when there is no media type', () => {
    assert.equal(inferAssetKind('http://a.test/chart.svg'), 'image');
    assert.equal(inferAssetKind('http://a.test/clip.webm'), 'video');
    assert.equal(inferAssetKind('http://a.test/notes.md'), 'text');
    assert.equal(inferAssetKind('http://a.test/page.html'), 'iframe');
    assert.equal(inferAssetKind('opaque-uri'), 'file');
    assert.equal(inferAssetKind(''), 'unknown');
  });

  it('ignores a query string and fragment when inferring', () => {
    assert.equal(inferAssetKind('http://a.test/chart.png?v=2#top'), 'image');
  });
});
