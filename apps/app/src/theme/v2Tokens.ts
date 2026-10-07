import type { GradientFillStop } from "@mobile/components/GradientFill";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { designMixSectionTitle } from "@mobile/design/designMixType";

/*
 * v2 (Gojek-pattern) shell tokens.
 *
 * Kept beside, not inside, the shared tokens: `radii` in tokens.ts is pinned
 * by web-design-parity, and the shared palette re-skins web/admin through
 * packages/brand-shell. v2 surfaces read these; legacy and desktop never do.
 * Spec: docs/superpowers/plans/2026-09-26-gogocash-2.0-gojek-design-system.md.
 */

/** Corner radii by role (dp). */
export const v2Shape = {
  pill: 999,
  sheet: 24,
  card: 16,
  tile: 14,
  logo: 12,
  strip: 10,
  chip: 999,
  quickAction: 8,
} as const;

/** 4dp spacing grid. `gutter` is the page edge; `module` separates sections. */
export const v2Space = {
  xxs: 4,
  xs: 8,
  sm: 12,
  md: 16,
  lg: 20,
  module: 24,
  xl: 32,
  gutter: 16,
  gridGutter: 12,
} as const;

/** Type roles on the allowed scale (type-scale.test): 13 / 15 / 17 / 20 / 22 / 28. */
const V2_SECTION_TYPE = { fontSize: 20, lineHeight: 26, fontWeight: "700" as const };

export const v2Type = {
  caption: { fontSize: 13, lineHeight: 18 },
  body: { fontSize: 15, lineHeight: 22 },
  label: { fontSize: 13, lineHeight: 18, fontWeight: "600" as const },
  title: { fontSize: 17, lineHeight: 24, fontWeight: "700" as const },
  // Local design mix: every section title in the app at 16 Bold (owner, 2026-10-07).
  get section() {
    return designMixSectionTitle() ?? V2_SECTION_TYPE;
  },
  headline: { fontSize: 22, lineHeight: 28, fontWeight: "800" as const },
  amount: { fontSize: 22, lineHeight: 28, fontWeight: "800" as const },
  display: { fontSize: 28, lineHeight: 34, fontWeight: "800" as const },
} as const;

/**
 * OS text-size cap for short labels in fixed-width v2 chrome: bottom-bar tabs
 * and service tiles (200% device pass, 2026-09-27). The label still grows by
 * 30%, and each control keeps its full accessibilityLabel for screen readers.
 * Body copy and money figures are never capped with this.
 */
export const v2ChromeLabelMaxFontScale = 1.3;

/** Thai script, which sets no spaces between words. */
const THAI_SCRIPT = /[\u0E00-\u0E7F]/u;

/**
 * Lines a short chrome label may take: one for a single Latin word, so it is
 * never split mid-word ("Hom / e"), and two for a phrase ("Khuyến mãi"), so it
 * wraps between its words instead of truncating.
 *
 * Any label with Thai script keeps the legacy two lines. Thai has no spaces,
 * so a space-free Thai label is usually several words ("คะแนนเรตติ้งของฉัน"),
 * and Android, iOS and browsers break it on dictionary word boundaries. One
 * line would shrink it on native, or cut it on web, at the default text size.
 */
export function v2ChromeLabelLines(label: string): 1 | 2 {
  const text = label.trim();
  return THAI_SCRIPT.test(text) || /\s/.test(text) ? 2 : 1;
}

export type V2Surfaces = {
  /** Page ground on v2 menu pages: hairline cards on white (light). */
  readonly page: string;
  /** Hairline for v2 cards — lighter than `border`, which reads heavy on white. */
  readonly borderSubtle: string;
  /** Headlines and money figures only; labels keep `ink`. */
  readonly inkStrong: string;
  readonly skeletonBase: string;
  /** Shimmer highlight painted over `skeletonBase`. */
  readonly sheen: string;
  /** Scrim behind sheets and dialogs. */
  readonly scrim: string;
};

export function v2Surfaces(colors: Pick<ThemeColors, "isDark">): V2Surfaces {
  return colors.isDark
    ? {
        page: "#0F1110",
        borderSubtle: "#242A28",
        inkStrong: "#F4F7F5",
        skeletonBase: "#1F2522",
        sheen: "rgba(255, 255, 255, 0.07)",
        scrim: "rgba(0, 0, 0, 0.6)",
      }
    : {
        page: "#FFFFFF",
        borderSubtle: "#EFEFEF",
        inkStrong: "#1F2421",
        skeletonBase: "#F0F2F1",
        sheen: "rgba(255, 255, 255, 0.65)",
        scrim: "rgba(15, 17, 16, 0.45)",
      };
}

