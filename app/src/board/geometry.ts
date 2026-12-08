/**
 * Pure placement maths for a Bubble. Kept free of React and of the DOM so both
 * the renderer and the tests can call it directly.
 *
 * A Bubble is a **circle**. Its conversation card sits in the **up-left quadrant**, its
 * bottom-right corner on the centre, and its assets go on a **ring** around the centre,
 * in the arc the card leaves free — because a circle is not a box, and a grid of cells
 * inside one puts its own corners outside the rim.
 *
 * The card is a *rectangle in a quadrant*, so which angles it blocks depends on how big
 * it is. That is why `freeArc` **measures** the card's shadow on the ring instead of
 * assuming a fixed arc: a hard-coded arc is a guess about the card's size, and the one
 * it gets wrong is the card it is looking at. The first version of this file assumed
 * 50°…310° and put two of three assets under the card.
 */
import { type Asset, type AssetKind, type Bubble, normalizeAssetScale, readableScale } from './model.ts';

export interface Point {
  x: number;
  y: number;
}

export interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** A rectangle in the circle's own coordinates, which put the centre at (0, 0). */
export interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** An arc of the ring, in degrees clockwise from 12 o'clock. */
export interface Arc {
  start: number;
  span: number;
}

/**
 * The room one icon occupies on the ring: the icon plus the gutter that follows it.
 * The icon drawn inside is smaller (`app/src/styles/assets.css`); this is what the ring has
 * to space out.
 */
export const RING_TILE = 74;

/** The clear air between two neighbouring icons on the ring. */
export const RING_GAP = 14;

/**
 * The tile a loose asset occupies on the board.
 *
 * Larger than a ring icon, because a loose asset is an object in its own right rather
 * than one mark among several, and because it is the only thing telling the user where
 * the drop landed. It is also the box the culling test uses, so a change here is felt
 * by `app/src/board/store.ts#visibleLooseAssets`.
 */
export const LOOSE_TILE = 96;

/**
 * The smallest a Bubble has to look like to be hit-tested. Structural, not `Bubble`,
 * so this stays free of the model: the geometry only needs to know where the centre is,
 * how big the circle is, and that there is something countable in it.
 */
export interface Hittable {
  x: number;
  y: number;
  width: number;
  assets: { length: number };
}

/** Whether a point is close enough to a Bubble to attach an asset to it. */
export function hitBubble(point: Point, bubble: Hittable): boolean {
  // The circle, not a box: a drop in the corner of the bounding box is outside the
  // Bubble it looks like it is inside.
  const radius = bubbleRadius(bubble.assets.length, bubble.width);
  return Math.hypot(point.x - bubble.x, point.y - bubble.y) <= radius;
}

/**
 * The Bubble nearest `point`, if any is close enough to take an asset.
 *
 * Nearest rather than first: two Bubbles can overlap, and the one the user aimed at is
 * the one whose centre is closest, not whichever the document happens to list first.
 */
export function bubbleAt<T extends Hittable>(point: Point, bubbles: T[]): T | null {
  let best: T | null = null;
  let bestDistance = Infinity;
  for (const bubble of bubbles) {
    if (!hitBubble(point, bubble)) continue;
    const distance = Math.hypot(point.x - bubble.x, point.y - bubble.y);
    if (distance < bestDistance) {
      best = bubble;
      bestDistance = distance;
    }
  }
  return best;
}

/**
 * How far out the icons sit, as a fraction of the radius.
 *
 * Below about half and they crowd the centre and read as a pile rather than a ring;
 * above about seven tenths and their outer edge reaches the dashed rim and stops
 * reading as *inside* the circle at all. Six tenths is the middle of that band.
 */
export const RING_RADIUS_RATIO = 0.6;

/**
 * The card's bottom-right corner sits on the Bubble's **centre**, and it grows up and to
 * the left from there.
 *
 * That is the whole trick of the layout, and it is worth the paragraph: the card has to
 * live inside the circle, and the binding constraint is its *diagonal* — the far corner
 * at `(-w, -h)` is `hypot(w, h)` from the centre and must not reach the rim. Anchoring
 * the bottom-right at the centre spends that diagonal on `w` and `h` themselves, so the
 * card can fill the up-left quadrant. The earlier anchor put the card's *top-left* at
 * `0.5 · radius` out and ran the card down-right from there, which left its far corner a
 * mere `0.16 · radius` from the centre: the circle was mostly unused, and the transcript
 * had a fraction of the room that was there for it.
 */
