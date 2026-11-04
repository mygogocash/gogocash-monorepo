import type { TextStyle } from "react-native";

import { isDesignMixOn } from "@mobile/design/designMix";
import { darkColors, lightColors } from "@mobile/theme/colorPalettes";

/**
 * Local design mix "iPhone text weights" (owner, 2026-10-07): every text on
 * Home takes the weight Apple's text styles give its role. Light and Thin are
 * for very large numbers only, so no Home role uses them.
 */
export const IOS_TEXT_WEIGHT = {
  /** Large title / greeting: Bold. */
  title: "700",
  /** Section headers in Apple's apps: Bold. */
  sectionTitle: "700",
  /** Headline: card titles and shop names, SemiBold. */
  headline: "600",
  /** Prominent button words: SemiBold. */
  button: "600",
  /** Short labels under icons and in the tab bar: Medium. */
  label: "500",
  /** Body, subheadline, footnote and caption: Regular. */
  body: "400",
} as const;

export type IosTextRole = keyof typeof IOS_TEXT_WEIGHT;

export function iosTextWeight(role: IosTextRole): TextStyle | null {
  return isDesignMixOn("iosTextWeights") ? { fontWeight: IOS_TEXT_WEIGHT[role] } : null;
}

/** The bank apps' and iPhone's tab-bar word size, for tab-bar words only. */
export const DESIGN_MIX_TAB_BAR_TEXT_SIZE = 10;
/** The smallest text anywhere else (owner, 2026-10-07; iPhone's smallest is 11). */
export const DESIGN_MIX_MIN_TEXT_SIZE = 12;
/** Grey helper lines this size and under turn Light. */
const LIGHT_HELPER_MAX_TEXT_SIZE = 16;
/** Grey: the muted / soft text colours of both themes. */
const GREY_TEXT_COLORS: ReadonlySet<string> = new Set(
  [lightColors.muted, lightColors.textSoft, darkColors.muted, darkColors.textSoft].map((color) =>
    color.toLowerCase(),
  ),
);
/** Faded: white or black text drawn see-through, like "Last Updated". */
const FADED_TEXT_MAX_ALPHA = 0.85;

/**
 * "text": everything by default. "tabBar": tab-bar words, the only text under
 * 12. "greeting": the Home greeting, the only words over 16 (owner's choice).
 * "input": a text field, whose line height is left to the field.
 */
/**
 * "guide": a design-guide page sets its own exact size, line and weight
 * (owner approved the guide, 2026-10-08), so the older ladder leaves it alone.
 */
export type DesignMixTextRole = "text" | "tabBar" | "greeting" | "input" | "guide";

/** Words, numbers (money, scores, ranks) and emoji icons each follow their own ladder. */
export type DesignMixTextKind = "words" | "number" | "emoji";

/** Words: 16 is the title size and the largest (owner, 2026-10-07). */
const DESIGN_MIX_MAX_WORD_SIZE = 16;

/** Line height for each size on the ladder: iPhone's fixed leading, with room for Thai marks. */
const DESIGN_MIX_LINE_HEIGHT: Readonly<Record<number, number>> = {
  10: 14,
  12: 16,
  14: 20,
  16: 22,
  20: 24,
  22: 28,
  28: 34,
  34: 40,
};

