/**
 * When a press starts a pan, and when it means something else.
 *
 * This is the one rule that has to be right for the board to be navigable, and it is
 * subtle enough that it was wrong once: the middle button is supposed to drag the space
 * from *anywhere*, but every Bubble, asset and panel stops the press from reaching the
 * surface the pan was wired to (`app/src/Board.tsx`). A rule buried in that handler
 * cannot be tested, because testing it needs a rendered tree and a pointer; kept here it
 * is a function of three facts a test can state.
 *
 * ## The rule
 *
 * | Press | On the empty surface | On a Bubble, asset or panel |
 * | --- | --- | --- |
 * | Left / primary | pan (and deselect) | the thing's own gesture — never a pan |
 * | Middle | pan | pan |
 * | Right / other | nothing | nothing |
 *
 * The middle row is why the caller does more than ask: a press that lands on a Bubble also
 * reaches that Bubble's own handler, which begins dragging the Bubble. So a middle press is
 * *stopped* as well as honoured (`app/src/Board.tsx`) — the board takes it as navigation,
 * and nothing under the pointer ever hears about it.
 *
 * "On the empty surface" is meant literally and is load-bearing. The surface is an ancestor
 * of everything drawn on it, so a rule that asked "is there a surface above this target?"
 * would answer yes for a Bubble, an asset and a remove button alike — and a left press on a
 * button would clear the selection that the button was about to act on. The test below is
 * written to fail on that mistake: its stand-in answers both questions, and the two disagree.
 *
 * The asymmetry is the whole point. Left-drag is how the user grabs a Bubble or one of
 * its assets, so a left press *on* something must reach that thing's handler and must not
 * also drag the board out from under it. The middle button carries no such meaning
 * anywhere in this app, so it is pure navigation: it means the board, whatever is under
 * it. That is why the trigger is decided by the button *and* what was hit rather than by
 * the button alone.
 */
/**
 * The attribute the board's own surface carries, marking it as bare plane.
 *
 * Declared here rather than spelled at both ends, because the reader below and the
 * element that sets it (`app/src/Board.tsx`) are two halves of one idea: an attribute
 * renamed at one end and not the other would make every press look like a press on a
 * Bubble, and the board would simply stop panning.
 */
export const BOARD_SURFACE_ATTRIBUTE = 'data-board-surface';

/**
 * Whether `target` **is** the board's own surface, rather than something drawn on it.
 *
 * `matches`, not `closest`, and the difference is the whole rule. Every Bubble, asset and
 * panel is a *descendant* of the surface, so `closest` answers "yes, there is a surface
 * above me" for all of them — making every press on the board look like a press on bare
 * plane. That is not a hypothetical: with `closest` here, a left press on a remove button
 * counted as a press on nothing, the board cleared its selection first, and the button's
 * own click never landed because the panel had already unmounted.
 *
 * Read from the DOM rather than by comparing against an element, because the answer has to
 * survive a re-render: a captured element reference would be the surface of a tree that no
 * longer exists, and the comparison the trigger depends on would silently start saying "no".
 *
 * Only the surface element carries the attribute, so "the target itself carries it" and
 * "the press landed on bare plane" are the same statement. Presses that land on the layer
 * rather than on a Bubble cannot reach here anyway: the layer is a zero-sized box whose
 * children are absolutely positioned, so it has no area of its own to hit.
 */
function isSurface(target: EventTarget | null): boolean {
  const element = target as Element | null;
  if (typeof element?.matches !== 'function') return false;
  return element.matches(`[${BOARD_SURFACE_ATTRIBUTE}]`);
}

export interface PanStart {
  /** Whether this press moves the camera. */
  pan: boolean;
  /** Whether it also clears the selection — only a press on the empty surface does. */
  deselect: boolean;
}

/**
 * Whether a pointer-down starts a pan.
 *
 * `button` is the DOM's: 0 is the primary (usually left), 1 the middle, 2 the right. The
 * middle button is accepted *everywhere*; the primary button only where nothing else is
 * claiming it.
 */
export function panStart(target: EventTarget | null, button: number): PanStart {
  if (button === 1) return { pan: true, deselect: false };
  if (button !== 0) return { pan: false, deselect: false };
  if (!isSurface(target)) return { pan: false, deselect: false };
  // A left press on bare board is a click on nothing, so it is also how the user
  // deselects — the gesture the surface has always answered.
  return { pan: true, deselect: true };
}
