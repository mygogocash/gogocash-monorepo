/*
 * The /flash-sale pinned bar's page name (owner 2026-09-27: "hide the
 * duplicate flash sale title"). The hero title is the page's name and its one
 * header, so the bar's copy stays hidden while the hero title shows and comes
 * in only as that title scrolls under the bar (Gojek's collapsing title).
 *
 * The page's ScrollView starts directly under the pinned bar, so the hero
 * title has gone under the bar once the scroll offset reaches the title's
 * bottom edge in content coordinates.
 */

/** Scroll distance over which the bar's page name fades in: the hero title's last stretch. */
const BAR_TITLE_RAMP = 24;

/**
 * The hero title's bottom edge before it is measured: the hero body's 8dp top
 * padding plus one 34dp title line (a two-line title is measured on layout).
 */
const HERO_TITLE_BOTTOM_ESTIMATE = 8 + 34;

/**
 * The scroll offsets `[start, end]` over which the bar's page name appears.
 * It is fully shown at `end`, where the hero title's bottom edge reaches the
 * bar. An unmeasured or unusable bottom falls back to a one-line title.
 */
export function resolveFlashSaleBarTitleRange(
  heroTitleBottom: number | null,
): readonly [start: number, end: number] {
  const end =
    heroTitleBottom != null && Number.isFinite(heroTitleBottom) && heroTitleBottom > 0
      ? heroTitleBottom
      : HERO_TITLE_BOTTOM_ESTIMATE;
  return [Math.max(0, end - BAR_TITLE_RAMP), end];
}

/**
 * How shown the bar's page name is at a scroll offset: 0 hidden to 1 shown.
 * Reduce Motion switches at `end` with no in-between frame. Worklet-safe: the
 * bar's animated style calls it on the UI thread every scroll frame.
 */
export function flashSaleBarTitleProgress(
  scrollY: number,
  start: number,
  end: number,
  reducedMotion: boolean,
): number {
  "worklet";
  if (reducedMotion || end <= start) return scrollY >= end ? 1 : 0;
  if (scrollY <= start) return 0;
  if (scrollY >= end) return 1;
  return (scrollY - start) / (end - start);
}
