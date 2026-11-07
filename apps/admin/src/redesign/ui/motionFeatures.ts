import { domAnimation } from "motion/react";

/**
 * motion's animation features (animate, exit, variants, press and hover) for
 * the kit's `m` parts (#5709 M2). MotionRoot loads this module through
 * `import()`, so it is a chunk of its own that arrives after the page has
 * drawn and never weighs on a page's first load.
 */
export default domAnimation;