export const CARD_ANCHOR = { x: 0, y: 0 } as const;

/**
 * The card's width and height, as fractions of the radius.
 *
 * Sized so that `hypot(width, height) = 0.92 · radius`, which leaves the far corner
 * `CARD_PAD` clear of the rim at `MIN_RADIUS` and proportionally more further out. A
 * taller-than-wide card is deliberate: this is a transcript, and a line of text costs
 * height, not width.
 */
export const CARD_WIDTH_RATIO = 0.62;
export const CARD_HEIGHT_RATIO = 0.68;

/**
 * The clear air between the card's far corner and the dashed rim.
 *
 * A gap *along the diagonal*, because that is the direction the corner is out in — the
 * distance that matters is `hypot(width, height)`, and this is what keeps it inside the
 * circle. It is the reason `CARD_WIDTH_RATIO` and `CARD_HEIGHT_RATIO` are the sizes they
 * are: their diagonal is `0.92 · radius`, leaving this much air at the minimum radius
 * and proportionally more as the circle grows.
 */
export const CARD_PAD = 20;

/** What the card is allowed to want, before the circle has its say. */
export const MIN_CARD_WIDTH = 200;
export const MAX_CARD_WIDTH = 420;

/**
 * The smallest radius. The card has to stay readable at this size, and the circle has
 * to be big enough for the card's width plus its insets, so nothing can shrink the
 * Bubble below the room a usable transcript needs.
 */
export const MIN_RADIUS = 380;

/**
 * The card's top-left corner, in the circle's own coordinates.
 *
 * It grows up and to the left of the anchor, so the corner is the anchor less the card's
 * own size — and it is the corner, not the anchor, that has to clear the rim.
 */
export function cardCorner(cardWidth: number, cardHeight: number): Point {
  return { x: CARD_ANCHOR.x - cardWidth, y: CARD_ANCHOR.y - cardHeight };
}

/**
 * The tallest the card may grow, however large the circle gets.
 *
 * A transcript is read, not scanned: past roughly twenty lines the eye stops following
 * and starts hunting, so a card taller than this would be a wall of text rather than
 * more conversation space. The circle keeps growing for its ring; the card stops here.
 */
export const MAX_CARD_HEIGHT = 520;

/**
 * The card's width for a circle of `radius`, from what the Bubble would like.
 *
 * The preference is clamped twice: to the readable band, and to the most this circle can
 * give — a card wider than six tenths of the radius would reach past the ring and hide
 * the assets it is supposed to sit beside.
 */
export function cardWidthFor(preferredWidth: number, radius = MIN_RADIUS): number {
  const wanted = Number.isFinite(preferredWidth) ? preferredWidth : MIN_CARD_WIDTH;
  // `MIN_RADIUS` guarantees the circle has room for `MIN_CARD_WIDTH`, so the readability
  // floor can be taken first without the circle having to be consulted again.
  const room = Math.max(MIN_CARD_WIDTH, radius * CARD_WIDTH_RATIO);
  return Math.max(MIN_CARD_WIDTH, Math.min(wanted, MAX_CARD_WIDTH, room));
}

/** The card's height for a circle of `radius`, bounded so it cannot reach the ring. */
export function cardHeightFor(radius: number): number {
  return Math.max(90, Math.min(MAX_CARD_HEIGHT, radius * CARD_HEIGHT_RATIO));
}

/**
 * Where the card sits, in the circle's own coordinates — the up-left quadrant, running
 * from the centre out to its own far corner. The radius is not a parameter because the
 * anchor is the centre, at `(0, 0)`, whatever size the circle is.
 */
export function cardFootprint(cardWidth: number, cardHeight: number): Rect {
  const corner = cardCorner(cardWidth, cardHeight);
  return { left: corner.x, top: corner.y, right: 0, bottom: 0 };
}

/** Whether a tile centred on `point` would be drawn over the rectangle. */
export function overlaps(point: Point, rect: Rect, half = RING_TILE / 2): boolean {
  return (
    point.x + half > rect.left &&
    point.x - half < rect.right &&
    point.y + half > rect.top &&
    point.y - half < rect.bottom
  );
}

