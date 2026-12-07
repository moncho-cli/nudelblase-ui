/**
 * Pure placement maths for a Bubble. Kept free of React and of the DOM so both
 * the renderer and the tests can call it directly.
 *
 * A Bubble is a **circle**. Its conversation card takes the top-left corner and its
 * assets go on a **ring** around the centre, in the arc the card leaves free — because
 * a circle is not a box, and a grid of cells inside one puts its own corners outside
 * the rim.
 *
 * The card is a *rectangle in a corner*, so which angles it blocks depends on how big
 * it is. That is why `freeArc` **measures** the card's shadow on the ring instead of
 * assuming a fixed arc: a hard-coded arc is a guess about the card's size, and the one
 * it gets wrong is the card it is looking at. The first version of this file assumed
 * 50°…310° and put two of three assets under the card.
 */
import { type Bubble } from './model.ts';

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
 * The icon drawn inside is smaller (`app/src/styles.css`); this is what the ring has
 * to space out.
 */
export const RING_TILE = 74;

/** The clear air between two neighbouring icons on the ring. */
export const RING_GAP = 14;

/**
 * How far out the icons sit, as a fraction of the radius.
 *
 * Below about half and they crowd the centre and read as a pile rather than a ring;
 * above about seven tenths and their outer edge reaches the dashed rim and stops
 * reading as *inside* the circle at all. Six tenths is the middle of that band.
 */
export const RING_RADIUS_RATIO = 0.6;

/**
 * Where the card's top-left corner sits on each axis, as a fraction of the radius.
 *
 * Half the radius on each axis puts the corner `0.71 · radius` from the centre — well
 * out towards the rim, without reaching it. Expressing it as a fraction (rather than a
 * bounding-box inset) is what lets the card's *far* corner be reasoned about: at this
 * anchor a card up to `0.5 · radius` a side ends up *nearer* the centre, so the card can
 * never poke out of the circle it is framed by.
 */
export const CARD_ANCHOR_RATIO = 0.5;

/**
 * The clear air between the card's outer corner and the dashed rim.
 *
 * A gap *along the diagonal*, so the corner has somewhere to sit that is inside the
 * circle — a bounding-box inset would put it at `√2 · (radius − pad)` from the centre,
 * which is outside the rim it is meant to be inside.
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
export const MIN_RADIUS = 240;

/**
 * The card's top-left corner, in the circle's own coordinates — on the 45° diagonal
 * up and to the left, `CARD_PAD` clear of the rim.
 */
export function cardCorner(radius: number): Point {
  return { x: -radius * CARD_ANCHOR_RATIO, y: -radius * CARD_ANCHOR_RATIO };
}

/**
 * The tallest the card may grow.
 *
 * A **constant**, not a fraction of the radius. `bubbleRadius` has to know the card's
 * size in order to size the circle *around* it, so a height that depended on the radius
 * would be the circle depending on itself. Fixing it breaks that loop, and the renderer
 * uses the same number as `max-height`, so the assumption is the real bound.
 */
export const MAX_CARD_HEIGHT = 320;

/**
 * The card's width for a circle of `radius`, from what the Bubble would like.
 *
 * The preference is clamped twice: to the readable band, and to the most this circle can
 * give — a card wider than six tenths of the radius would reach past the ring and hide
 * the assets it is supposed to sit beside.
 */
export function cardWidthFor(preferredWidth: number, radius = MIN_RADIUS): number {
  const wanted = Number.isFinite(preferredWidth) ? preferredWidth : MIN_CARD_WIDTH;
  const room = radius * (1 - CARD_ANCHOR_RATIO) * 1.2;
  return Math.max(120, Math.min(Math.max(wanted, MIN_CARD_WIDTH), MAX_CARD_WIDTH, room));
}

/** The card's height for a circle of `radius`, bounded so it cannot reach the ring. */
export function cardHeightFor(radius: number): number {
  return Math.max(90, Math.min(MAX_CARD_HEIGHT, radius * 0.62));
}

/** Where the card sits, in the circle's own coordinates. */
export function cardFootprint(radius: number, cardWidth: number, cardHeight: number): Rect {
  const corner = cardCorner(radius);
  return {
    left: corner.x,
    top: corner.y,
    right: corner.x + cardWidth,
    bottom: corner.y + cardHeight,
  };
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
export function freeArc(radius: number, cardWidth: number, cardHeight: number): Arc {
  const card = cardFootprint(radius, cardWidth, cardHeight);
  const blocked = (angle: number) => overlaps(offsetAt(angle, radius), card);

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
export function ringRadius(count: number, arc: Arc): number {
  if (count <= 1) return 0;
  const step = ((arc.span / (count + 1)) * Math.PI) / 180;
  return (RING_TILE + RING_GAP) / (RING_RADIUS_RATIO * step);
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
export function bubbleRadius(count: number, preferredWidth = MIN_CARD_WIDTH): number {
  // The card is anchored and sized *proportionally*, so there is no loop between the
  // circle and the card it holds. The floor is what the card needs on its own; the ring
  // then adds its own demand on top.
  const floor = Math.max(MIN_RADIUS, cardWidthFor(preferredWidth, MIN_RADIUS) * 2);

  const arc = freeArc(floor, cardWidthFor(preferredWidth, floor), cardHeightFor(floor));
  const ring = ringRadius(count, arc) + RING_TILE / 2 + RING_GAP * 2;
  const radius = Math.max(floor, ring);

  // Re-measure at the radius actually chosen: the card grows with the circle, so the arc
  // it leaves is only final once the radius is. One step reaches the fixed point, because
  // the card is proportional rather than absolute.
  const finalArc = freeArc(radius, cardWidthFor(preferredWidth, radius), cardHeightFor(radius));
  return Math.max(radius, ringRadius(count, finalArc) + RING_TILE / 2 + RING_GAP * 2);
}

/** The bubble's diameter for a Bubble holding `count` assets. */
export function bubbleDiameter(count: number, preferredWidth = MIN_CARD_WIDTH): number {
  return Math.round(bubbleRadius(count, preferredWidth) * 2);
}

/**
 * A box around a Bubble: the circle itself, which already contains the conversation
 * and every asset. Nothing hangs outside it, so there is nothing to inflate for.
 */
export function bubbleBounds(bubble: Bubble): Bounds {
  const radius = bubbleRadius(bubble.assets.length, bubble.width);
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
