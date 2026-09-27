import type { CategoryIconKey } from "@gogocash/contracts";

import type { ThemeColors } from "@mobile/theme/colorPalettes";
import {
  SERVICE_ART_ACCENTS,
  getServiceTone,
  mixHex,
  type ServiceArtPalette,
  type ServiceTone,
  type ServiceToneId,
} from "@mobile/theme/serviceColors";

/*
 * Per-category hues for the illustrated category art (category directory
 * cards, GoFood-style category circles). The same system as serviceColors.ts:
 * categories that mean what a service means borrow that service's hue (Travel
 * is Travel-blue everywhere), and the rest get their own seed in the same
 * [lightFg, lightTint, darkFg, darkTint, gradientStart] shape.
 *
 * - `fg`: a glyph on `plate`; clears 3:1 (WCAG 1.4.11) on the plate and card.
 * - `plate` / `tint`: the pastel ground behind the art. It re-tints per theme.
 * - `art`: the illustration palette. Built from the LIGHT tone only, so the
 *   art is identical in light and dark (Gojek pattern), like the service art.
 *
 * category-art-colors.test.ts measures every pair; retune here, never at a
 * call site. Colour attaches to categories, never to money figures.
 */

type ToneSeed = readonly [
  lightFg: string,
  lightTint: string,
  darkFg: string,
  darkTint: string,
  gradientStart: string,
];

type CategoryHue = ServiceToneId | ToneSeed;

const CATEGORY_HUES: Record<CategoryIconKey, CategoryHue> = {
  shopping: "shop",
  travel: "travel",
  food: "quest",
  finance: "spend",
  entertainment: ["#B5179E", "#FBE3F6", "#F57AE0", "#431A3D", "#E64FCB"],
  electronics: "gototrack",
  fashion: "referral",
  beauty: "favorite",
  health: "credit-score",
  home: "membership",
  education: "golink",
  gift: "deals",
  sports: ["#5C940D", "#EEF7DC", "#A9E34B", "#2A3A10", "#94D82D"],
  pets: ["#9C5B2E", "#F8EADF", "#E0A370", "#3D2717", "#D98E5B"],
  baby: ["#1B84C4", "#DDF0FA", "#66C6F2", "#0F3244", "#4DB8EA"],
  auto: ["#44658A", "#E4EBF3", "#9DB8D6", "#1F2C3B", "#7596BC"],
  services: ["#2B8A3E", "#E3F5E6", "#69DB7C", "#133A1D", "#51CF66"],
  default: "more",
};

export const CATEGORY_TONE_KEYS = Object.keys(CATEGORY_HUES) as readonly CategoryIconKey[];

export function isCategoryToneKey(key: string): key is CategoryIconKey {
  return Object.prototype.hasOwnProperty.call(CATEGORY_HUES, key);
}

/** The service a category borrows its hue from, or null for its own seed. */
export function getCategoryHueService(key: string): ServiceToneId | null {
  const hue = CATEGORY_HUES[isCategoryToneKey(key) ? key : "default"];
  return typeof hue === "string" ? hue : null;
}

export type CategoryTone = ServiceTone & {
  /** Pastel ground behind the art (same value as `tint`). */
  readonly plate: string;
  /** Illustration palette; theme-free. */
  readonly art: ServiceArtPalette;
};

function seedTone(colors: Pick<ThemeColors, "isDark">, seed: ToneSeed): ServiceTone {
  const [lightFg, lightTint, darkFg, darkTint, gradientStart] = seed;
  return {
    fg: colors.isDark ? darkFg : lightFg,
    tint: colors.isDark ? darkTint : lightTint,
    solid: lightFg,
    onSolid: "#FFFFFF",
    gradient: [gradientStart, lightFg],
  };
}

function baseTone(colors: Pick<ThemeColors, "isDark">, key: string): ServiceTone {
  const hue = CATEGORY_HUES[isCategoryToneKey(key) ? key : "default"];
  return typeof hue === "string" ? getServiceTone(colors, hue) : seedTone(colors, hue);
}

/**
 * The art palette for a LIGHT tone — the same derivation getServiceArtPalette
 * uses for services (category-art-colors.test.ts proves they agree), so both
 * sets share one depth shade, one pastel and the shared gold accents.
 */
export function artPaletteFromTone(tone: ServiceTone): ServiceArtPalette {
  const [light, base] = tone.gradient;
  return {
    light,
    base,
    deep: mixHex(base, SERVICE_ART_ACCENTS.depth, 0.3),
    pale: tone.tint,
    soft: mixHex(light, SERVICE_ART_ACCENTS.shine, 0.5),
    goldLight: SERVICE_ART_ACCENTS.goldLight,
    gold: SERVICE_ART_ACCENTS.gold,
    goldDeep: SERVICE_ART_ACCENTS.goldDeep,
    shine: SERVICE_ART_ACCENTS.shine,
  };
}

const ART_TONE_SOURCE = { isDark: false } as const;

/** Theme-free illustration palette for one category key (unknown → default). */
export function getCategoryArtPalette(key: string): ServiceArtPalette {
  return artPaletteFromTone(baseTone(ART_TONE_SOURCE, key));
}

/** Plate, glyph and art colours for one category key (unknown → default). */
export function getCategoryTone(
  colors: Pick<ThemeColors, "isDark">,
  key: string,
): CategoryTone {
  const tone = baseTone(colors, key);
  return { ...tone, plate: tone.tint, art: getCategoryArtPalette(key) };
}
