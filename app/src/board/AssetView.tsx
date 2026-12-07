import { useEffect, useState } from 'react';

import { TextWidget } from './TextWidget.tsx';
import { useAssetBytes } from './assetFetch.ts';
import { aspectBox, assetAspect, clampAspect, tileSizeFor } from './geometry.ts';
import {
  drawableKind,
  kindIsProvisional,
  readableScale,
  servedAsText,
  typeSaysNothing,
  type Asset,
  type AssetKind,
  type AssetScale,
  type Bubble,
} from './model.ts';

/**
 * One asset, drawn as a tile inside its Bubble's card.
 *
 * The tile is a plain box in the card's grid: it neither positions itself nor
 * draws a line back to the conversation, because it *is* inside the conversation
 * now. What is left here is the part that is about the asset itself — the media
 * it renders, its label, and the two things a pointer can do to it.
 */
export interface AssetHandlers {
  select: (bubbleId: string, assetId: string) => void;
  remove: (bubbleId: string, assetId: string) => void;
  dragStart: (bubbleId: string, assetId: string, event: React.PointerEvent) => void;
  /** Resize this asset's tile. The panel drives it; the tile only draws the result. */
  scale: (bubbleId: string, assetId: string, scale: AssetScale) => void;
}

interface AssetViewProps {
  asset: Asset;
  bubble: Bubble;
  /** The §9 credential to spend on this Bubble's agent bytes, when there is one. */
  agentToken?: string;
  selected: boolean;
  handlers: AssetHandlers;
}

const SIZE_BY_KIND: Record<Asset['kind'], number> = {
  image: 96,
  video: 112,
  audio: 72,
  iframe: 128,
  text: 96,
  file: 64,
  capability: 72,
  unknown: 64,
};

/**
 * How large this kind is drawn, on the untrusted path.
 *
 * A lookup in a closed table would hand back `undefined` for §5.4's `capability` or for any
 * future kind — and `undefined` reaching the arithmetic is `NaN` reaching CSS, which draws
 * nothing at all. So an unlisted kind falls back to the size every unplaceable thing gets.
 */
function sizeForKind(kind: AssetKind): number {
  return SIZE_BY_KIND[kind] ?? SIZE_BY_KIND.unknown;
}

/**
 * Whether a kind is a **declaration** rather than bytes to show.
 *
 * §5.4 makes a `capability` an asset whose definition is loaded and invoked, not rendered. A
 * view therefore draws a tile for it and does not fetch: the fetch is the privileged act the
 * §5.2 credential gates, and spending it because a Bubble scrolled into view is exactly the
 * "presence is not permission" rule (§5.4) being broken.
 */
function declaresRatherThanShows(kind: AssetKind): boolean {
  return kind === 'capability';
}