/** The offset of a ring angle from the circle's centre, at `radius · RING_RADIUS_RATIO`. */
export function offsetAt(angle: number, radius: number): Point {
  const radians = (angle * Math.PI) / 180;
  const distance = radius * RING_RADIUS_RATIO;
  // Zero is 12 o'clock and the angle grows clockwise, so the sine is the x offset and
  // the negated cosine is the y — the screen's y grows downward, the only reason for
  // the sign.
  return { x: distance * Math.sin(radians), y: -distance * Math.cos(radians) };
}

/**
 * The arc of the ring the card leaves free, in degrees clockwise from 12 o'clock.
 *
 * Measured, not assumed. The card is a rectangle in the top-left corner, so the angles
 * it blocks are those whose tile would land inside it, and the set of those is a single
 * contiguous interval (a convex rectangle seen from a point outside it). This walks the
 * ring to find where that interval ends, which is where the free arc begins.
 */
export function freeArc(
  radius: number,
  cardWidth: number,
  cardHeight: number,
  maxTile: number = RING_TILE,
): Arc {
  const card = cardFootprint(cardWidth, cardHeight);
  // Measured with the *widest* tile, not the default one: a 4x widget near the card's
  // corner is drawn over it from an angle a 1x tile would have cleared, and the arc has to
  // exclude the angles that would put a big tile on the card, not the ones a small one
  // would. Too small a measurement is the failure that shows — icons drawn under the card.
  const blocked = (angle: number) => overlaps(offsetAt(angle, radius), card, maxTile / 2);

  // The first free angle clockwise from 12 o'clock, then how long the free run lasts.
  // Both loops are bounded by a full turn, so a card that blocked everything would
  // return a degenerate arc rather than spin.
  let start = 0;
  while (start < 360 && blocked(start)) start++;
  let span = 0;
  while (span < 360 && !blocked(start + span)) span++;

  return { start: start % 360, span };
}

/**
 * Which side of its tile the asset panel is drawn on.
 *
 * Fixed rather than computed, and **left** so it mirrors the conversation's own config panel,
 * which is anchored to the card's right edge (`app/src/styles/toolbar.css`). The two panels of
 * one Bubble then read as a pair of wings rather than each choosing a direction of its own.
 */
export const ASSET_PANEL_SIDE = 'left' as const;

/**
 * The envelope the asset panel is laid out in.
 *
 * The geometry has to reason about *some* rectangle, and the panel's real height depends on
 * the fields it is showing, which the layout cannot know. So this is a nominal envelope, and
 * a generous one on purpose: an envelope larger than the panel buys clearance, and one that
 * is too small is how the panel ends up over the tile it describes. The width is the panel's
 * own `max-width` (`app/src/styles/assets.css`), so it is a true upper bound; the height is
 * measured against the tallest the current fields come to.
 */
export const ASSET_PANEL_SIZE = { width: 300, height: 240 } as const;

/** The air left between the panel's edge and the tile it is describing. */
export const ASSET_PANEL_GAP = 12;

/**
 * Where the asset panel's **centre** goes, in the circle's own coordinates.
 *
 * The panel belongs to one asset, so it is anchored to that asset's slot rather than to the
 * circle — and to a **fixed side** of it: to the left, one gap from the tile's own edge,
 * vertically centred on the tile. That mirrors the conversation's config panel, which sits to
 * the right of the card, so a Bubble reads as a centre with a wing on either side.
 *
 * The tile's size is a parameter because the gap is measured from the tile's **edge**, not its
 * centre: a 4x tile is `4 · RING_TILE` — 296px, wider than the panel itself — so an anchor a
 * fixed distance from the *centre* lands inside the tile it describes, which is exactly the
 * bug this replaces: the panel drew over the document it belonged to. Measuring from the edge
 * makes the clearance hold at every scale, and it needs nothing from the ring at all — the
 * side is the side, whatever the circle is doing.
 */
export function assetPanelAnchor(
  slot: Point,
  tileSide: number = RING_TILE,
  panel: { width: number; height: number } = ASSET_PANEL_SIZE,
): Point {
  const out = tileSide / 2 + ASSET_PANEL_GAP + panel.width / 2;
  return { x: ASSET_PANEL_SIDE === 'left' ? slot.x - out : slot.x + out, y: slot.y };
}

/**
 * Where the icon at `index` sits, in degrees clockwise from 12 o'clock.
 *
 * The icons are laid out at `(index + 1) / (count + 1)` of the arc — an *inset*
 * distribution. Two consequences are the point of it: the arrangement is symmetric
 * about the arc's middle at every count, and no icon is ever placed at the arc's own
 * ends, which are the angles closest to the card. A layout that spread them evenly
 * *including* the ends would spend its outermost icons on the corner nearest the card
 * it is trying to avoid.
 */
