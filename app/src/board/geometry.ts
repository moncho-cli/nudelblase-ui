/**
 * Pure placement maths for a Bubble. Kept free of React and of the DOM so both
 * the renderer and the tests can call it directly.
 */
import {
  MIN_ASSET_GAP,
  type Asset,
  type Bubble,
  type BubbleConfig,
} from './model.ts';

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

/** Where an asset sits on the plane, given its polar anchor. */
export function assetPosition(asset: Asset, centre: Point): Point {
  const radians = (asset.angle * Math.PI) / 180;
  return {
    x: centre.x + Math.cos(radians) * asset.distance,
    y: centre.y + Math.sin(radians) * asset.distance,
  };
}

/**
 * The ring radius for a Bubble with `count` assets. Starts at the configured
 * radius and grows once neighbouring assets would sit closer than
 * `MIN_ASSET_GAP` of arc apart, so a crowded Bubble spreads out instead of
 * piling its assets on top of each other.
 */
export function ringRadius(count: number, config: Pick<BubbleConfig, 'radius'>): number {
  const circumferenceNeeded = Math.max(1, count) * MIN_ASSET_GAP;
  const fromGap = circumferenceNeeded / (2 * Math.PI);
  return Math.max(config.radius, fromGap);
}

/** The distance to give the asset at `index` of `count` for a ring layout. */
export function layoutDistance(
  count: number,
  config: Pick<BubbleConfig, 'radius' | 'layout'>,
): number {
  if (config.layout === 'arc') {
    // An arc fans assets over the lower half, leaving the top of the card clear.
    return ringRadius(count, config) * 1.15;
  }
  return ringRadius(count, config);
}

/** Evenly spaced angles for `count` assets, starting at the top and going round. */
export function ringAngles(count: number): number[] {
  if (count <= 0) return [];
  return Array.from({ length: count }, (_, i) => -90 + (360 * i) / count);
}

/** The angle for the asset at `index` under the Bubble's current layout. */
export function layoutAngle(
  index: number,
  count: number,
  layout: BubbleConfig['layout'],
): number {
  if (layout === 'arc') {
    const span = 150;
    const step = count > 1 ? span / (count - 1) : 0;
    return 30 + step * index;
  }
  return ringAngles(count)[index] ?? 0;
}

/**
 * Re-place every asset of a Bubble onto its ring. Called after adding or
 * removing an asset so the ring stays evenly spaced without the caller having
 * to compute angles.
 */
export function reflowAssets(bubble: Bubble): Asset[] {
  const count = bubble.assets.length;
  return bubble.assets.map((asset, index) => ({
    ...asset,
    angle: layoutAngle(index, count, bubble.config.layout),
    distance: layoutDistance(count, bubble.config),
  }));
}

/** A padded box around a Bubble: its conversation card plus everything hanging off it. */
export function bubbleBounds(bubble: Bubble): Bounds {
  const halfWidth = bubble.width / 2;
  const halfHeight = bubble.width * 0.4;
  let { minX, minY, maxX, maxY } = {
    minX: bubble.x - halfWidth,
    minY: bubble.y - halfHeight,
    maxX: bubble.x + halfWidth,
    maxY: bubble.y + halfHeight,
  };

  for (const asset of bubble.assets) {
    const point = assetPosition(asset, bubble);
    const reach = Math.max(20, asset.width / 2);
    minX = Math.min(minX, point.x - reach);
    minY = Math.min(minY, point.y - reach);
    maxX = Math.max(maxX, point.x + reach);
    maxY = Math.max(maxY, point.y + reach);
  }

  return { minX, minY, maxX, maxY };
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
