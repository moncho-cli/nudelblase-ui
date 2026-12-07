/**
 * The asset channel's server side: bytes in, the same bytes out, at a stable URI.
 *
 * This is the check that a dropped file is actually portable. The defect it guards
 * against is subtle and was real: bytes kept only in the browser behind a `blob:`
 * URL render perfectly in the tab that made them while being unreachable to every
 * other peer, so an agent received an asset reference it could never fetch. A
 * per-tab store passes any test that only looks at the local view.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';

import { isContentId } from '../api/content-store.js';
import { createBlackboardServer } from '../api/server.js';

describe('content store', () => {
  let server;
  let base;

  before(async () => {
    server = createBlackboardServer();
    await new Promise((ready) => server.listen(0, ready));
    base = `http://127.0.0.1:${server.address().port}`;
  });

  after(async () => {
    await new Promise((done) => server.close(done));
  });

  it('stores bytes and serves them back with their media type', async () => {
    const id = `t_${Math.random().toString(36).slice(2, 10)}`;
    const bytes = Buffer.from('a chart, hypothetically');

    const stored = await fetch(`${base}/api/content/${id}`, {
      method: 'POST',
      headers: { 'content-type': 'image/svg+xml', 'x-content-name': 'chart.svg' },
      body: bytes,
    });
    assert.equal(stored.status, 201);

    const meta = await stored.json();
    assert.equal(meta.uri, `/api/content/${id}`, 'the reply names the URI to record');
    assert.equal(meta.bytes, bytes.length, 'the byte count is reported');

    // The URI must be fetchable by anyone the nudelblase is handed to, so this is
    // fetched exactly as another peer would: by URI, over HTTP, with no local state.
    const got = await fetch(`${base}${meta.uri}`);
    assert.equal(got.status, 200);
    assert.match(got.headers.get('content-type'), /image\/svg\+xml/, 'the media type survives');
    assert.equal(await got.text(), bytes.toString(), 'the bytes come back unchanged');
  });

  it('refuses an id that is not a safe filename', async () => {
    // A traversal must be refused, not repaired: the id becomes a filename, and a
    // "cleaned up" traversal is still a traversal.
    for (const bad of ['..', '../../etc/passwd', 'a/b', 'a.b', '', 'x'.repeat(65)]) {
      assert.equal(isContentId(bad), false, `${JSON.stringify(bad)} must be refused`);
    }

    const response = await fetch(`${base}/api/content/${encodeURIComponent('..%2f..%2fpackage.json')}`, {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: 'nope',
    });
    assert.ok(response.status >= 400, `a traversal must not be stored (got ${response.status})`);
  });

  it('answers 404 for content that was never stored', async () => {
    const response = await fetch(`${base}/api/content/t_never_stored`);
    assert.equal(response.status, 404);
    assert.match((await response.json()).error, /no content/i);
  });

  it('refuses an oversized body rather than buffering it without bound', async () => {
    const response = await fetch(`${base}/api/content/t_too_big`, {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream' },
      body: Buffer.alloc(33 * 1024 * 1024),
    });
    assert.equal(response.status, 413);
  });
});
