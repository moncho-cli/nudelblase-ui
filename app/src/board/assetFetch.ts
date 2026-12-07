/**
 * Where an asset's bytes actually are, and how to get them.
 *
 * `PROTOCOL.md` §5 makes an asset a URI and says **a consumer resolves it as given**, a
 * relative one against the origin of *the peer named by `source`* rather than the reader's.
 * A view that hands `asset.uri` straight to `<img src>` gets the second half wrong: the
 * browser resolves it against the board's own origin, so an agent's `/asset/a1` is looked
 * for on the board. This module is that resolution, in one place.
 *
 * §5.2 adds the other half. `<img src>` cannot carry an `Authorization` header, so a byte
 * route that wants §9's credential is unreachable from a browser view. The way through is
 * to spend the header on a `fetch` and hand the media a `blob:` URL of the bytes — which
 * also keeps the long-lived token out of the URL, where §5.2 warns it must never go.
 *
 * §5.3 makes the same fetch carry an integrity check. A `sha256:` URI is **a name, not a
 * locator**: the document keeps the digest, the bytes are fetched once, and bytes that do
 * not hash to the digest are reported unreachable rather than drawn.
 */
import { useEffect, useState } from 'react';

import { declaredDigest, isDigestUri, verifySha256 } from '../../../nudelblase/digest.ts';
import { agentEndpoint } from './merge.ts';
import type { Asset, Bubble } from './model.ts';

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
 * the integrity check, and `useAssetBytes` spends it.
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

export interface AssetBytes {
  /** What the media should load: the resolved URL, or a fresh `blob:` for a credentialed one. */
  url: string;
  /** True when the bytes could not be had — §5.2's "unreachable", never rendered as present. */
  broken: boolean;
}

const NO_BYTES: AssetBytes = { url: '', broken: false };

/**
 * The bytes an asset draws, fetched when — and only when — the credential or the digest is.
 *
 * A public asset keeps today's path: the URL goes to `<img src>` and the browser streams it.
 * An agent asset with a token is fetched here instead, and the media is handed an object URL
 * of the reply — the object URL is revoked when the asset, its URL or the token changes, and
 * on unmount, so a board that polls does not leak one per tick.
 *
 * A **digest** asset is always fetched, token or not, because the check cannot be done on a
 * URL the browser streamed: §5.3 makes the digest the reader's promise that these are the
 * bytes the document named, and an unverified digest is as unusable as a wrong one.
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
): AssetBytes {
  const resolved = resolveAssetUrl(asset, bubble);
  const digest = declaredDigest(asset);
  const credentialed = assetNeedsCredential(asset, resolved, token);
  const mustFetch = enabled && (credentialed || digest !== null);

  const [objectUrl, setObjectUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!mustFetch) {
      setObjectUrl(null);
      setFailed(false);
      return;
    }

    let live = true;
    let made: string | null = null;
    setFailed(false);

    void (async () => {
      try {
        const headers = credentialed ? { authorization: `Bearer ${token}` } : undefined;
        const response = await fetch(resolved, { headers });
        if (!response.ok) {
          if (live) setFailed(true);
          return;
        }
        const blob = await response.blob();

        // §5.3: a digest that cannot be verified is reported unreachable, never drawn. `null`
        // is "could not check" — no WebCrypto, or a digest that is not one — and it is treated
        // the same way as a mismatch rather than as a pass.
        if (digest !== null && (await verifySha256(await blob.arrayBuffer(), digest)) !== true) {
          if (live) setFailed(true);
          return;
        }

        if (!live) return;
        made = URL.createObjectURL(blob);
        setObjectUrl(made);
      } catch {
        // An unreachable route and a refused one are the same thing to a reader: no bytes.
        if (live) setFailed(true);
      }
    })();

    return () => {
      live = false;
      // The object URL belongs to this effect's run, so it dies with it. Revoking on the
      // *next* run rather than only on unmount is what keeps a polling board from leaking:
      // the token or URL changing makes a new URL and orphans the old one otherwise.
      if (made) URL.revokeObjectURL(made);
    };
  }, [resolved, mustFetch, credentialed, token, digest]);

  if (!resolved) return NO_BYTES;
  return { url: objectUrl ?? resolved, broken: failed };
}