export function ringAngle(index: number, count: number, arc: Arc): number {
  if (count <= 0) return arc.start + arc.span / 2;
  return arc.start + (arc.span * (index + 1)) / (count + 1);
}

/**
 * The offset of the icon at `index` from the Bubble's centre, in board px.
 */
export function assetSlot(
  index: number,
  count: number,
  arc: Arc,
  radius: number,
): Point & { angle: number } {
  const angle = ringAngle(index, count, arc);
  return { angle, ...offsetAt(angle, radius) };
}

/**
 * The radius at which `count` icons sit on the ring, or `0` when they need none.
 *
 * The spacing is the whole cost: neighbours are one angular step apart, and the gap
 * between them *along the arc* is that step in radians times the radius. So the radius
 * that leaves `tile + gap` of room is `(tile + gap) / step`. The icons sit at
 * `RING_RADIUS_RATIO` of the radius rather than on it, so the arc has to be paid for on
 * the smaller circle — hence the division.
 */
export function ringRadius(count: number, arc: Arc, maxTile: number = RING_TILE): number {
  if (count <= 1) return 0;
  const step = ((arc.span / (count + 1)) * Math.PI) / 180;
  return (maxTile + RING_GAP) / (RING_RADIUS_RATIO * step);
}

/**
 * The room a tile of `scale` takes on the ring, in px.
 *
 * Multiplied rather than looked up: a 4x widget is four times the base tile, and the ring
 * has to make four times the room for it. `RING_TILE` is the *unit*, so this is where a
 * scale stops being a rendering detail and becomes something the layout solves for.
 */
export function tileSizeFor(scale: number | undefined): number {
  return RING_TILE * normalizeAssetScale(scale);
}

/**
 * The shape a card is drawn in, as width ÷ height.
 *
 * A square card is a *default*, not a truth: a chart, a screenshot and a portrait are
 * different shapes, and drawing all three in one box is what makes a board of assets read
 * as a grid of identical squares rather than as a board of things. Cropping them to fit
 * (`object-fit: cover`) is worse than either, because a wide chart loses exactly the ends
 * the trend is read from.
 *
 * The ratio comes from the media where the media can say. A recorded intrinsic size
 * (`asset.width`/`asset.height`) is the producer's own answer, and the loaded element's
 * natural size is the truth of what is *showing* — an SVG chart states `width`/`height`
 * that its bytes need not honour, so a measured element outranks a recorded hint.
 */
export const MIN_ASSET_ASPECT = 0.5;
export const MAX_ASSET_ASPECT = 2.4;

/**
 * What shape to assume when the media itself has not said.
 *
 * A guess per *kind* rather than one square for everything: a video is landscape and an
 * audio player is a thin bar, so defaulting both to 1 draws two things that are visibly
 * not the shape they are.
 */
export const ASSET_ASPECT_BY_KIND: Record<AssetKind, number> = {
  image: 1,
  video: 16 / 9,
  audio: 3,
  iframe: 4 / 3,
  // A document is a page: taller than it is wide, which is also what makes a transcript
  // read as written rather than as a slide.
  text: 0.78,
  file: 1,
  // A capability is not drawn, only declared (§5.4), so its shape is the plain tile: a
  // definition has no picture to be the shape of.
  capability: 1,
  unknown: 1,
};

/**
 * Clamp a ratio into the band a card may take.
 *
 * A value that is not a ratio at all — zero, negative, `NaN`, an infinity — is answered with
 * the default square rather than a clamped extreme, because it carries no information about
 * shape and a wide card would be an invention. A real but extreme ratio *is* information, so
 * that one is clamped to the band instead of thrown away: a 300:1 strip is still a strip.
 */
export function clampAspect(aspect: number): number {
  if (!Number.isFinite(aspect) || aspect <= 0) return 1;
  return Math.min(MAX_ASSET_ASPECT, Math.max(MIN_ASSET_ASPECT, aspect));
}

/**
 * The shape for an asset, from its own media where it can state one.
 *
 * A recorded size of `0` means "unknown" in the model rather than "zero px"
 * (`nudelblase/model.ts#Asset`), so it is skipped rather than divided by — which would
 * otherwise hand back an infinity that no card can be drawn in.
 */
