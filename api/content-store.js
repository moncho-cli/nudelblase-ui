/**
 * Server-side storage for asset bytes.
 *
 * An asset is addressed by `uri`, and the peer that creates it is responsible for
 * serving it. For the board, "the peer" is this server: a file the user drops is
 * written here and given a stable `/api/content/<id>` URI, so the asset is
 * fetchable by anyone the board hands the nudelblase to — including an agent on
 * another host.
 *
 * That is the whole reason this exists. A dropped file used to be kept in the
 * browser's IndexedDB behind a `blob:` URL, which is scoped to the tab that made
 * it: the bytes were real and renderable locally, but no agent could ever fetch
 * them, so a nudelblase carrying one was not portable. Serving bytes from a
 * stable route makes the asset mean the same thing to every peer.
 *
 * Bytes are written as-is beside a small JSON sidecar holding the media type and
 * the original name, because a content route has to answer with a correct
 * `content-type` and the filename is the only hint a caller gave us.
 */
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const CONTENT_DIR = join(process.cwd(), 'data', 'content');

/** Refuse anything larger than this, so a huge drop cannot exhaust the disk. */
export const MAX_CONTENT_BYTES = 32 * 1024 * 1024;

/**
 * An id that is safe to use as a filename.
 *
 * Ids arrive from the client, so they are untrusted: anything outside this
 * alphabet is rejected rather than sanitised, because a "cleaned up" traversal is
 * still a traversal and refusing is easier to reason about than repairing.
 */
export function isContentId(id) {
  return typeof id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(id);
}

const bytesPath = (id) => join(CONTENT_DIR, `${id}.bin`);
const metaPath = (id) => join(CONTENT_DIR, `${id}.json`);

/** Store bytes under `id`. Returns the metadata written. */
export async function putContent(id, bytes, { mediaType = '', name = '' } = {}) {
  if (!isContentId(id)) throw new Error('invalid content id');
  if (bytes.length > MAX_CONTENT_BYTES) throw new Error('content too large');

  await mkdir(CONTENT_DIR, { recursive: true });
  await writeFile(bytesPath(id), bytes);
  const meta = { id, mediaType, name, bytes: bytes.length, createdAt: new Date().toISOString() };
  await writeFile(metaPath(id), JSON.stringify(meta, null, 2), 'utf8');
  return meta;
}

/** Read stored bytes and their metadata, or null when there is nothing under `id`. */
export async function getContent(id) {
  if (!isContentId(id)) return null;
  try {
    const [bytes, rawMeta] = await Promise.all([
      readFile(bytesPath(id)),
      readFile(metaPath(id), 'utf8'),
    ]);
    let meta = {};
    try {
      meta = JSON.parse(rawMeta);
    } catch {
      // A corrupt sidecar must not cost us the bytes; serve them untyped.
      meta = {};
    }
    return { bytes, meta };
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

/** Whether content exists under `id`, without reading the bytes. */
export async function hasContent(id) {
  if (!isContentId(id)) return false;
  try {
    await stat(bytesPath(id));
    return true;
  } catch {
    return false;
  }
}
