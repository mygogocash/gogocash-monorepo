import type { ThemeColors } from "@mobile/theme/colorPalettes";
import type { ResolvedTheme } from "@mobile/theme/resolveTheme";

export type ThemeSurfaces = {
  readonly bottomNavBackground: string;
  readonly bottomNavBorder: string;
  readonly desktopShellShadow: string;
  readonly localeButtonBackground: string;
  readonly localeButtonBorder: string;
  readonly localeButtonOpenBackground: string;
  readonly localeButtonOpenBorder: string;
  readonly footerDivider: string;
  readonly footerHeading: string;
  readonly footerLink: string;
  readonly footerMuted: string;
  readonly metricTilePrimaryBackground: string;
  readonly metricTilePrimaryBorder: string;
  readonly metricIconBackground: string;
  readonly profileSurfaceMobile: string;
  readonly profileContentInner: string;
};

export function getThemeSurfaces(colors: ThemeColors, resolved: ResolvedTheme): ThemeSurfaces {
  const isDark = resolved === "dark";

  return {
    // Frosted nav: this fill sits ON TOP of a BlurView, so it is a tint rather
    // than a background. At the old 0.95 the blur behind it was invisible — the
    // pill read as an opaque slab and the BlurView was pure cost for no effect.
    //
    // 0.52 is the approved design's value and it is the ONLY tint on the pill:
    // bottomNavBlurLayer zeroes expo-blur's own scrim, which would otherwise
    // compound with this one and land near 0.79.
    bottomNavBackground: isDark ? "rgba(24,29,27,0.52)" : "rgba(255,255,255,0.52)",
    // Light hairline, not a dark rule: on glass the top edge should catch light
    // like the rim of a frosted panel. A dark border reads as a solid card.
    bottomNavBorder: isDark ? "rgba(255,255,255,0.14)" : "rgba(255,255,255,0.55)",
    desktopShellShadow: isDark
      ? "0 1px 0 rgba(42,48,46,0.75)"
      : "0 1px 0 rgba(229, 231, 235, 0.75)",
    localeButtonBackground: isDark ? "rgba(26,31,29,0.9)" : "rgba(255,255,255,0.9)",
    localeButtonBorder: colors.border,
    localeButtonOpenBackground: colors.primarySoft,
    localeButtonOpenBorder: isDark ? "rgba(0, 204, 153, 0.5)" : "rgba(0, 204, 153, 0.4)",
    footerDivider: colors.border,
    footerHeading: colors.ink,
    footerLink: colors.muted,
    footerMuted: colors.muted,
    metricTilePrimaryBackground: colors.primarySoft,
    metricTilePrimaryBorder: isDark ? "rgba(0,204,153,0.35)" : "rgba(0,204,153,0.2)",
    metricIconBackground: isDark ? colors.card : "#F3FCF9",
    profileSurfaceMobile: isDark ? "rgba(26,31,29,0.9)" : "rgba(255,255,255,0.9)",
    profileContentInner: isDark ? "rgba(26,31,29,0.8)" : "rgba(255,255,255,0.8)",
  };
}
