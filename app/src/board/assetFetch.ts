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
 */
import { useEffect, useState } from 'react';

import { agentEndpoint } from './merge.ts';
import type { Asset, Bubble } from './model.ts';

/** A URI that carries its own scheme (`https:`, `blob:`, `data:`) rather than a path. */
const ABSOLUTE = /^[a-z][a-z0-9+.-]*:/i;

/**
 * An asset's URL, absolute.
 *
 * An absolute URI is already the peer's answer and is returned untouched. A relative one is
 * resolved against the origin of whoever creates it (§5): the agent's for `source: 'agent'`,
 * this board's for `source: 'holder'`.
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
  if (!raw || ABSOLUTE.test(raw)) return raw;

  const base = asset.source === 'agent' ? (agentEndpoint(bubble as Bubble)?.href ?? '') : holderOrigin;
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
 * The bytes an asset draws, fetched when — and only when — the credential is needed.
 *
 * A public asset keeps today's path: the URL goes to `<img src>` and the browser streams it.
 * An agent asset with a token is fetched here instead, and the media is handed an object URL
 * of the reply — the object URL is revoked when the asset, its URL or the token changes, and
 * on unmount, so a board that polls does not leak one per tick.
 *
 * A refusal is `broken`, not an exception: §5.2 says a `401` on a byte route is reported
 * unreachable, and an asset that cannot be fetched must never be drawn as though it were.
 */
export function useAssetBytes(
  asset: Partial<Asset>,
  bubble: Partial<Bubble>,
  token?: string,
): AssetBytes {
  const resolved = resolveAssetUrl(asset, bubble);
  const credentialed = assetNeedsCredential(asset, resolved, token);

  const [objectUrl, setObjectUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!credentialed) {
      setObjectUrl(null);
      setFailed(false);
      return;
    }

    let live = true;
    let made: string | null = null;
    setFailed(false);

    void (async () => {
      try {
        const response = await fetch(resolved, { headers: { authorization: `Bearer ${token}` } });
        if (!response.ok) {
          if (live) setFailed(true);
          return;
        }
        const blob = await response.blob();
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
  }, [resolved, credentialed, token]);

  if (!resolved) return NO_BYTES;
  return { url: objectUrl ?? resolved, broken: failed };
}
