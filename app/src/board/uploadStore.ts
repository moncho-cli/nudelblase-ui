/**
 * Publishing a dropped file as an asset the protocol can address.
 *
 * An asset is a URI and the peer that creates it serves it. When the user drops a
 * file, the *board* is that peer, so the bytes are POSTed to this board's own
 * content route and the nudelblase records the `/api/content/<id>` URI it returns.
 *
 * This replaces an earlier design that kept the bytes in IndexedDB and recorded a
 * `blob:` URL. That URL was scoped to the tab that created it, so the asset
 * rendered locally and was unreachable to everyone else: an agent that received
 * the nudelblase could not fetch the file it referred to. Serving bytes at a
 * stable URI is what makes a nudelblase with a dropped asset actually portable.
 *
 * The id check is mirrored from the server rather than imported: this is browser
 * code and the server's module reaches for `node:fs`, which the view cannot carry.
 * It is a shape check, not the security boundary — the server re-checks and is the
 * gate that matters.
 */

/** The content-id alphabet the server accepts, so an id is safe as a filename. */
export function isContentId(id: string): boolean {
  return typeof id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(id);
}

/** Upload one file and return the URI to record as the asset's `uri`. */
export async function uploadAssetFile(id: string, file: File): Promise<string> {
  if (!isContentId(id)) throw new Error(`unsafe content id: ${id}`);

  const response = await fetch(`/api/content/${encodeURIComponent(id)}`, {
    method: 'POST',
    headers: {
      'content-type': file.type || 'application/octet-stream',
      'x-content-name': encodeURIComponent(file.name),
    },
    body: file,
  });

  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    throw new Error(`upload failed: ${response.status}${detail ? ` ${detail.slice(0, 120)}` : ''}`);
  }

  const result = (await response.json()) as { uri?: string };
  if (!result.uri) throw new Error('upload succeeded but returned no uri');
  return result.uri;
}
