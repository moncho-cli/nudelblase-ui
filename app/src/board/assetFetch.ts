/**
 * Where an asset's bytes actually are, and how to get them.
 *
 * `PROTOCOL.md` §5 makes an asset a URI and says **a consumer resolves it as given**, a
 * relative one against the origin of *the peer named by `source`* rather than the reader's.
 * A view that hands `asset.uri` straight to `<img src>` gets the second half wrong: the
 * browser resolves it against the board's own origin, so an agent's `/asset/a1` is looked
 * for on the board. This module is that resolution, in one place — and it is the *only* place,
 * so no view code can hand a raw `uri` to a media element or to a download.
 *
 * §5.2 adds the other half. `<img src>` cannot carry an `Authorization` header, so a byte
 * route that wants §9's credential is unreachable from a browser view. The way through is
 * to spend the header on a `fetch` and hand the media a `blob:` URL of the bytes — which
 * also keeps the long-lived token out of the URL, where §5.2 warns it must never go.
 *
 * §5.3 makes the same fetch carry an integrity check and a **cache key**: a `sha256:` URI is
 * a name, not a locator, so the bytes are fetched once and filed under the digest. A document
 * whose digest changed then asks for a key that is not stored, which is a miss, which is a
 * re-fetch from the agent — the comparison is not something a caller has to remember to do.
 * `app/src/board/assetCache.ts` is that store, and this module is the only thing that fills it.
 *
 * The board is a **static client**: it reaches the producing peer itself, and needs no route of
 * its own to draw or save an asset. §5's "whoever creates it serves it" is exactly that.
 */
import { useEffect, useState } from 'react';

import { declaredDigest, isDigestUri, verifySha256 } from '../../../nudelblase/digest.ts';
import { browserCache, cacheKeyFor, cachedBytes, byteSource, type ByteCache, type CachedBytes } from './assetCache.ts';
import { agentEndpoint } from './merge.ts';
import { drawableKind, looksLikeText, type Asset, type Bubble } from './model.ts';

/** A URI that carries its own scheme (`https:`, `blob:`, `data:`) rather than a path. */
const ABSOLUTE = /^[a-z][a-z0-9+.-]*:/i;

/** The byte route a peer serves: the agent's (§5.1) and the holder's content route (§5.1). */
function byteRoute(asset: Partial<Asset>, bubble: Partial<Bubble>, holderOrigin: string): string {
  const id = String(asset.id ?? '');
  // Without an id there is nothing to name the path with, and a route of `/asset/` would be
  // a request for whatever that resolves to — so an unidentifiable asset gets no route at
  // all and is reported unreachable, which is the truth about it.
  if (!id) return '';

  if (asset.source === 'agent') {
    const origin = agentEndpoint(bubble as Bubble)?.origin;
    return origin ? `${origin}/asset/${encodeURIComponent(id)}` : '';
  }
  return holderOrigin ? `${holderOrigin}/api/content/${encodeURIComponent(id)}` : '';
}

/**
 * An asset's URL, absolute.
 *
 * An absolute URI is already the peer's answer and is returned untouched. A relative one is
 * resolved against the origin of whoever creates it (§5): the agent's for `source: 'agent'`,
 * this board's for `source: 'holder'`.
 *
 * A **digest** URI is neither, and that is the point of §5.3: `sha256:9f2c…` says *which*
 * bytes and never *where*. It is resolved through the serving peer's byte route (§5.1) using
 * the asset's `id`, which is the member that names a path — the digest then rides along as
 * the integrity check and the cache key.
 *
 * `holderOrigin` is a parameter so this can be proved in a test, where there is no `window`;
 * it defaults to the page's own origin, which is the board when the board is the reader.
 * A relative agent URI with no `agentUri` to resolve against is left as written, since there
 * is no origin to make it absolute with — the asset is then reported unreachable, which is
 * the truth about an asset whose creator cannot be named.
 */
