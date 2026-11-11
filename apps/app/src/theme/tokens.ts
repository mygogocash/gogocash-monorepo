import { brandRadii, brandSpacing } from "@gogocash/brand-shell";

import { lightColors } from "@mobile/theme/colorPalettes";
import {
  getUiFontFamily,
  LATIN_UI_FONT_FAMILY,
  THAI_UI_FONT_FAMILY,
} from "@mobile/theme/uiFontFamily";
import { designMixSectionTitle } from "@mobile/design/designMixType";

/** @deprecated Prefer `useThemeColors()` for theme-aware UI. Static light palette for legacy imports. */
export const colors = lightColors;

/*
 * The corner radii this theme shares with brand-shell are read from it and
 * never typed here, so the app theme and brand-shell cannot drift apart
 * (#3347). Every key is one of them. Change those radii in
 * packages/brand-shell/src/tokens.ts. brand-spacing-radii-source.test.ts
 * fails if a shared radius is typed here again.
 */
export const radii = {
  sm: brandRadii.sm,
  md: brandRadii.md,
  lg: brandRadii.lg,
  xl: brandRadii.xl,
  /**
   * Fully rounded. Owner set the primary-button roundness as "360" on
   * 2026-08-05; any radius past half the control height renders identically,
   * so the pill reuses this token rather than adding a second one that would
   * split the mobile token set away from the shared web tokens.
   */
  chip: brandRadii.chip,
} as const;

/*
 * The spacing keys this theme shares with brand-shell are read from it and
 * never typed here (#3347). `homeStackGap` is app-only and stays here.
 * brand-shell also has `section` and `shell`, which this object has never
 * exported; do not spread brandSpacing or those keys join the theme and the
 * order below changes. brand-spacing-radii-source.test.ts fails if a shared
 * key is typed here again.
 */
export const spacing = {
  xs: brandSpacing.xs,
  sm: brandSpacing.sm,
  homeStackGap: 24,
  md: brandSpacing.md,
  lg: brandSpacing.lg,
  xl: brandSpacing.xl,
} as const;

/**
 * Static scale tokens stay `as const` so RN `fontWeight` literals stay narrow.
 * `family` is a getter — LocaleProvider syncs Anuphan vs DM Sans via uiFontFamily.
 */
const typographyScale = {
  action: 17,
  actionLineHeight: 22,
  actionWeight: "700",
  body: 17,
  bodyLineHeight: 23,
  bodyWeight: "400",
  caption: 13,
  captionLineHeight: 18,
  captionWeight: "400",
  thaiFamily: THAI_UI_FONT_FAMILY,
  /** Stable Latin stack for tests / explicit Latin-only surfaces. */
  latinFamily: LATIN_UI_FONT_FAMILY,
  headline: 28,
  iconStrokeWidth: 1.75,
  label: 15,
  labelLineHeight: 20,
  labelWeight: "500",
  letterSpacing: 0,
  navLabelWeight: "400",
  pageTitle: 34,
  pageTitleLineHeight: 41,
  pageTitleWeight: "600",
  sectionTitle: 28,
  sectionTitleWeight: "800",
  title: 22,
  titleLineHeight: 28,
  titleWeight: "600",
  /*
   * Above the heading scale, for figures that must read as figures.
   *
   * `lineTh` is the Thai leading and is NOT optional. Anuphan carries marks
   * above and below the line that DM Sans has no equivalent for, so a box
   * measured against Latin clips them — the #2630 failure, one scale step
   * larger. happy-dom has no font metrics, so only a device can see it.
   */
  display: { size: 44, line: 52, lineTh: 58 },
  displayLg: { size: 56, line: 64, lineTh: 72 },
} as const;

export const typography = {
  ...typographyScale,
  get family(): string {
    return getUiFontFamily();
  },
  /** Local design mix: every section title in the app at 16 (owner, 2026-10-07). */
  get sectionTitle(): number {
    return designMixSectionTitle()?.fontSize ?? typographyScale.sectionTitle;
  },
  /** Local design mix: page titles at 16 too (owner, 2026-10-07). */
  get pageTitle(): number {
    return designMixSectionTitle()?.fontSize ?? typographyScale.pageTitle;
  },
  get pageTitleLineHeight(): number {
    return designMixSectionTitle()?.lineHeight ?? typographyScale.pageTitleLineHeight;
  },
};

export const shadows = {
  // Frosted pill: outer lift + the inset top highlight that gives glass its
  // rim. Without the inset the panel reads flat and the frost is lost.
  bottomNavCss:
    "0 8px 26px rgba(0, 0, 0, 0.4), inset 0 1px 0 rgba(255, 255, 255, 0.16)",
  bottomNav: {
    elevation: 12,
    shadowColor: "#102217",
    shadowOffset: { width: 0, height: -8 },
    shadowOpacity: 0.14,
    shadowRadius: 30,
  },
  cardCss: "0 4px 16px rgba(0, 0, 0, 0.05)",
  card: {
    elevation: 2,
    shadowColor: "#000000",
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.05,
    shadowRadius: 16,
  },
  // Phones only: the soft deep-green edge round a white icon on the design guide's
  // main button. Web draws the same edge as a CSS drop-shadow filter instead.
  buttonIconEdge: {
    shadowColor: "rgba(0, 93, 70, 0.48)",
    shadowOffset: { width: 0, height: 0 },
    shadowOpacity: 1,
    shadowRadius: 1.5,
  },
} as const;
