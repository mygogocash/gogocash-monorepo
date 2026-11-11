/**
 * Press, hover and selected motion for the kit and the frame (#5709 M3).
 * Every string is transform, opacity or colour on the M1 utilities. None of
 * them names a layout property, so a press cannot move the neighbours.
 *
 * `motion-safe` drops the scale when the system asks for reduced motion, so
 * the control never jumps to 98% and stays there. `not-disabled` matches an
 * enabled button and a link (a link has no disabled state); a disabled
 * control does not scale.
 */

/** A press or a hover: micro, and a 98% scale that leaves the layout put. */
export const PRESS =
  "transition-ggc duration-ggc-micro motion-safe:not-disabled:active:scale-[0.98]";

/**
 * A segmented toggle: the small spring, plus the same press. The selected
 * shadow snaps, because `transition-ggc` never lists a shadow.
 */
export const TOGGLE =
  "transition-ggc duration-ggc-small ease-ggc-spring motion-safe:not-disabled:active:scale-[0.98]";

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
