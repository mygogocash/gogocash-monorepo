import { motion } from "@mobile/theme/motion";

export type MotionPressPlan = {
  /** Press-in duration: the shrink starts on the first frame of the touch. */
  inMs: number;
  /** The spring the release rides back to rest on; null snaps it. */
  release: "press" | null;
  /** The scale a held press settles at. */
  scale: number;
  /** The pressed tint's crossfade, in and out. */
  tintMs: number;
};

/**
 * How one press moves (founder picked the menu-bar feel, option B,
 * 2026-10-23): in fast over the micro duration, back on the press spring, the
 * tint crossfading on the base duration. A disabled control does not shrink.
 * Reduce Motion snaps everything to its end state.
 */
export function motionPressPlan({
  disabled,
  pressScale,
  reducedMotion,
}: {
  disabled: boolean;
  pressScale: number;
  reducedMotion: boolean;
}): MotionPressPlan {
  if (reducedMotion) return { inMs: 0, release: null, scale: 1, tintMs: 0 };
  return {
    inMs: motion.duration.micro,
    release: "press",
    scale: disabled ? 1 : pressScale,
    tintMs: motion.duration.base,
  };
}
