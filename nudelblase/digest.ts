/**
 * Content addresses — `sha256:` URIs, and the bytes that are allowed to satisfy them.
 *
 * `PROTOCOL.md` §5.3 makes a digest a **name and a cache key, never a payload**: a peer that
 * would otherwise inline its bytes publishes them at a byte route (§5.1) and names them by
 * digest instead, so a poll carries 64 hex characters rather than a megabyte. The same value
 * is the integrity check — bytes that do not hash to what the document names are bytes the
 * reader must not draw.
 *
 * Pure, and free of any fetch, so the rule can be proved without a network. The verification
 * is the one place that needs WebCrypto, and it reports "could not check" rather than
 * guessing, because §5.3 treats the two the same way.
 */

/** A `sha256:` URI: the scheme, and a bare lowercase-hex digest. */
const DIGEST_URI = /^sha256:([0-9a-f]{64})$/;

/** A bare sha256 digest: 64 hex characters, nothing else. */
const SHA256_HEX = /^[0-9a-f]{64}$/;

/**
 * Whether a URI is digest-addressed (§5.3) rather than a location.
 *
 * The distinction matters because a digest URI is the one `uri` a peer must not hand to a
 * media element: `sha256:9f2c…` is not somewhere to fetch from, and a `<img src>` that was
 * given it fails for a reason that looks like a broken asset.
 */
export function isDigestUri(uri: unknown): boolean {
  return typeof uri === 'string' && DIGEST_URI.test(uri.trim().toLowerCase());
}

/**
 * The digest a `sha256:` URI names, or `null` when it is not one.
 *
 * Case is folded rather than refused. §5.3 requires lowercase of a *producer*, and a reader
 * that rejected an uppercase digest would be refusing bytes it can verify perfectly well —
 * the rule is written for what is published, not for how strictly a reader may read.
 */
export function digestOfUri(uri: unknown): string | null {
  if (typeof uri !== 'string') return null;
  const match = DIGEST_URI.exec(uri.trim().toLowerCase());
  return match ? match[1] : null;
}

/** Whether a value is a bare sha256 digest. */
export function isSha256Hex(value: unknown): boolean {
  return typeof value === 'string' && SHA256_HEX.test(value.trim().toLowerCase());
}

/** The `sha256:` URI for a bare digest, or `null` when the value is not one. */
export function digestUri(hex: unknown): string | null {
  return isSha256Hex(hex) ? `sha256:${String(hex).trim().toLowerCase()}` : null;
}

/** The digest an asset declares, from either spelling §5.3 gives it. */
export function declaredDigest(asset: { uri?: unknown; sha256?: unknown }): string | null {
  return digestOfUri(asset?.uri) ?? (isSha256Hex(asset?.sha256) ? String(asset.sha256).trim().toLowerCase() : null);
}

/** Lowercase hex, two characters per byte. */
function toHex(bytes: Uint8Array): string {
  let out = '';
  for (const byte of bytes) out += byte.toString(16).padStart(2, '0');
  return out;
}

/**
 * Whether these bytes are the ones a digest names — or `null` for "could not check".
 *
 * `null` is not a third opinion, it is the absence of one, and §5.3 gives it the same
 * consequence as a mismatch: *"a peer that cannot verify the digest MUST report the asset
 * unreachable"*. So a reader with no WebCrypto, or a digest that is not a digest, is not a
 * reader that may draw the bytes — which is why this returns `boolean | null` rather than
 * defaulting either way.
 */
export async function verifySha256(bytes: ArrayBuffer, expected: unknown): Promise<boolean | null> {
  if (!isSha256Hex(expected)) return null;

  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return null;

  try {
    const hash = await subtle.digest('SHA-256', bytes);
    return toHex(new Uint8Array(hash)) === String(expected).trim().toLowerCase();
  } catch {
    // A digest the platform refused to compute tells us nothing about the bytes, which is
    // exactly the "cannot verify" case rather than a verdict on the content.
    return null;
  }
}
