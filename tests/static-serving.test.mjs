/**
 * The served view: the shell, its build assets, and the SPA fallback.
 *
 * This is the check that a rebuild cannot silently break. A board that 200s on
 * `/api/board` but fails to hand over the shell or the bundle is a blank page,
 * and nothing else in this suite would notice.
 *
 * The built view lives in `dist/`, which is a build artifact and is not in the
 * repository, so these cases serve a temporary directory of their own rather
 * than depending on `npm run build` having run first.
 */
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';

import { createBlackboardServer } from '../api/server.js';

/** A miniature build output: a shell that references hashed assets. */
async function makeDistDir() {
  const dir = await mkdtemp(join(tmpdir(), 'blackboard-dist-'));
  await mkdir(join(dir, 'assets'), { recursive: true });
  await writeFile(
    join(dir, 'index.html'),
    '<!doctype html><html><body><div id="root"></div>' +
      '<script type="module" src="/assets/index-abc123.js"></script>' +
      '<link rel="stylesheet" href="/assets/index-def456.css"></body></html>',
    'utf8',
  );
  await writeFile(join(dir, 'assets', 'index-abc123.js'), 'export const board = 1;\n', 'utf8');
  await writeFile(join(dir, 'assets', 'index-def456.css'), '.board{display:block}\n', 'utf8');
  return dir;
}

describe('served view', () => {
  let server;
  let base;
  let distDir;

  before(async () => {
    distDir = await makeDistDir();
    server = createBlackboardServer({ distDir });
    await new Promise((ready) => server.listen(0, ready));
    base = `http://127.0.0.1:${server.address().port}`;
  });

  after(async () => {
    await new Promise((done) => server.close(done));
    await rm(distDir, { recursive: true, force: true });
  });

  it('serves the shell at the root as HTML', async () => {
    const response = await fetch(`${base}/`);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /text\/html/);
    assert.match(await response.text(), /id="root"/);
  });

  it('serves every asset the shell references with the right content type', async () => {
    const shell = await (await fetch(`${base}/`)).text();
    const referenced = [...shell.matchAll(/(?:src|href)="([^"]+\.(?:js|css))"/g)].map((match) => match[1]);
    assert.ok(referenced.length >= 2, 'the shell should reference a script and a stylesheet');

    for (const asset of referenced) {
      const response = await fetch(base + asset);
      assert.equal(response.status, 200, `${asset} should be served`);
      assert.ok((await response.text()).length > 0, `${asset} should not be empty`);
    }

    const js = await fetch(`${base}/assets/index-abc123.js`);
    assert.match(js.headers.get('content-type'), /javascript/);
    const css = await fetch(`${base}/assets/index-def456.css`);
    assert.match(css.headers.get('content-type'), /text\/css/);
  });

  it('falls back to the shell for an unknown path instead of 404ing a deep link', async () => {
    const response = await fetch(`${base}/some/deep/link`);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /text\/html/);
    assert.match(await response.text(), /id="root"/);
  });

  it('never lets a traversal escape the served directory', async () => {
    // Encoded so the request line itself is not normalised away before reaching us.
    const response = await fetch(`${base}/..%2f..%2fpackage.json`);
    assert.match(await response.text(), /id="root"/, 'a traversal lands back on the shell, not a real file');
  });

  it('answers a missing build with a usable message rather than a crash', async () => {
    const empty = createBlackboardServer({ distDir: join(distDir, 'does-not-exist') });
    await new Promise((ready) => empty.listen(0, ready));
    const orphan = `http://127.0.0.1:${empty.address().port}`;

    const response = await fetch(`${orphan}/`);
    assert.equal(response.status, 404);
    assert.match((await response.json()).error, /not built yet/);

    await new Promise((done) => empty.close(done));
  });
});
