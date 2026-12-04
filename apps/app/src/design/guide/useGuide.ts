import { useMemo } from "react";

import { isDesignMixOn } from "@mobile/design/designMix";
import { useOptionalTheme } from "@mobile/theme/ThemeProvider";
import { useUiFontFamilyVersion } from "@mobile/theme/uiFontFamily";

import { GUIDE, GUIDE_DARK, GUIDE_DARK_SOFT_CARD_STOPS, GUIDE_SOFT_CARD_STOPS, type GuidePalette, type GuideStop } from "./guideTokens";

/** True at night: for the few pieces that pick a different drawing, not just a colour. */
export function useGuideIsDark(): boolean {
  const night = useOptionalTheme()?.resolved === "dark";
  // Design mix `guideDark`: night mode for the guide pages. It is on wherever the mix is unset, empty or
  // `all`, production included (knowledge/delivery/design-mix-default.md). `none`, or a list without it, turns it off.
  return night && isDesignMixOn("guideDark");
}

/**
 * The design guide's colours for the theme the member sees: GUIDE by day,
 * GUIDE_DARK at night. A design-mix page reads its colours here, never from
 * GUIDE directly, so it follows Settings → Appearance like the older pages.
 * With no theme above (a bare render test), it is day.
 */
export function useGuide(): GuidePalette {
  return useGuideIsDark() ? GUIDE_DARK : GUIDE;
}

/** The mint invite card's stops for the theme. */
export function useGuideSoftCardStops(): readonly GuideStop[] {
  return useGuideIsDark() ? GUIDE_DARK_SOFT_CARD_STOPS : GUIDE_SOFT_CARD_STOPS;
}

/**
 * A StyleSheet built from the guide's colours, rebuilt when the theme (or the
 * UI font) changes. The guide's twin of useThemedStyles: a module-level
 * StyleSheet.create would freeze the day colours.
 */
export function useGuideStyles<T>(factory: (g: GuidePalette) => T): T {
  const g = useGuide();
  const fontVersion = useUiFontFamilyVersion();
  return useMemo(() => factory(g), [g, fontVersion]);
}
