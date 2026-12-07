/**
 * Where an asset's bytes are kept once we have them.
 *
 * `PROTOCOL.md` §5.3 makes a `sha256:` URI **a name and a cache key**: the document carries 64
 * hex characters, and the bytes they name are fetched from the serving peer once. That is the
 * whole reason the digest spelling exists — a poll must not carry a payload, and a reader that
 * has the bytes must not ask for them again on the next tick.
 *
 * So the cache key *is* the digest whenever the document names one, and that single choice buys
 * the property the reader needs: a document whose digest changed asks for a key that is not in
 * the cache, which is a miss, which is a re-fetch from the agent. The stale bytes are still
 * there under the old key and simply are not what was asked for. Nothing has to compare digests
 * by hand, and nothing can quietly serve yesterday's file against today's name.
 *
 * With no digest there is only the URL, so the key is the URL and the browser's own HTTP cache
 * is the freshness rule — a producer that wants invalidation to be exact must name a digest,
 * which is §5.3's advice anyway.
 *
 * ## Why IndexedDB and not memory
 *
 * A board polls. An asset fetched into a React state field dies on the next tick, so the same
 * megabytes would be re-fetched every few seconds; and a reload would start over. The store is
 * therefore the browser's, not the tab's. Where the platform has no IndexedDB — a test under
 * node, a browser with storage disabled — the module degrades to an in-process `Map`, which
 * keeps the *rules* identical and only loses persistence.
 */
import { declaredDigest } from '../../../nudelblase/digest.ts';

/** Bytes we have, and what they were fetched for. */
export interface CachedBytes {
  /** The key these bytes are filed under; see `cacheKeyFor`. */
  key: string;
  blob: Blob;
  /** The type the peer served, so a download can name it. */
  mediaType: string;
  /** A file name to save under, when the producing peer gave one. */
  name: string;
  storedAt: number;
  /**
   * Whether these bytes are text this view can render, decided once when they were stored.
   *
   * Here rather than re-derived per render because the answer is a property of the *bytes*: an
   * agent's extensionless byte route can say nothing about them, so the decision costs a small
   * read of the file's own opening — and paying that on every tick would be the poll's work, not
   * the render's. `undefined` means "not decided yet", which is a legacy entry written before
   * this was recorded; the reader decides then and stores the answer.
   */
  text?: boolean;
}

/**
 * The key an asset's bytes are filed under.
 *
 * A digest when the document names one — §5.3's cache key, and the thing that makes a changed
 * file a miss rather than a silent stale hit. Otherwise the resolved URL, which is all a
 * digest-less asset has to identify itself by.
 *
 * `''` means the asset cannot be cached at all: it has neither a digest nor a URL to resolve,
 * which is the unreachable case, and filing bytes under an empty key would let one unaddressable
 * asset answer for every other one.
 */
export function cacheKeyFor(asset: { uri?: unknown; sha256?: unknown }, resolvedUrl: string): string {
  const digest = declaredDigest(asset);
  if (digest) return `sha256:${digest}`;
  return resolvedUrl ? `url:${resolvedUrl}` : '';
}

/**
 * Where a wanted asset's bytes should come from, given what is already stored.
 *
 * Pure, so the one rule worth proving — that a document naming a different digest does not get
 * the bytes filed under the old one — is proved without a DOM, a network or a disk.
 */
export function byteSource(
  asset: { uri?: unknown; sha256?: unknown },
  resolvedUrl: string,
  cached: { key: string } | null | undefined,
): 'cache' | 'fetch' | 'none' {
  const key = cacheKeyFor(asset, resolvedUrl);
  if (!key) return 'none';
  if (cached && cached.key === key) return 'cache';
  return 'fetch';
}

/** The bytes our own fetch produced, whatever the peer called them. */
export function cachedBytes(
  key: string,
  blob: Blob,
  { mediaType = '', name = '', text }: { mediaType?: string; name?: string; text?: boolean } = {},
): CachedBytes {
  return {
    key,
    blob,
    mediaType: mediaType || blob.type || 'application/octet-stream',
    name,
    storedAt: Date.now(),
    ...(text === undefined ? {} : { text }),
  };
}

/** The subset of the store the caller uses, so a test can pass its own. */
export interface ByteCache {
  get(key: string): Promise<CachedBytes | undefined>;
  put(entry: CachedBytes): Promise<void>;
}

/** A cache that lives in this process only. The fallback, and what a test gets. */
export function memoryCache(): ByteCache {
  const entries = new Map<string, CachedBytes>();
  return {
    async get(key) {
      return entries.get(key);
    },
    async put(entry) {
      entries.set(entry.key, entry);
    },
  };
}

const DB_NAME = 'nudelblase-assets';
const STORE = 'bytes';

/** Open the database once per page, and reuse the promise so two assets share one open. */
let opening: Promise<IDBDatabase | null> | null = null;

function openDatabase(): Promise<IDBDatabase | null> {
  if (opening) return opening;

  opening = new Promise<IDBDatabase | null>((resolve) => {
    const factory = (globalThis as { indexedDB?: IDBFactory }).indexedDB;
    // No IndexedDB is not an error: the caller falls back to memory and everything still works,
    // only without persistence. Refusing would make a storage-less browser unable to draw text.
    if (!factory) return resolve(null);

    let request: IDBOpenDBRequest;
    try {
      request = factory.open(DB_NAME, 1);
    } catch {
      return resolve(null);
    }

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'key' });
    };
    request.onsuccess = () => resolve(request.result);
    // A browser that refuses the database (private mode, quota, a corrupt store) must not take
    // the board down with it; the caller degrades exactly as it does when there is none at all.
    request.onerror = () => resolve(null);
  });

  return opening;
}

/**
 * The browser's byte cache, or the in-process one when the browser will not give us a database.
 *
 * Every call falls back rather than throwing, because the only thing at stake is whether bytes
 * are fetched again — which is a cost, never a correctness.
 */
export function browserCache(): ByteCache {
  const fallback = memoryCache();

  return {
    async get(key) {
      const db = await openDatabase();
      if (!db) return fallback.get(key);

      return new Promise<CachedBytes | undefined>((resolve) => {
        try {
          const request = db.transaction(STORE, 'readonly').objectStore(STORE).get(key);
          request.onsuccess = () => {
            const value = request.result as CachedBytes | undefined;
            // A stored entry that lost its blob is not a hit; the caller re-fetches.
            resolve(value?.blob ? value : undefined);
          };
          request.onerror = () => resolve(undefined);
        } catch {
          resolve(undefined);
        }
      });
    },

    async put(entry) {
      const db = await openDatabase();
      if (!db) return fallback.put(entry);

      return new Promise<void>((resolve) => {
        try {
          const transaction = db.transaction(STORE, 'readwrite');
          transaction.objectStore(STORE).put(entry);
          transaction.oncomplete = () => resolve();
          transaction.onerror = () => resolve();
          transaction.onabort = () => resolve();
        } catch {
          resolve();
        }
      });
    },
  };
}
