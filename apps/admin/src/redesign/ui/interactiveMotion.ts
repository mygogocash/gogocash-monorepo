/**
 * Press, hover and selected motion for the kit and the frame (#5709 M3).
 * Every string is transform, opacity or colour on the M1 utilities. None of
 * them names a layout property, so a press cannot move the neighbours.
 *
 * `motion-safe` drops the scale when the system asks for reduced motion, so
 * the control never jumps to 97% and stays there. `not-disabled` matches an
 * enabled button and a link (a link has no disabled state); a disabled
 * control does not scale.
 */

/**
 * A press or a hover, in the customer app's feel (owner's pick, 14 Nov 2026,
 * "Like the app"): it shrinks to 97% the instant it is touched (press, on the
 * app's ease-out) and springs back on the app's press spring (release, on
 * ease-settle). Hover colour fades on the release timing too.
 */
export const PRESS =
  "transition-ggc duration-ggc-release ease-ggc-settle motion-safe:not-disabled:active:scale-[0.97] active:duration-ggc-press active:ease-ggc-glide";

/** A fold's arrow: it turns on the app's accordion-arrow time (280ms, medium). */
export const TURN = "transition-ggc duration-ggc-medium ease-ggc-glide";

/**
 * A tab's highlight moving to the newly picked tab, like the app's bottom
 * menu: duration-glide on ease-glide, growing or shrinking from its left
 * edge. `Glide` sets where it starts; this carries it into place.
 */
export const GLIDE =
  "transition-ggc duration-ggc-glide ease-ggc-glide origin-left";

/**
 * A toast dropping in from above and settling, like the app's toast
 * (owner, 14 Nov 2026): the `ggc-drop-in` keyframes in globals.css. A plain
 * class, so a toast never loads the motion library.
 */
export const DROP_IN = "ggc-drop-in";

/** A box unfolding from its top edge (the `ggc-fold-in` keyframes). */
export const FOLD_IN = "ggc-fold-in";

/**
 * The done tick (the owner's review, 6 Dec 2026, item C, `motion-extras` piece): the
 * green tick of an "it worked" message pops in once as the message settles.
 * Most "it worked" messages follow a server answer, so the tick follows that
 * answer; a few confirm a local action (Copy MyCashback ID), so there it can
 * play straight after a tap. It never holds the message back. The `ggc-tick-pop`
 * keyframes in globals.css: no pop under reduced motion.
 */
export const TICK_POP = "ggc-tick-pop";

/** The done tick's class while the `motion-extras` piece is on, else nothing. */
export function doneTickClass(on: boolean): string {
  return on ? ` ${TICK_POP}` : "";
}

/** A row's fill: colour only, on the micro duration. A row does not scale. */
export const ROW_COLOR = "transition-ggc duration-ggc-micro";

/** An ordinary row's hover fill. A tinted row does not take it. */
export const ROW_HOVER = "hover:bg-ggc-subtle";

/**
 * The same hover on a pinned cell. The cell is opaque and covers the row, so
 * the row's own hover would not show there. Named `group/row` so a group
 * inside a cell does not light the pin.
 */
export const ROW_HOVER_PIN = "group-hover/row:bg-ggc-subtle";

/** The row that `ROW_HOVER_PIN` listens to. */
export const ROW_GROUP = "group/row";
