/**
 * The board's own `.env` and the example that documents it.
 *
 * The example is a promise to a reader, so it is held to the code rather than trusted: the
 * variables `api/` reads and the variables `.env.example` sets must be the same set. That is
 * the whole point of this file — an example that drifts is worse than none, because it reads
 * as documentation while being wrong.
 *
 * The other two checks are about the loading itself, both properties `api/env.js` claims: a
 * real environment variable wins over the file, and a missing file is not an error.
 */
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';

const ROOT = new URL('..', import.meta.url).pathname;

/**
 * Every `process.env.NAME` read in the api realm, as a set — the board's own knobs.
 *
 * Node's runtime variables (`NODE_*`) are excluded: they are Node's contract, not the board's,
 * and the one this repo reads (`NODE_TEST_CONTEXT`, in `api/env.js`) deliberately must not be
 * documented in the example a user copies — nobody sets it by hand.
 */
async function variablesTheApiReads() {
  const found = new Set();
  for (const entry of await readdir(join(ROOT, 'api'), { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.js')) continue;
    const source = await readFile(join(ROOT, 'api', entry.name), 'utf8');
    for (const match of source.matchAll(/process\.env\.([A-Z0-9_]+)/g)) {
      if (!match[1].startsWith('NODE_')) found.add(match[1]);
    }
  }
  return found;
}

/** Every `NAME=` line in the example, as a set. Comments never count. */
async function variablesTheExampleSets() {
  const text = await readFile(join(ROOT, '.env.example'), 'utf8');
  const found = new Set();
  for (const line of text.split('\n')) {
    const match = /^([A-Z][A-Z0-9_]*)=/.exec(line.trim());
    if (match) found.add(match[1]);
  }
  return found;
}

describe('the board env file', () => {
  it('documents every variable the api reads, and invents none', async () => {
    const read = await variablesTheApiReads();
    const documented = await variablesTheExampleSets();

    const undocumented = [...read].filter((name) => !documented.has(name)).sort();
    const invented = [...documented].filter((name) => !read.has(name)).sort();

    assert.deepEqual(undocumented, [], 'every variable the api reads must be in .env.example');
    assert.deepEqual(invented, [], '.env.example must not document a variable nothing reads');
    assert.ok(documented.size > 0, 'the example must document something');
  });

  it('loads the board env file when it exists, and never overrides the real environment', async () => {
    const { loadEnvFile } = await import('../api/env.js');
    const dir = await mkdtemp(join(tmpdir(), 'board-env-'));
    const file = join(dir, '.env');

    try {
      // A missing file is the ordinary case — every variable has a default — so it is `false`
      // rather than a throw.
      assert.equal(loadEnvFile(join(dir, 'absent.env')), false, 'a missing file is not an error');

      await writeFile(file, 'PROBE_FROM_FILE=file\nPROBE_BOTH=file\n', 'utf8');

      // The variable pre-set here is the one that must survive: `docker -e` is a decision, and
      // a lost token would be a silent failure rather than a visible one.
      const previous = process.env.PROBE_BOTH;
      process.env.PROBE_BOTH = 'environment';
      try {
        assert.equal(loadEnvFile(file), true, 'an existing file is read');
        assert.equal(process.env.PROBE_FROM_FILE, 'file', 'a gap in the environment is filled');
        assert.equal(
          process.env.PROBE_BOTH,
          'environment',
          'a variable already set must win over the file',
        );
      } finally {
        delete process.env.PROBE_FROM_FILE;
        if (previous === undefined) delete process.env.PROBE_BOTH;
        else process.env.PROBE_BOTH = previous;
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('keeps the real env file out of git, so a token cannot be committed', async () => {
    // The board's `.env` may hold `BLACKBOARD_AGENT_TOKEN`, so it is ignored while the example
    // beside it is not. A `.env` that could be committed is a token that eventually is.
    const lines = (await readFile(join(ROOT, '.gitignore'), 'utf8'))
      .split('\n')
      .map((line) => line.trim());
    assert.ok(lines.includes('.env'), '.gitignore must ignore the board\'s .env');
    assert.ok(
      !lines.includes('.env.example') && !lines.includes('!.env.example'),
      'the example is not ignored — it is meant to be committed',
    );
  });
});