/**
 * Home hero band: brand tint held for the top 40%, fading into the page so the
 * cashback card can overlap it. A campaign colour may replace the tint only
 * when the CMS supplies one — never guessed from artwork.
 */
/**
 * Home green header + greeting band (owner 2026-09-27: members loved the legacy
 * "Hi {name}!" on green). Same family as the legacy header (#006B52 → #20C7A1).
 * White text sits only on the deep stops (#006B52 6.5:1, #007359 5.8:1,
 * #007A5D 5.3:1); the band brightens to the legacy mint only where the ads
 * carousel overlaps it, never under copy.
 */
export function v2HomeHeaderGradient(
  colors: Pick<ThemeColors, "isDark">,
): ReadonlyArray<GradientFillStop> {
  return colors.isDark
    ? [
        ["0", "#0B4A3B"],
        ["1", "#0B4A3B"],
      ]
    : [
        ["0", "#006B52"],
        ["1", "#007359"],
      ];
}

export function v2HomeGreetingBandGradient(
  colors: Pick<ThemeColors, "isDark">,
): ReadonlyArray<GradientFillStop> {
  return colors.isDark
    ? [
        ["0", "#0B4A3B"],
        ["0.5", "#0D3D32"],
        ["1", "#0F1110"],
      ]
    : [
        ["0", "#007359"],
        ["0.45", "#007A5D"],
        ["1", "#20C7A1"],
      ];
}

/** Text and glyphs on the green header / greeting band. */
export const v2OnHomeGreen = "#FFFFFF";

/**
 * Deep brand-green wallet hero (Home guest cashback card). White text clears
 * WCAG AA on every stop (#007D5E 5.1:1 → #005C45 8.0:1); the brand greens
 * (#00CC99 2.08:1, #00AA80 2.97:1) do not, which is why this card never puts
 * white on them or dark ink on mint.
 */
export function v2WalletHeroGradient(
  colors: Pick<ThemeColors, "isDark">,
): ReadonlyArray<GradientFillStop> {
  return colors.isDark
    ? [
        ["0", "#006B50"],
        ["1", "#004A38"],
      ]
    : [
        ["0", "#007D5E"],
        ["1", "#005C45"],
      ];
}

/** Content on the wallet hero: text/icons, and the soft chip/ring fill. */
export const v2OnWalletHero = {
  ink: "#FFFFFF",
  soft: "rgba(255,255,255,0.16)",
  ring: "rgba(255,255,255,0.14)",
} as const;

export function v2HeroGradient(
  colors: Pick<ThemeColors, "isDark">,
): ReadonlyArray<GradientFillStop> {
  return colors.isDark
    ? [
        ["0", "#0B4A3B"],
        ["0.4", "#0D3D32"],
        ["1", "#0F1110"],
      ]
    : [
        ["0", "#B9F0E0"],
        ["0.4", "#D3F7EC"],
        ["1", "#FFFFFF"],
      ];
}

export type StatusToneId = "success" | "pending" | "danger" | "info" | "neutral";

export type StatusTone = { readonly fg: string; readonly tint: string };

/*
 * Semantic chips for money and order states (Activity). Text sits on the tint,
 * so every pair clears 4.5:1 — v2-tokens-contrast.test.ts measures them.
 * Colour is never the only cue: chips always carry a label.
 */
export function v2StatusTone(
  colors: Pick<ThemeColors, "isDark">,
  tone: StatusToneId,
): StatusTone {
  const light: Record<StatusToneId, StatusTone> = {
    success: { fg: "#0B7A55", tint: "#DDF5EA" },
    pending: { fg: "#9A5700", tint: "#FFF1D6" },
    danger: { fg: "#C21D24", tint: "#FDE4E5" },
    info: { fg: "#1463C4", tint: "#E1EEFD" },
    neutral: { fg: "#55606B", tint: "#EEF0F2" },
  };
  const dark: Record<StatusToneId, StatusTone> = {
    success: { fg: "#4ADE9B", tint: "#12382A" },
    pending: { fg: "#F5B849", tint: "#3D3017" },
    danger: { fg: "#FF8A8F", tint: "#45191C" },
    info: { fg: "#7FB6FF", tint: "#152C4A" },
    neutral: { fg: "#B6C0CA", tint: "#262D33" },
  };
  return (colors.isDark ? dark : light)[tone];
}
