import type { ThemeColors } from "@mobile/theme/colorPalettes";

/*
 * Per-service hues for the v2 (Gojek-pattern) shell: every service owns one
 * colour, the way Gojek's GoRide / GoFood / GoPay tiles do, so a member finds
 * a destination by colour before reading its label.
 *
 * Colour attaches to SURFACES and CATEGORIES, never to money figures (see
 * money-action-figures-stay-monochrome.test.ts). Amounts keep `ink`.
 *
 * - `fg`: the glyph on `tint`, and accent text/lines on the card. Clears 3:1
 *   (WCAG 1.4.11 graphics) on both `tint` and the card in its palette.
 * - `tint`: pastel icon plate / chip ground.
 * - `solid`: vivid fill carrying a white glyph (`onSolid`), also >= 3:1.
 * - `gradient`: two stops for premium surfaces, painted via LinearGradientFill.
 *
 * service-colors.test.ts measures every pair; retune here, never at a call site.
 */
export type ServiceToneId =
  | "shop"
  | "travel"
  | "deals"
  | "quest"
  | "favorite"
  | "golink"
  | "more"
  | "membership"
  | "gototrack"
  | "spend"
  | "credit-score"
  | "referral";

export type ServiceTone = {
  readonly fg: string;
  readonly tint: string;
  readonly solid: string;
  readonly onSolid: string;
  readonly gradient: readonly [start: string, end: string];
};

type ToneSeed = readonly [
  lightFg: string,
  lightTint: string,
  darkFg: string,
  darkTint: string,
  gradientStart: string,
];

const SEEDS: Record<ServiceToneId, ToneSeed> = {
  shop: ["#00996F", "#DDF7EE", "#3FE0B4", "#0E3A30", "#1FD6A6"],
  travel: ["#0A7BD1", "#E0F0FC", "#5CB8FF", "#0F2E47", "#3DA5F5"],
  deals: ["#E03A45", "#FDE6E8", "#FF7A82", "#471A1E", "#FF6B6B"],
  quest: ["#D06A00", "#FFEFD9", "#FFB14D", "#47300F", "#FFA43A"],
  favorite: ["#D12A68", "#FCE3ED", "#FF6FA3", "#46172A", "#FF5C95"],
  golink: ["#6D44E0", "#EDE7FD", "#A98BFF", "#2C2150", "#9272FF"],
  more: ["#52606D", "#ECEFF2", "#AEBAC6", "#27303A", "#7B8794"],
  membership: ["#B06F00", "#FDF1D6", "#F2C14E", "#43340F", "#F0B429"],
  gototrack: ["#0B8095", "#DCF3F6", "#4FD3E6", "#0E3940", "#22B8CF"],
  spend: ["#3E5FE0", "#E4E9FD", "#8FA5FF", "#1E2A55", "#6E87FF"],
  "credit-score": ["#C9530A", "#FFE9DB", "#FF9A5C", "#472611", "#FF8A3D"],
  referral: ["#A335C0", "#F5E2FA", "#E08BF5", "#3D1B47", "#CC5DE8"],
};

export const SERVICE_TONE_IDS = Object.keys(SEEDS) as readonly ServiceToneId[];

export function isServiceToneId(id: string): id is ServiceToneId {
  return Object.prototype.hasOwnProperty.call(SEEDS, id);
}

export function getServiceTone(
  colors: Pick<ThemeColors, "isDark">,
  id: string,
): ServiceTone {
  const [lightFg, lightTint, darkFg, darkTint, gradientStart] =
    SEEDS[isServiceToneId(id) ? id : "more"];
  return {
    fg: colors.isDark ? darkFg : lightFg,
    tint: colors.isDark ? darkTint : lightTint,
    // The light fg is the saturated mid-tone: vivid enough for a white glyph
    // in either theme, so a solid tile reads the same on both grounds.
    solid: lightFg,
    onSolid: "#FFFFFF",
    gradient: [gradientStart, lightFg],
  };
}

/*
 * Illustrated service art (v2 ServiceTile). Gojek keeps its 3D art identical in
 * light and dark and only re-tints the plate, so the art palette is built from
 * the LIGHT tone of each service — never from `colors.isDark`.
 *
 * Every colour an art component paints comes from here: the service's own hue
 * family (derived from SEEDS through getServiceTone) plus this small shared
 * accent set. No hex literal belongs in src/components/v2/serviceArt.
 */
export const SERVICE_ART_ACCENTS = {
  /** Warm highlight: coins, sparkles, cards, badges. */
  goldLight: "#FFE58A",
  gold: "#FFC21A",
  goldDeep: "#E39400",
  /** Specular shine and white detail. */
  shine: "#FFFFFF",
  /** Mixed into a hue to make its depth shade (never painted alone). */
  depth: "#10131F",
} as const;

export type ServiceArtPalette = {
  /** Bright top of the body gradient. */
  readonly light: string;
  /** Saturated hue: bottom of the body gradient. */
  readonly base: string;
  /** Darker in-family shade for thickness and side faces. */
  readonly deep: string;
  /** Pastel in-family detail, painted on top of the hue only. */
  readonly pale: string;
  /** Mid pastel between light and white: still visible on the plate. */
  readonly soft: string;
  readonly goldLight: string;
  readonly gold: string;
  readonly goldDeep: string;
  readonly shine: string;
};

function hexChannels(hex: string): readonly [number, number, number] {
  return [1, 3, 5].map((index) => Number.parseInt(hex.slice(index, index + 2), 16)) as unknown as readonly [
    number,
    number,
    number,
  ];
}

/** Linear sRGB mix of two #RRGGBB colours; `amount` is the share of `to`. */
export function mixHex(from: string, to: string, amount: number): string {
  const a = hexChannels(from);
  const b = hexChannels(to);
  return `#${a
    .map((channel, index) =>
      Math.round(channel + (b[index] - channel) * amount)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")
    .toUpperCase()}`;
}

const ART_TONE_SOURCE = { isDark: false } as const;

/**
 * The art palette for one service. `disabled` repaints the same silhouette in
 * the neutral More family (accents included), so a "Soon" tile still reads as
 * its service but clearly is not live.
 */
export function getServiceArtPalette(
  id: string,
  options: { readonly disabled?: boolean } = {},
): ServiceArtPalette {
  if (options.disabled) {
    const neutral = getServiceTone(ART_TONE_SOURCE, "more");
    const [light] = neutral.gradient;
    return {
      light: mixHex(light, SERVICE_ART_ACCENTS.shine, 0.3),
      base: light,
      deep: neutral.solid,
      pale: neutral.tint,
      soft: mixHex(light, SERVICE_ART_ACCENTS.shine, 0.55),
      goldLight: mixHex(neutral.tint, SERVICE_ART_ACCENTS.shine, 0.4),
      gold: mixHex(light, SERVICE_ART_ACCENTS.shine, 0.55),
      goldDeep: mixHex(light, SERVICE_ART_ACCENTS.shine, 0.15),
      shine: SERVICE_ART_ACCENTS.shine,
    };
  }
  const tone = getServiceTone(ART_TONE_SOURCE, id);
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