export function resolveAssetUrl(
  asset: Partial<Asset>,
  bubble: Partial<Bubble>,
  holderOrigin: string = globalThis.location?.origin ?? '',
): string {
  const raw = String(asset.uri ?? '');
  if (isDigestUri(raw)) return byteRoute(asset, bubble, holderOrigin);
  if (!raw || ABSOLUTE.test(raw)) return raw;

  // §5 resolves a relative asset URI against the serving peer's **origin** — not against the
  // endpoint the exchange happens on. An `agentUri` of `http://host:32456/api/agent` must not
  // turn `rev.svg` into `/api/rev.svg`: the origin is `http://host:32456`, and §5.1 says the
  // agent serves its bytes at a route under *that* (the board's is `/api/content/:id`, which is
  // likewise under the board's origin). Using the full `agentUri` as the base dropped its last
  // segment and asked for a path no agent serves — the asset came back unreachable while the
  // poll itself was fine, which is exactly the split this fixes.
  const base = asset.source === 'agent' ? (agentEndpoint(bubble as Bubble)?.origin ?? '') : holderOrigin;
  if (!base) return raw;

  try {
    return new URL(raw, base).href;
  } catch {
    // Not a URI either way: return it so the media's own error is what reports it, rather
    // than this module inventing an address out of an unparseable string.
    return raw;
  }
}

/**
 * Whether this asset needs the §9 credential spent on it to be readable.
 *
 * Only the agent's own bytes can want one, and only when there is a token to spend — and an
 * asset whose URL could not be resolved needs no fetch at all, since there is nowhere to
 * send it.
 */
export function assetNeedsCredential(asset: Partial<Asset>, agentUrl: string, token?: string): boolean {
  return asset.source === 'agent' && Boolean(token) && agentUrl !== '';
}

/** What a fetch needs, injected so the rule can be proved with no network and no browser. */
export interface ByteDeps {
  cache?: ByteCache;
  fetcher?: typeof fetch;
  /**
   * Refuse bytes larger than this. Set only for a **peek** — a fetch made purely to find out
   * what the bytes *are*, where reading a whole large binary to learn it is a zip would be work
   * with nothing to show for it. Ordinary fetches leave it unset and are unbounded.
   */
    maxBytes?: number;
    /**
     * Record, on the stored entry, whether these bytes are text (`CachedBytes.text`).
     *
     * Set by a **peek**, where the caller's whole reason for fetching is that nothing in the
     * document said what the bytes are. The verdict is filed with the bytes so the next render —
     * and every tile after it — reads a flag instead of the file.
     */
    recordText?: boolean;
}

/**
 * How much of a file a **peek** will read to classify it.
 *
 * The same order as the text widget's render cap, because a document bigger than this is not a
 * document this board was going to show anyway. A bound matters more here than elsewhere: the
 * bytes are being read to answer "is this text?", and the answer for anything large is no.
 */
export const SNIFF_MAX_BYTES = 512 * 1024;

/**
 * What a peek needs, as one pure decision — because the two halves are **separate** and
 * conflating them was a real bug.
 *
 * `maxBytes` is about **cost**: it applies only when answering "what are these bytes?" is the
 * *only* reason for the fetch. A credentialed or digest fetch is one the caller asked for
 * outright, so capping it could refuse something it legitimately wanted.
 *
 * `recordText` is about **what the bytes are**, and belongs to every peek regardless of who paid
 * for the fetch. It used to be gated on the cap, and the consequence was exact: with a token in
 * the page — direct mode, which is the default — the fetch was credentialed, so it was not
 * "peek only", so the verdict was never recorded, so `entry.text` stayed `undefined`, so a
 * document the agent attached was never promoted. The network panel showed a good `200` with the
 * right body while the tile stayed a black square.
 */
export function sniffDeps(peeking: boolean, capped: boolean): ByteDeps {
  return {
    ...(capped ? { maxBytes: SNIFF_MAX_BYTES } : {}),
    ...(peeking ? { recordText: true } : {}),
  };
}

/** How much of a file is read to decide whether its bytes are text. See `model.ts#looksLikeText`. */
export const TEXT_SNIFF_BYTES = 4096;