export function AssetView({ asset, bubble, agentToken, selected, handlers }: AssetViewProps) {
  const [broken, setBroken] = useState(false);

  /**
   * What to **draw** this as, which is not always the `kind` it declares.
   *
   * `PROTOCOL.md` §5 keeps the vocabulary open and a peer MUST NOT refuse an unrecognised
   * kind, so a producer may send a word this view has never heard of — a live agent sent
   * `document` for a `.txt` file, and the tile came out as a three-letter glyph on an asset
   * that was perfectly readable text. The declared `kind` stays on the asset untouched, for
   * identity and for the round trip back to the agent; only the drawing decides by the URI.
   * The rule is `app/src/board/model.ts#drawableKind`.
   */
  const declared = drawableKind(asset);
  // A capability is declared, not drawn, so its bytes are not wanted until something
  // *invokes* it — which is not a thing this board does yet (§5.4, and PROTOCOL.md §16).
  const wantsBytes = !declaresRatherThanShows(declared);

  // An agent asset whose `kind` *and* URI both say nothing — a `document` on §5.1's
  // extensionless `/asset/<id>` route — still has one word left about it: the type its bytes
  // were served as. So the fetch doubles as a **peek**, and where a download has already
  // stored the bytes the cache answers it, which is why what the user can save is also what
  // the tile can show.
  const probe = kindIsProvisional(asset);
  const bytes = useAssetBytes(asset, bubble, agentToken, wantsBytes, probe);
  const url = bytes.url;

  // The bytes outrank the guess this time, in the order of how much each tells us. A peer that
  // *said* `text/plain` was describing its own file, so that is taken at its word. A peer that
  // said `application/octet-stream` — which is what an extensionless `/asset/<id>` route gets
  // from a server with no extension to guess from — said nothing at all, and the bytes are then
  // the only witness: `entry.text` is what reading their opening decided.
  const entry = bytes.entry;
  const servedText =
    probe &&
    entry !== null &&
    (servedAsText(entry.mediaType) || (typeSaysNothing(entry.mediaType) && entry.text === true));
  const drawAs: AssetKind = servedText ? 'text' : declared;
  const size = asset.width || sizeForKind(drawAs);
  // The size this tile is *drawn* at, which lifts a document the agent attached without stating
  // a scale — otherwise a perfectly readable file arrives as a 1× glyph (`model.ts#readableScale`).
  const scale = readableScale(asset);

  /**
   * The shape the card is drawn in.
   *
   * Seeded from whatever the document already states, then replaced by the *measured* size
   * of the element that actually loaded. The measurement is the one that matters: a recorded
   * size is a hint a producer may have guessed, and an SVG chart carries a `width`/`height`
   * its drawing need not honour — so the bytes on screen outrank the hint about them. If the
   * media never says (a broken tile, a kind with no intrinsic size) the seed stands and the
   * card keeps a shape rather than collapsing.
   */
  const [aspect, setAspect] = useState(() => assetAspect({ ...asset, kind: drawAs }));

  // A different asset is a different shape; nothing about the last one should linger.
  useEffect(() => setAspect(assetAspect({ ...asset, kind: drawAs })), [asset.id, drawAs, asset.width, asset.height]);

  const measure = (naturalWidth: number, naturalHeight: number) => {
    if (naturalWidth > 0 && naturalHeight > 0) setAspect(clampAspect(naturalWidth / naturalHeight));
  };

  // The card's own box, solved here rather than left to CSS. `aspect-ratio` cannot do it:
  // it is ignored whenever both sides are definite, and a card has to *fit* the square tile
  // the geometry gave it — which means knowing which side is the short one, and that is
  // arithmetic. `aspectBox` is that arithmetic, and the base rule's inset (`- 18px`) is what
  // the shape is solved against so a wide card is no taller than the plain icon it replaces.
  const cardBox = aspectBox(aspect, tileSizeFor(scale) - 18);

  // A tile is only worth fetching a document into once it is big enough to read one in.
  // A 1x tile is an icon whatever it holds, so the bytes stay unfetched until a scale
  // makes them worth it — see `app/src/board/TextWidget.tsx`. A text tile is deliberately
  // `data-readable`, which is what makes it fill its slot and scroll its own contents
  // (`.asset[data-readable='yes'] .asset__body`, `app/src/styles/assets.css`).
  const roomToRead = drawAs === 'text' && scale >= 2;

  // A URL that changes (blob resolved, or the agent replaced it) deserves a
  // fresh chance to load rather than staying stuck in the broken state.
  useEffect(() => setBroken(false), [url]);

  // §5.2: an unreachable byte route is reported as unreachable, never drawn as present. The
  // fetch's own failure is one way to be unreachable; the media failing to load is the other.
  const unreachable = broken || bytes.broken;

  return (
    <div
      className={`asset asset--${drawAs}${selected ? ' is-selected' : ''}`}
      data-readable={roomToRead ? 'yes' : 'no'}
      style={{
        ['--asset-tint' as string]: bubble.color,
        // The shape as data, for anything that wants to read it, and the box itself below.
        ['--asset-aspect' as string]: String(aspect),
      }}
      data-asset-id={asset.id}
      data-source={asset.source}
      title={asset.note ?? asset.uri}
      onPointerDown={(event) => {
        // The tile answers the pointer alone: without this the press would reach
        // the card and start a Bubble drag, so the asset could never be pulled
        // out of the Bubble it sits in.
        event.stopPropagation();
        handlers.select(bubble.id, asset.id);
        handlers.dragStart(bubble.id, asset.id, event);
      }}
    >
      <div
        className="asset__body"
        // A readable widget fills its tile and scrolls its own content, so it is the one case
        // that keeps the full square; everything else takes the shape of what it shows.
        style={roomToRead ? undefined : { width: cardBox.width, height: cardBox.height }}
      >
          {drawAs === 'text' ? (
            // A document is its contents, so it is shown rather than described. The
            // `width`/`height` hints are deliberately ignored here: they describe the
            // intrinsic size of a *picture*, and using them would letterbox a text box.
            // The held bytes go in rather than being fetched again — they are the same file,
            // already read once to answer what this asset is (`TextWidget.tsx`).
            <TextWidget url={url} active={roomToRead} blob={bytes.entry?.blob ?? null} />
        ) : drawAs === 'image' && !broken ? (
          <img
            src={url}
            alt={asset.label}
            draggable={false}
            onLoad={(event) => {
              const image = event.currentTarget;
              measure(image.naturalWidth, image.naturalHeight);
            }}
            onError={() => setBroken(true)}
          />
        ) : drawAs === 'video' && !broken ? (
          <video
            src={url}
            width={size}
            muted
            loop
            autoPlay
            playsInline
            onError={() => setBroken(true)}
          />
        ) : drawAs === 'audio' && !broken ? (
          <audio src={url} controls onError={() => setBroken(true)} />
        ) : drawAs === 'iframe' && roomToRead && !broken ? (
          // Only at a readable size, and never auto-fetched at 1x: an iframe is a whole
          // document with its own scripts, so the bytes are the user's to spend.
          <iframe
            src={url}
            title={asset.label}
            sandbox="allow-scripts"
            referrerPolicy="no-referrer"
            onError={() => setBroken(true)}
          />
        ) : (
          <span className="asset__glyph" aria-hidden="true">
            {drawAs === 'file' || drawAs === 'unknown' ? '•' : drawAs.slice(0, 3)}
          </span>
        )}
      </div>

      <div className="asset__label">
        <span className="asset__name">{asset.label}</span>
        {asset.source === 'agent' && <span className="asset__badge">agent</span>}
        {unreachable && <span className="asset__badge asset__badge--bad">unreachable</span>}
      </div>

      {selected && (
        <button
          type="button"
          className="asset__remove"
          title={`Remove ${asset.label}`}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation();
            handlers.remove(bubble.id, asset.id);
          }}
        >
          ×
        </button>
      )}
    </div>
  );
}
