/**
 * Launch screen, option D "Home band" (owner, 2026-10-18), plus the owner's
 * reveal: once Home is ready, GO grows bigger and bigger, then Home shows.
 *
 * The native splash paints one colour and the white GO mark
 * (assets/splash-go-mark.png, see app.config.js). The in-app overlay starts on
 * that exact frame, settles into the Home band's gradient, then zooms through
 * the O's counter so Home appears through the hole as the green fades.
 */

/** The native splash ground: the band's middle stop (native paints one colour only). */
export const LAUNCH_GROUND = "#009D78";

/**
 * Width of assets/splash-go-mark.png on screen, in points. The PNG is 1310 x 825
 * with the soft edge and drop shadow baked in, so the glyphs alone are 156 pt wide.
 * Must equal expo-splash-screen's `imageWidth`, or the hand-off jumps.
 */
export const LAUNCH_MARK_WIDTH = 195;
export const LAUNCH_MARK_HEIGHT = Math.round((LAUNCH_MARK_WIDTH * 825) / 1310);

/** The O's counter sits 223 px right of the PNG's centre (measured on the 1310 px asset). */
export const LAUNCH_ZOOM_ORIGIN_X = (223 * LAUNCH_MARK_WIDTH) / 1310;

export const LAUNCH_ZOOM = {
  /** A small breath in before the grow. */
  breathScale: 0.92,
  /** Large enough that the O's counter covers a tall phone. */
  finalScale: 28,
} as const;

export const LAUNCH_TIMING = {
  /** Flat native colour to the band gradient: "one 300 ms settle". */
  settleMs: 300,
  breathMs: 160,
  zoomMs: 560,
  /** Into the zoom: when the green starts to fade, and how long it takes. */
  groundFadeDelayMs: 180,
  groundFadeMs: 380,
  /** Into the zoom: when the mark starts to fade, and how long it takes. */
  markFadeDelayMs: 300,
  markFadeMs: 260,
  /** Reduce Motion: no zoom, one cross-fade. */
  reducedFadeMs: 200,
  /** Never hold the launch screen longer than this waiting for Home. */
  readyCapMs: 6000,
  /**
   * After Home's first frame, wait for the app to go idle (its first render
   * finishes) before zooming, at most this long. On Android the zoom drew ~7 fps
   * when it ran on top of Home's mount (release build on an emulator, 2026-10-19).
   */
  idleMaxWaitMs: 500,
  /** Fallback if the overlay's first layout never reports (hide the native splash anyway). */
  nativeHideFallbackMs: 500,
  /** Unmount this long after the reveal should have ended, even if no callback came. */
  safetyMarginMs: 250,
} as const;

/** How long the reveal runs once it starts. */
export function launchRevealDurationMs(reducedMotion: boolean): number {
  if (reducedMotion) return LAUNCH_TIMING.reducedFadeMs;
  const zoomEnd = LAUNCH_TIMING.zoomMs;
  const groundEnd = LAUNCH_TIMING.groundFadeDelayMs + LAUNCH_TIMING.groundFadeMs;
  const markEnd = LAUNCH_TIMING.markFadeDelayMs + LAUNCH_TIMING.markFadeMs;
  return LAUNCH_TIMING.breathMs + Math.max(zoomEnd, groundEnd, markEnd);
}

/**
 * Native only: the web has no native splash, and the LINE mini app must not
 * wait on an animation. Cold start only: once per JS runtime, never on resume.
 */
export function shouldShowLaunchReveal(input: {
  alreadyShown: boolean;
  designMixOn: boolean;
  platform: string;
}): boolean {
  if (input.alreadyShown) return false;
  if (!input.designMixOn) return false;
  return input.platform === "ios" || input.platform === "android";
}
