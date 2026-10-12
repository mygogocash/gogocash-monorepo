/**
 * The GoGoCash design guide, day mode, iPhone (owner approved the guide and
 * all 7 picks, 2026-10-08 — canvas "Design guide"). Every value here is on
 * that guide; a page built from it never invents another one.
 */
export const GUIDE = {
  ink: "#1F2421",
  ink2: "#56605C",
  ink3: "#6B7570",
  line: "#E6EAE8",
  lineStrong: "#D5DAD8",
  surface: "#F4F6F5",
  white: "#FFFFFF",
  /** Icons, bars, the active tab — never behind words. */
  green: "#00AA80",
  /** Green words, and every button or box with white words (pick 6). */
  greenText: "#00805F",
  greenPressed: "#006B52",
  tint: "#E7F6F0",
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
  /** LINE's own green, on the LINE task tile only. */
  lineBrand: "#06C755",
} as const;

export type GuideColor = keyof typeof GUIDE;

/** 8 sizes, each with one line height (guide 2 of 7). */
export const GUIDE_LINE = { 10: 14, 12: 16, 14: 20, 16: 22, 20: 24, 22: 28, 28: 34, 44: 52 } as const;
export type GuideSize = keyof typeof GUIDE_LINE;

export type GuideStop = readonly [offset: number, color: string];

/** Top bands and money cards: 135°, #006B52 → #009D78 → #20C7A1. */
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

/** The dark "watch ads" card on Quest tasks. */
export const GUIDE_DARK_CARD_STOPS: readonly GuideStop[] = [
  [0, "#1F2421"],
  [1, "#3A4540"],
];
/** The soft green invite card on Quest tasks. */
export const GUIDE_SOFT_CARD_STOPS: readonly GuideStop[] = [
  [0, "#E7F6F0"],
  [1, "#CDEFE3"],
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