/**
 * An asset's bytes: from the cache, or fetched from the producing peer and then cached.
 *
 * Returns `null` for "no bytes", which is §5.2's *unreachable* — a refusal, a network failure,
 * no route to ask, or a digest that does not match. It never throws and never returns bytes it
 * could not vouch for, because a view that drew unverified bytes under a digest would be
 * claiming an integrity it never checked.
 *
 * The order is what makes the digest a cache key rather than a decoration: the wanted key is
 * computed from the document as it is *now*, so bytes filed under a previous digest are simply
 * not what is being asked for, and the miss sends us back to the agent.
 */
export async function assetBytes(
  asset: Partial<Asset>,
  bubble: Partial<Bubble>,
  token?: string,
  deps: ByteDeps = {},
): Promise<CachedBytes | null> {
  const resolved = resolveAssetUrl(asset, bubble);
  const key = cacheKeyFor(asset, resolved);
  // Nothing to file bytes under: no digest and no address. Asking the network anyway would be
  // a request for the board's own origin, which is the bug this module exists to prevent.
  if (!key) return null;

  const cache = deps.cache ?? browserCache();
  const cached = await cache.get(key);
  if (byteSource(asset, resolved, cached) === 'cache' && cached) {
    // A hit still owes the verdict if this fetch is the one that was going to settle it and the
    // entry predates the question — a download fills the cache without ever asking. Filing the
    // answer once is what keeps a later render from reading the file again.
    if (!deps.recordText || cached.text !== undefined) return cached;
    const judged = { ...cached, text: await looksLikeText(await cached.blob.slice(0, TEXT_SNIFF_BYTES).arrayBuffer()) };
    await cache.put(judged);
    return judged;
  }

  const credentialed = assetNeedsCredential(asset, resolved, token);
  const headers = credentialed ? { authorization: `Bearer ${token}` } : undefined;

  let response: Response;
  try {
    response = await (deps.fetcher ?? fetch)(resolved, { headers });
  } catch {
    return null;
  }
  if (!response.ok) return null;

  // A peek asks "is this text?" of bytes it has not read yet, so the peer's own length is
  // checked before the body is pulled — and the body itself after, for a peer that sends no
  // length. Either way the answer is "not text we show", which is the glyph the tile already drew.
  const declaredLength = Number(response.headers?.get?.('content-length') ?? '');
  if (deps.maxBytes && declaredLength > deps.maxBytes) {
    void response.body?.cancel?.();
    return null;
  }

  const blob = await response.blob();
  if (deps.maxBytes && blob.size > deps.maxBytes) return null;

  // §5.3: a digest that cannot be verified is reported unreachable, never drawn. `null` is
  // "could not check" — no WebCrypto, or a digest that is not one — and it is treated the same
  // way as a mismatch rather than as a pass.
  const digest = declaredDigest(asset);
  if (digest !== null && (await verifySha256(await blob.arrayBuffer(), digest)) !== true) return null;

  // The bytes are the asset's own; `bytes` in the document is a producer's hint and stays as the
  // producer wrote it (§5.3 forbids writing fetched bytes back into the document — and the cache
  // is not the document, so the two rules do not collide).
  const entry = cachedBytes(key, blob, {
    mediaType: response.headers?.get?.('content-type') ?? '',
    name: String(asset.label ?? '') || String(asset.id ?? ''),
    ...(deps.recordText === true
      ? { text: await looksLikeText(await blob.slice(0, TEXT_SNIFF_BYTES).arrayBuffer()) }
      : {}),
  });
  await cache.put(entry);
  return entry;
}

/** The object URL holding an asset's bytes, or `null` when it has none. */
export async function assetBlobUrl(
  asset: Partial<Asset>,
  bubble: Partial<Bubble>,
  token?: string,
  deps: ByteDeps = {},
): Promise<{ url: string; entry: CachedBytes } | null> {
  const entry = await assetBytes(asset, bubble, token, deps);
  if (!entry) return null;
  return { url: URL.createObjectURL(entry.blob), entry };
}