const NUMBER_TEXT = /^[+\-\u2212]?\s*[\u0E3F$\u20AC]?\s*[\d\u2022*#][\d\u2022*#.,:\s/%x\u00D7-]*\s*(%|THB|\u0E1A\u0E32\u0E17|GGQ|pts|th|st|nd|rd|K|M)?$/i;
const EMOJI_ONLY_TEXT = /^(?:[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\uFE0F\u200D\u20E3]|\s)+$/u;

/** Which ladder a text's plain content follows. */
export function designMixTextKind(text: string | null | undefined): DesignMixTextKind {
  const value = text?.trim();
  if (!value) return "words";
  if (EMOJI_ONLY_TEXT.test(value)) return "emoji";
  return NUMBER_TEXT.test(value) && /\d/.test(value) ? "number" : "words";
}

/**
 * Local design mix "app text rules" (owner, 2026-10-07): every text size is
 * an even number at the Thai bank apps' scale. Odd sizes drop to the even
 * size below (13 → 12, 15 → 14, 17 → 16); nothing is under 12 except the
 * tab-bar words, which are 10.
 */
export function designMixTextSize(size: number, role: DesignMixTextRole = "text"): number {
  if (role === "tabBar" && size <= DESIGN_MIX_TAB_BAR_TEXT_SIZE) return DESIGN_MIX_TAB_BAR_TEXT_SIZE;
  if (size < DESIGN_MIX_MIN_TEXT_SIZE) return DESIGN_MIX_MIN_TEXT_SIZE;
  return Math.floor(size / 2) * 2;
}

/** Numbers: 16 in lists, 20 for stats, 28 for key amounts, 34 for the one big number. */
function designMixNumberSize(size: number): number {
  if (size < 17) return designMixTextSize(size);
  if (size < 20) return 16;
  if (size < 24) return 20;
  if (size < 32) return 28;
  return 34;
}

function designMixLadderSize(size: number, role: DesignMixTextRole, kind: DesignMixTextKind): number {
  if (kind === "number") return designMixNumberSize(size);
  const even = designMixTextSize(size, role);
  return role === "greeting" ? even : Math.min(even, DESIGN_MIX_MAX_WORD_SIZE);
}

function numericWeight(weight: unknown): number {
  if (weight == null || weight === "normal") return 400;
  if (weight === "bold") return 700;
  const parsed = Number.parseInt(String(weight), 10);
  return Number.isFinite(parsed) ? parsed : 400;
}

function isGreyText(color: unknown): boolean {
  if (typeof color !== "string") return false;
  const value = color.trim().toLowerCase();
  if (GREY_TEXT_COLORS.has(value)) return true;
  const rgba = /^rgba\(\s*[\d.]+\s*,\s*[\d.]+\s*,\s*[\d.]+\s*,\s*([\d.]+)\s*\)$/.exec(value);
  return rgba !== null && Number(rgba[1]) < FADED_TEXT_MAX_ALPHA;
}

/**
 * One ladder for the whole app (owner, 2026-10-07):
 * - sizes: words 10 (tab bar) / 12 / 14 / 16; numbers 16 / 20 / 28 / 34;
 *   the Home greeting keeps 22; emoji icons are left alone;
 * - a fixed line height per size (a one-line text only ever gets a tighter
 *   line, never a taller one, so fixed-height slots keep their box);
 * - a lighter look: Heavy and Black become Bold, SemiBold and Medium become
 *   Regular (Bold when the text was a heading over 16), grey or faded helper
 *   lines up to 16 become Light;
 * - no stretched letters (masked numbers keep theirs) and no ALL CAPS.
 */
export function applyDesignMixTextRules<T extends Record<string, unknown>>(
  style: T,
  role: DesignMixTextRole = "text",
  kind: DesignMixTextKind = "words",
  numberOfLines?: number,
): T {
  if (kind === "emoji" || role === "guide") return style;
  const next: Record<string, unknown> = { ...style };
  const original = typeof style.fontSize === "number" ? style.fontSize : null;
  if (original !== null) {
    next.fontSize = designMixLadderSize(original, role, kind);
    const lineHeight = DESIGN_MIX_LINE_HEIGHT[next.fontSize as number];
    if (role !== "input" && lineHeight !== undefined) {
      if (numberOfLines !== 1) next.lineHeight = lineHeight;
      else if (typeof style.lineHeight === "number") next.lineHeight = Math.min(style.lineHeight, lineHeight);
    }
  }
  const weight = numericWeight(style.fontWeight);
  const size = designMixTextSize(original ?? 14);
  if (weight >= 800) next.fontWeight = "700";
  else if (weight === 500 || weight === 600) next.fontWeight = size > DESIGN_MIX_MAX_WORD_SIZE ? "700" : "400";
  if (weight < 700 && size <= LIGHT_HELPER_MAX_TEXT_SIZE && isGreyText(style.color)) {
    next.fontWeight = "300";
  }
  if (kind !== "number" && style.letterSpacing) next.letterSpacing = 0;
  if (style.textTransform === "uppercase") next.textTransform = "none";
  return next as T;
}

// `null` means "not read yet". It cannot be `undefined`: an unset env is a real
// value (the new design, owner 2026-10-23), and the first read must parse it.
let cachedMixRaw: string | undefined | null = null;
let cachedMixOn = false;

/** Read once per env value: every Text render asks. */
export function isDesignMixTextRulesOn(): boolean {
  const raw = process.env.EXPO_PUBLIC_DESIGN_MIX;
  if (raw !== cachedMixRaw) {
    cachedMixRaw = raw;
    cachedMixOn = isDesignMixOn("appTextRules");
  }
  return cachedMixOn;
}

/** Every section title in the app (owner, 2026-10-07): 16, Bold. */
export const DESIGN_MIX_SECTION_TITLE = { fontSize: 16, lineHeight: 22, fontWeight: "700" } as const;

export function designMixSectionTitle(): typeof DESIGN_MIX_SECTION_TITLE | null {
  return isDesignMixTextRulesOn() ? DESIGN_MIX_SECTION_TITLE : null;
}

/** Names and other identity text read Regular in the mix (owner's wallet-card example, 2026-10-07). */
export function designMixRegular(): { readonly fontWeight: "400" } | null {
  return isDesignMixTextRulesOn() ? { fontWeight: "400" } : null;
}

/** Page titles read like section titles in the mix (owner, 2026-10-07): 16, Bold. */
export function designMixPageTitle(): typeof DESIGN_MIX_SECTION_TITLE | null {
  return designMixSectionTitle();
}
