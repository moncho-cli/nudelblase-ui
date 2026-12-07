/**
 * Pure camera maths for the infinite board.
 *
 * Kept separate from the React hook so the tricky parts — zooming about the
 * cursor rather than the centre, and fitting a whole board into the viewport —
 * are provable without a browser.
 */
import { clamp, type Camera, type BoardConfig } from './model.ts';
import type { Bounds, Point } from './geometry.ts';
import { boardToScreen, screenToBoard } from './geometry.ts';

export interface Viewport {
  width: number;
  height: number;
}

/**
 * Zoom so the board point under `anchor` (a viewport px position) stays under
 * it. Zooming about the viewport centre instead makes the board slide out from
 * under the cursor, which feels broken as soon as you zoom more than a little.
 */
export function zoomAbout(
  camera: Camera,
  anchor: Point,
  viewport: Viewport,
  nextZoom: number,
  config: Pick<BoardConfig, 'minZoom' | 'maxZoom'>,
): Camera {
  const zoom = clamp(nextZoom, config.minZoom, config.maxZoom);
  if (zoom === camera.zoom) return camera;

  const anchorOnBoard = screenToBoard(anchor, camera, viewport);
  return {
    zoom,
    x: anchorOnBoard.x - (anchor.x - viewport.width / 2) / zoom,
    y: anchorOnBoard.y - (anchor.y - viewport.height / 2) / zoom,
  };
}

/** Multiply the zoom by `factor`, keeping the viewport centre fixed. */
export function zoomBy(
  camera: Camera,
  factor: number,
  viewport: Viewport,
  config: Pick<BoardConfig, 'minZoom' | 'maxZoom'>,
): Camera {
  return zoomAbout(
    camera,
    { x: viewport.width / 2, y: viewport.height / 2 },
    viewport,
    camera.zoom * factor,
    config,
  );
}

/**
 * Move the camera by a **screen-space** delta — the pointer travelled `dx`, `dy` px.
 *
 * The delta is divided by the zoom because the camera is a point in *board* space. At 2x,
 * dragging 100 screen px crosses 50 board px, and a pan that ignored the zoom would slide
 * the board at a different speed than the pointer that is dragging it — the one thing that
 * makes a pan feel broken rather than responsive.
 *
 * The sign is the dragging hand's: moving the pointer right (a positive `dx`) carries the
 * board right with it, which means the camera — the board point at the viewport's centre —
 * moves left.
 *
 * A zero delta returns the *same* camera rather than an equal one, so a pointer that has
 * not actually moved does not churn the document.
 */
export function panBy(camera: Camera, dx: number, dy: number): Camera {
  if (dx === 0 && dy === 0) return camera;
  return { x: camera.x - dx / camera.zoom, y: camera.y - dy / camera.zoom, zoom: camera.zoom };
}

/**
 * A camera that frames `bounds` with a margin, never exceeding 1 so a single
 * small Bubble does not fill the screen at absurd magnification.
 */
export function fitCamera(
  bounds: Bounds | null,
  viewport: Viewport,
  config: Pick<BoardConfig, 'minZoom' | 'maxZoom'>,
  padding = 120,
): Camera {
  if (!bounds || viewport.width === 0 || viewport.height === 0) {
    return { x: 0, y: 0, zoom: 1 };
  }

  const width = Math.max(1, bounds.maxX - bounds.minX);
  const height = Math.max(1, bounds.maxY - bounds.minY);
  const zoom = clamp(
    Math.min((viewport.width - padding * 2) / width, (viewport.height - padding * 2) / height),
    config.minZoom,
    Math.min(1, config.maxZoom),
  );

  return {
    x: (bounds.minX + bounds.maxX) / 2,
    y: (bounds.minY + bounds.maxY) / 2,
    zoom,
  };
}

/**
 * The clear air a *focused* Bubble keeps around itself, in px.
 *
 * Smaller than the whole-board fit's margin: framing everything wants breathing room so
 * the outermost Bubbles do not sit on the edge, whereas framing *one* is a request to see
 * that one properly, and a wide margin would spend the viewport on empty board.
 */
export const FOCUS_PADDING = 72;

/**
 * A camera that frames **one** Bubble, filling the viewport with it.
 *
 * Deliberately not `fitCamera`: that one never magnifies past 100%, because blowing a
 * lone Bubble up to fill the screen is disorienting when the user asked to see the whole
 * board. Here the opposite is wanted — the user named *this* Bubble, and the only useful
 * answer is to fill the view with it — so the ceiling is the camera's own `maxZoom`
 * rather than 1.
 *
 * The floor still applies, because a Bubble far larger than the viewport must frame
 * without shrinking past the point where it is a speck.
 */
export function focusCamera(
  bounds: Bounds | null,
  viewport: Viewport,
  config: Pick<BoardConfig, 'minZoom' | 'maxZoom'>,
  padding = FOCUS_PADDING,
): Camera {
  if (!bounds || viewport.width === 0 || viewport.height === 0) {
    return { x: 0, y: 0, zoom: 1 };
  }

  const width = Math.max(1, bounds.maxX - bounds.minX);
  const height = Math.max(1, bounds.maxY - bounds.minY);
  // A viewport narrower than twice the padding leaves no room to frame anything; taking the
  // larger of 1 and the remainder keeps the division positive instead of flipping the zoom.
  const room = {
    width: Math.max(1, viewport.width - padding * 2),
    height: Math.max(1, viewport.height - padding * 2),
  };
  const zoom = clamp(Math.min(room.width / width, room.height / height), config.minZoom, config.maxZoom);

  return {
    x: (bounds.minX + bounds.maxX) / 2,
    y: (bounds.minY + bounds.maxY) / 2,
    zoom,
  };
}

/**
 * The CSS transform placing a board coordinate at `camera` in the middle of the
 * viewport. One transform on one layer is what makes panning thousands of
 * Bubbles cheap: the browser moves a single composited element.
 */
export function layerTransform(camera: Camera, viewport: Viewport): string {
  return [
    `translate(${viewport.width / 2}px, ${viewport.height / 2}px)`,
    `scale(${camera.zoom})`,
    `translate(${-camera.x}px, ${-camera.y}px)`,
  ].join(' ');
}

/** The dot-grid background offsets and spacing for the current camera. */
export function gridStyle(
  camera: Camera,
  viewport: Viewport,
  gridSize: number,
): { backgroundSize: string; backgroundPosition: string } {
  const size = gridSize * camera.zoom;
  const centre = boardToScreen({ x: camera.x, y: camera.y }, camera, viewport);
  return {
    backgroundSize: `${size}px ${size}px`,
    backgroundPosition: `${centre.x}px ${centre.y}px`,
  };
}