export function assetAspect(asset: Pick<Asset, 'kind' | 'width' | 'height'>): number {
  const width = Number(asset.width);
  const height = Number(asset.height);
  if (width > 0 && height > 0) return clampAspect(width / height);
  return clampAspect(ASSET_ASPECT_BY_KIND[asset.kind] ?? 1);
}

/**
 * The largest box of `aspect` that fits in a `box` × `box` square.
 *
 * The slot a tile occupies stays **square** whatever shape the card in it takes. That is
 * deliberate and it is what keeps this change small: the ring's spacing, the radius a big
 * tile needs and the culling box are all solved for a square (`ringRadius`, `radiusForTile`,
 * `visibleLooseAssets`), and none of them has to learn about ratios. The card is simply
 * drawn as the biggest rectangle of its own shape that fits the square it was given.
 */
export function aspectBox(aspect: number, box: number): { width: number; height: number } {
  const ratio = clampAspect(aspect);
  const side = Math.max(0, box);
  // Longest side against the box, shortest side derived — so a wide card is shorter than it
  // is wide and a tall one narrower, and both stay inside the square.
  return ratio >= 1
    ? { width: Math.round(side), height: Math.round(side / ratio) }
    : { width: Math.round(side * ratio), height: Math.round(side) };
}

/** An asset's scale, normalised, for the layout functions that take numbers. */
export function tileScale(
  asset: Pick<Asset, 'kind' | 'uri' | 'scale' | 'source'> & { mediaType?: string },
): number {
  // The *drawing* size, not the stated one: a document that states nothing still needs room to
  // be read, and the ring has to make that room or the tile would overlap its neighbours
  // (`app/src/board/model.ts#readableScale`).
  return normalizeAssetScale(readableScale(asset));
}

/**
 * The widest tile among `scales` — what the ring has to make room for.
 *
 * The largest rather than the sum or the average, because the spacing constraint is about
 * *neighbours*: the worst pair on the ring is the widest tile beside its neighbour, and
 * `maxTile + RING_GAP` of arc clears it. One big asset beside small ones therefore widens
 * the whole ring, which is the conservative answer and the one that cannot overlap.
 */
export function widestTile(scales: ReadonlyArray<number | undefined> = []): number {
  let widest = RING_TILE;
  for (const scale of scales) widest = Math.max(widest, tileSizeFor(scale));
  return widest;
}

/**
 * The clear air between a tile's far corner and the rim.
 *
 * Separate from `RING_GAP`, which spaces tiles from *each other*: this is the margin that
 * keeps one off the dashed edge, and it is what makes `radiusForTile` a size the corner fits
 * *inside* rather than exactly touching.
 */
export const TILE_CLEARANCE = 12;

/**
 * The radius at which the widest tile fits inside the rim, with clearance.
 *
 * A tile on the ring sits at `RING_RADIUS_RATIO` of the radius with its *centre* there, so
 * its furthest corner is half a diagonal further out and has to clear the edge. Solving
 * `RATIO · r + halfDiagonal + clearance ≤ r` for `r` is what this returns; without it a 4x
 * widget on a small circle pokes out of the dashed line that is supposed to contain it.
 */
export function radiusForTile(maxTile: number): number {
  const halfDiagonal = (maxTile * Math.SQRT2) / 2;
  return (halfDiagonal + TILE_CLEARANCE) / (1 - RING_RADIUS_RATIO);
}

/**
 * The Bubble's radius for a Bubble holding `count` assets whose card would like to be
 * `preferredWidth` wide.
 *
 * It answers the largest of three demands — the ring, the card, and the floor below
 * which the transcript stops being readable — so the circle grows for whichever of them
 * is actually asking.
 *
 * The arc is measured at the *floor* radius, which is the smallest the circle can be
 * and so the one with the smallest arc. A bigger circle has a roomier arc, so the ring
 * it needs is smaller than the ring this asks for: one pass, and the error is on the
 * safe side rather than the crowded one. Iterating to a fixpoint would buy a few pixels
 * and cost the simplicity that makes this testable.
 */
