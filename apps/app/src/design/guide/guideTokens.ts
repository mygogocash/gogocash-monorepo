import { Platform, type TextStyle, type ViewStyle } from "react-native";

import { shadows } from "@mobile/theme/tokens";

/**
 * The GoGoCash design guide, day mode, iPhone (owner approved the guide and
 * all 7 picks, 2026-10-08 — canvas "Design guide"). Every value here is on
 * that guide; a page built from it never invents another one.
 *
 * Greens and lines are the owner's brand palette (2026-10-15): #00CC98 is the
 * main colour; #B8F2E5 mint, #00AA80 mid, #005D46 deep, #E4E4E4 grey.
 */
export const GUIDE = {
  ink: "#1F2421",
  ink2: "#56605C",
  ink3: "#6B7570",
  line: "#E4E4E4",
  lineStrong: "#D5DAD8",
  surface: "#F4F6F5",
  /** Pure white, in both modes: words and icons on the green band, buttons and dark cards. */
  white: "#FFFFFF",
  /** The page ground under everything (white by day). */
  page: "#FFFFFF",
  /** Cards, sheets, rows and pills that sit on the page (white by day). */
  card: "#FFFFFF",
  /** A pill raised above a Surface track, the picked tab (white by day, a step above the cards at night). */
  raised: "#FFFFFF",
  /** A label laid over a photo: the card colour, nearly opaque. */
  veil: "rgba(255, 255, 255, 0.92)",
  /** The dark pill with white words ("Copied", a picked chip): Ink by day, a lifted dark grey at night. */
  solid: "#1F2421",
  solidPressed: "#56605C",
  /** Icons, the active nav tab, bars, switches on (owner icon shade 3, 2026-10-15). */
  green: "#00AA80",
  /** Green words on white or mint (the main green is too light to read as words). */
  greenText: "#005D46",
  /** The main button and every box with white words (owner pick 1, 2026-10-15). */
  button: "#00CC98",
  greenPressed: "#00AA80",
  /** Icon discs and soft fills: a very pale mint (owner icon shade 3, 2026-10-15). */
  tint: "#E6FAF5",
  /** The edge round a Tint box: brand mint by day. */
  tintEdge: "#B8F2E5",
  amber: "#B35C00",
  amberBg: "#FFF4E0",
  red: "#C2410C",
  redBg: "#FDECE7",
  /** A saved heart (owner picked bright red over Red, 2026-10-10 — today's app red). */
  heart: "#CD0D0D",
  gold: "#E8A317",
  goldLight: "#FFD666",
  silver: "#9AA3A0",
  bronze: "#C27A3E",
  dim: "rgba(16, 24, 20, 0.45)",
  /** The tab track on the green band. */
  onBandSoft: "rgba(255, 255, 255, 0.18)",
  /** Round buttons on the green band. */
  onBandButton: "rgba(255, 255, 255, 0.2)",
  onBandWords: "rgba(255, 255, 255, 0.8)",
  /** Quieter words on the band ("ผู้นำตอนนี้") and on the dark ads card. */
  onBandWordsSoft: "rgba(255, 255, 255, 0.75)",
  /** The round line's track on the band, and the ring round its today dot. */
  onBandTrack: "rgba(255, 255, 255, 0.25)",
  onBandRing: "rgba(255, 255, 255, 0.35)",
  /** The points pill on the dark ads card. */
  onDarkSoft: "rgba(255, 255, 255, 0.16)",
  /** Count badges on tiles ("คูปอง 2"). */
  badge: "#E8590C",
  /** LINE's own green, on the LINE task tile and the share sheet's LINE button. */
  lineBrand: "#06C755",
  /** Messenger's and Facebook's own blues, on the share sheet's buttons only (owner picked share A, 2026-10-18). */
  messengerBrand: "#0A7CFF",
  facebookBrand: "#1877F2",
} as const;

export type GuideColor = keyof typeof GUIDE;
export type GuidePalette = { readonly [K in GuideColor]: string };

/**
 * What sits on the green band. The band is the same by day and night, so the
 * white pills and buttons on it, and their deep-green words, keep the day
 * colours in both modes.
 */
export const GUIDE_ON_BAND: GuidePalette = Object.freeze({ ...GUIDE });

/**
 * Night mode for the design guide (owner, 2026-10-18: "fix the dark mode";
 * plan default: the app's shipped dark colours, so guide pages match the
 * older dark pages). Same keys as GUIDE, each mapped from `darkColors` in
 * theme/colorPalettes.ts. What stays: the band and its on-band whites, the
 * main button green (its white words keep their edge), gold, the saved
 * heart, the badge and the brand colours.
 */