export interface AssetBytes {
  /** What the media should load: the resolved URL, or a fresh `blob:` for a fetched one. */
  url: string;
  /** True when the bytes could not be had — §5.2's "unreachable", never rendered as present. */
  broken: boolean;
  /** The bytes themselves, when they were fetched and are cached. A download serves these. */
  entry: CachedBytes | null;
}

const NO_BYTES: AssetBytes = { url: '', broken: false, entry: null };

/**
 * The bytes an asset draws, fetched when — and only when — the credential or the digest is.
 *
 * A public asset still streams: the URL goes to `<img src>` and the browser fetches it with its
 * own cache, which is cheaper than pulling a picture through JavaScript to draw the same pixels.
 * An agent asset with a token, or any asset with a digest, is fetched here instead — and the
 * media is handed an object URL of the reply, revoked when the asset, its URL or the token
 * changes and on unmount, so a board that polls does not leak one per tick.
 *
 * `enabled` is the caller saying the bytes are wanted at all — a `capability` asset (§5.4) is
 * declared, not drawn, and loading a definition is the privileged act the credential gates,
 * so the view does not fetch one behind the user's back.
 *
 * A refusal is `broken`, not an exception: §5.2 says a `401` on a byte route is reported
 * unreachable, and an asset that cannot be fetched must never be drawn as though it were.
 */
export function useAssetBytes(
  asset: Partial<Asset>,
  bubble: Partial<Bubble>,
  token?: string,
  enabled = true,
  probe = false,
): AssetBytes {
  const resolved = resolveAssetUrl(asset, bubble);
  const digest = declaredDigest(asset);
  const credentialed = assetNeedsCredential(asset, resolved, token);

  // A **peek**: the caller cannot say what this asset is (`model.ts#kindIsProvisional`), so the
  // bytes are fetched to settle it — and the cache answers when a download already stored them,
  // which is why the content the user can save is also the content the tile can show.
  const peeking = enabled && probe && Boolean(resolved);
  // The *cap* applies only when answering the question is the only reason for the fetch: a
  // credentialed or digest fetch is one the caller asked for outright, and a limit that exists
  // for peeks must not turn it into a refusal.
  const peekOnly = peeking && !credentialed && digest === null;

  const deps = sniffDeps(peeking, peekOnly);

  // A document an agent serves is always read here, even with no credential to spend and no
  // digest to verify. `TextWidget` renders contents by fetching the URI itself, and a bare
  // `fetch`/`<img>` cannot carry §9's `Authorization` — so the one kind that must show its own
  // contents is the one kind that cannot be left to stream. There was a real gap here: with no
  // page-side token (proxy mode) a `text` asset skipped this fetch entirely, and the widget's
  // own request went to the agent's origin uncredentialed and undrawn.
  const ownFetch =
    credentialed ||
    digest !== null ||
    peeking ||
    (asset.source === 'agent' && drawableKind({ kind: asset.kind ?? 'unknown', uri: asset.uri ?? '' }) === 'text');

  const mustFetch = enabled && ownFetch;

  const [fetched, setFetched] = useState<{ url: string; entry: CachedBytes } | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!mustFetch) {
      setFetched(null);
      setFailed(false);
      return;
    }

    let live = true;
    setFailed(false);

        void (async () => {
          const got = await assetBlobUrl(asset, bubble, token, deps);
      if (!live) {
        // The object URL belongs to a run nobody is watching any more; nothing else holds it.
        if (got) URL.revokeObjectURL(got.url);
        return;
      }
      if (!got) {
        setFailed(true);
        return;
      }
      setFetched((previous) => {
        if (previous) URL.revokeObjectURL(previous.url);
        return got;
      });
    })();

    return () => {
      live = false;
    };
  }, [resolved, mustFetch, credentialed, token, digest]);

  if (!resolved) return NO_BYTES;
  return { url: fetched?.url ?? resolved, broken: failed, entry: fetched?.entry ?? null };
}