export function bubbleRadius(
  count: number,
  preferredWidth = MIN_CARD_WIDTH,
  maxTile: number = RING_TILE,
): number {
  // The card's width is `CARD_WIDTH_RATIO` of the radius, so a card that would like to be
  // `preferredWidth` wide needs the radius that makes that ratio equal to it. One division
  // answers it, because the card is proportional rather than absolute — the loop the old
  // `× 2` was standing in for is gone, and with it the arbitrary factor.
  const wanted = Math.min(Math.max(preferredWidth, MIN_CARD_WIDTH), MAX_CARD_WIDTH);
  const floor = Math.max(MIN_RADIUS, wanted / CARD_WIDTH_RATIO);

  const arc = freeArc(floor, cardWidthFor(preferredWidth, floor), cardHeightFor(floor), maxTile);
  const ring = ringRadius(count, arc, maxTile) + maxTile / 2 + RING_GAP * 2;
  // A big widget has a second demand the ring's spacing does not state: it must fit
  // *radially*, corner and all, inside the rim. Whichever of the three asks for most wins.
  const radius = Math.max(floor, ring, count > 0 ? radiusForTile(maxTile) : 0);

  // Re-measure at the radius actually chosen: the card grows with the circle, so the arc
  // it leaves is only final once the radius is. One step reaches the fixed point, because
  // the card is proportional rather than absolute.
  const finalArc = freeArc(
    radius,
    cardWidthFor(preferredWidth, radius),
    cardHeightFor(radius),
    maxTile,
  );
  return Math.max(
    radius,
    ringRadius(count, finalArc, maxTile) + maxTile / 2 + RING_GAP * 2,
    count > 0 ? radiusForTile(maxTile) : 0,
  );
}

/** The bubble's diameter for a Bubble holding `count` assets. */
export function bubbleDiameter(
  count: number,
  preferredWidth = MIN_CARD_WIDTH,
  maxTile: number = RING_TILE,
): number {
  return Math.round(bubbleRadius(count, preferredWidth, maxTile) * 2);
}

/**
 * A box around a Bubble: the circle itself, which already contains the conversation
 * and every asset. Nothing hangs outside it, so there is nothing to inflate for.
 */
export function bubbleBounds(bubble: Bubble): Bounds {
  const radius = bubbleRadius(bubble.assets.length, bubble.width, widestTile(bubble.assets.map(tileScale)));
  return {
    minX: bubble.x - radius,
    minY: bubble.y - radius,
    maxX: bubble.x + radius,
    maxY: bubble.y + radius,
  };
}

/** Union of every Bubble's bounds, or null for an empty board. */
export function boardBounds(bubbles: Bubble[]): Bounds | null {
  if (bubbles.length === 0) return null;
  return bubbles.reduce<Bounds>((acc, bubble) => {
    const b = bubbleBounds(bubble);
    return {
      minX: Math.min(acc.minX, b.minX),
      minY: Math.min(acc.minY, b.minY),
      maxX: Math.max(acc.maxX, b.maxX),
      maxY: Math.max(acc.maxY, b.maxY),
    };
  }, bubbleBounds(bubbles[0]));
}

/** Whether any part of `bounds` falls inside the visible world rectangle. */
export function isVisible(bounds: Bounds, view: Bounds): boolean {
  return !(
    bounds.maxX < view.minX ||
    bounds.minX > view.maxX ||
    bounds.maxY < view.minY ||
    bounds.minY > view.maxY
  );
}

/**
 * The world rectangle a camera sees. `width`/`height` are the viewport size in
 * CSS px, so this is the cheap culling test that keeps a board of thousands of
 * Bubbles from mounting thousands of DOM nodes.
 */
export function viewportBounds(
  camera: { x: number; y: number; zoom: number },
  width: number,
  height: number,
): Bounds {
  const halfWidth = width / 2 / camera.zoom;
  const halfHeight = height / 2 / camera.zoom;
  return {
    minX: camera.x - halfWidth,
    minY: camera.y - halfHeight,
    maxX: camera.x + halfWidth,
    maxY: camera.y + halfHeight,
  };
}

/** Convert a pointer position in viewport px into board coordinates. */
export function screenToBoard(
  point: Point,
  camera: { x: number; y: number; zoom: number },
  viewport: { width: number; height: number },
): Point {
  return {
    x: camera.x + (point.x - viewport.width / 2) / camera.zoom,
    y: camera.y + (point.y - viewport.height / 2) / camera.zoom,
  };
}

/** Convert board coordinates back into viewport px. */
export function boardToScreen(
  point: Point,
  camera: { x: number; y: number; zoom: number },
  viewport: { width: number; height: number },
): Point {
  return {
    x: (point.x - camera.x) * camera.zoom + viewport.width / 2,
    y: (point.y - camera.y) * camera.zoom + viewport.height / 2,
  };
}