export const GUIDE_DARK: GuidePalette = {
  ...GUIDE,
  ink: "#E8ECEA",
  ink2: "#AEB7B4",
  ink3: "#9AA3A0",
  line: "#2A302E",
  lineStrong: "#3A4541",
  surface: "#161B19",
  page: "#0F1110",
  card: "#1A1F1D",
  raised: "#2A302E",
  veil: "rgba(26, 31, 29, 0.92)",
  solid: "#3A4541",
  solidPressed: "#4A5652",
  green: "#33D9AD",
  greenText: "#33D9AD",
  tint: "#0D3D32",
  tintEdge: "#1E5A4A",
  amber: "#E0A95C",
  amberBg: "#3D3520",
  red: "#F87171",
  redBg: "#3A1E1C",
  dim: "rgba(0, 0, 0, 0.6)",
};

/**
 * White words on the main green (owner pick 1, 2026-10-15): white alone reads at
 * 2.1:1 there, so a soft deep-green edge (#005D46 at 48%) shapes each letter.
 * One shadow, the only text edge iPhone and Android can draw. Web takes the CSS
 * shorthand (react-native-web warns on textShadow*), phones the per-prop form.
 */
export function guideButtonWords(): TextStyle {
  // Read on draw, not on import: a page's tests may set the platform up after the guide loads.
  return {
    color: "#FFFFFF",
    ...Platform.select<TextStyle>({
      web: { textShadow: "0px 0px 1.5px rgba(0, 93, 70, 0.48)" } as TextStyle,
      default: { textShadowColor: "rgba(0, 93, 70, 0.48)", textShadowOffset: { height: 0, width: 0 }, textShadowRadius: 1.5 },
    }),
  };
}

/**
 * The icon beside those white words gets the same soft edge (owner, 2026-10-15). Put it on a View
 * around the icon: an icon is drawn, not written, so it takes a drop shadow rather than a text shadow.
 */
export function guideButtonIcon(): ViewStyle {
  // iPhone draws a CSS drop-shadow filter only behind an experimental flag, so phones take a
  // plain shadow, which follows the icon's own shape on a View with no fill.
  return Platform.select<ViewStyle>({
    web: { filter: "drop-shadow(0px 0px 1.5px rgba(0, 93, 70, 0.48))" } as ViewStyle,
    default: shadows.buttonIconEdge,
  });
}

/** 8 sizes, each with one line height (guide 2 of 7). */
export const GUIDE_LINE = { 10: 14, 12: 16, 14: 20, 16: 22, 20: 24, 22: 28, 28: 34, 44: 52 } as const;
export type GuideSize = keyof typeof GUIDE_LINE;

export type GuideStop = readonly [offset: number, color: string];

/** Top bands and money cards: 135°, the Home band's own stops (owner kept the first version, 2026-10-15). */
export const GUIDE_BAND_STOPS: readonly GuideStop[] = [
  [0, "#006B52"],
  [0.48, "#009D78"],
  [1, "#20C7A1"],
];
/** ช้อปเลย only — the owner's picked look, kept. */
export const GUIDE_SHOP_BUTTON_STOPS: readonly GuideStop[] = [
  [0, "#22D6A6"],
  [0.52, "#00AA80"],
  [1, "#007A5A"],
];

/** Platinum on My Rating Score: guide greys with a light band through the middle, like metal (owner, 2026-10-16). */
export const GUIDE_PLATINUM_STOPS: readonly GuideStop[] = [
  [0, "#56605C"],
  [0.5, "#D5DAD8"],
  [1, "#6B7570"],
];

/** The dark "watch ads" card on Quest tasks. */
export const GUIDE_DARK_CARD_STOPS: readonly GuideStop[] = [
  [0, "#1F2421"],
  [1, "#3A4540"],
];
/** The soft green invite card on Quest tasks: brand mint. */
export const GUIDE_SOFT_CARD_STOPS: readonly GuideStop[] = [
  [0, "#B8F2E5"],
  [1, "#B8F2E5"],
];
/** The same card at night: the dark mint the older dark pages use for soft fills. */
export const GUIDE_DARK_SOFT_CARD_STOPS: readonly GuideStop[] = [
  [0, "#0D3D32"],
  [1, "#0D3D32"],
];

/** Shadows (guide 3 of 7): cards have none. */
export const GUIDE_SHADOW = {
  lift: { boxShadow: "0px 1px 2px rgba(0, 0, 0, 0.08)" },
  button: { boxShadow: "0px 1px 2px rgba(0, 0, 0, 0.10), 0px 4px 10px rgba(0, 0, 0, 0.14)" },
} as const;

/** Full round. */
export const GUIDE_ROUND = 999;
/** Page side edge. */
export const GUIDE_EDGE = 16;
