/**
 * The admin design set, as rules a linter can apply.
 *
 * The set itself — the eight roles and the twenty-five colours — is declared in
 * `src/lib/adminDesignSet.ts`, which is what a developer reads. This file is the
 * machine-readable twin: the same set, plus the mapping from every off-set value
 * to the on-set one that replaces it. A test pins the two together so they cannot
 * drift apart.
 *
 * Consumed by `check-design-set.mjs`, which is the whole-tree gate.
 */

/** The eight role classes. Using one of these is always correct. */
export const ROLE_CLASSES = Object.freeze({
  "text-hero": 36,
  "text-page-desc": 16,
  "text-head-lg": 24,
  "text-head-lg-desc": 16,
  "text-head-md": 18,
  "text-head-md-desc": 14,
  "text-head-sm": 14,
  "text-head-sm-desc": 11,
});

/**
 * Every other text-size class that resolves in this project: Tailwind's own
 * scale plus the `--text-*` tokens the theme adds. Values in px.
 */
export const OFF_SET_SIZES = Object.freeze({
  "text-xs": 12,
  "text-sm": 14,
  "text-base": 16,
  "text-lg": 18,
  "text-xl": 20,
  "text-2xl": 24,
  "text-3xl": 30,
  "text-4xl": 36,
  "text-5xl": 48,
  "text-6xl": 60,
  "text-7xl": 72,
  "text-8xl": 96,
  "text-9xl": 128,
  "text-title-2xl": 72,
  "text-title-xl": 60,
  "text-title-lg": 48,
  "text-title-md": 36,
  "text-title-sm": 30,
  "text-theme-xl": 20,
  "text-theme-sm": 14,
  "text-theme-xs": 12,
});

/**
 * Which role a given pixel size lands on. Sizes above the hero collapse onto the
 * hero, because the set has no bigger step; everything else takes the nearest.
 * A header and its description share a size in two places, so the header wins —
 * a wrong tier is a smaller mistake than a wrong kind.
 */
const ROLE_FOR_PX = Object.freeze({
  11: "text-head-sm-desc",
  14: "text-head-sm",
  16: "text-page-desc",
  18: "text-head-md",
  24: "text-head-lg",
  36: "text-hero",
});

const ROLE_STEPS = Object.keys(ROLE_FOR_PX)
  .map(Number)
  .sort((a, b) => a - b);

/**
 * The nearest role to an arbitrary pixel size. A tie rounds to the LARGER step:
 * 12px sits exactly between 11 and 14, and text that is already small is the
 * text a tie should not shrink further.
 */
export function roleForPx(px) {
  let best = ROLE_STEPS[0];
  for (const step of ROLE_STEPS) {
    if (Math.abs(step - px) <= Math.abs(best - px)) best = step;
  }
  return ROLE_FOR_PX[best];
}

/** The size a role renders at, for the linter's suggestion text. */
export function pxForRole(role) {
  return ROLE_CLASSES[role];
}

/** The twenty-five colours, grouped by meaning, exactly as the owner gave them. */
export const COLOR_MEANINGS = Object.freeze({
  neutral: [
    "white",
    "gray-300",
    "gray-400",
    "gray-600",
    "gray-800",
    "gray-900",
  ],
  wrong: ["red-300", "red-500", "red-600", "red-700", "red-800"],
  brand: ["brand-300", "brand-400", "brand-500", "brand-700", "brand-900"],
  warning: ["amber-600", "amber-700", "warning-800", "amber-950", "orange-800"],
  worked: ["success-600", "green-700", "green-800", "emerald-900"],
});

/** The status tag keeps its own palette; allowed in the badge component only. */
export const STATUS_TAG_COLORS = Object.freeze([
  "blue-light-500",
  "brand-400",
  "brand-500",
  "error-500",
  "error-600",
  "gray-700",
  "orange-400",
  "success-500",
  "success-600",
  "warning-600",
]);

export const STATUS_TAG_FILE = "src/components/ui/badge/Badge.tsx";

const SET_COLORS = new Set(Object.values(COLOR_MEANINGS).flat());

/**
 * Which meaning an off-set family belongs to, so a replacement is suggested from
 * the right group rather than the nearest hue. Families the set has no home for
 * fall back to neutral, which is the honest answer: the screen has to decide.
 */
const FAMILY_MEANING = Object.freeze({
  gray: "neutral",
  slate: "neutral",
  zinc: "neutral",
  neutral: "neutral",
  stone: "neutral",
  black: "neutral",
  red: "wrong",
  error: "wrong",
  rose: "wrong",
  pink: "wrong",
  "theme-pink": "wrong",
  brand: "brand",
  blue: "brand",
  "blue-light": "brand",
  indigo: "brand",
  violet: "brand",
  purple: "brand",
  "theme-purple": "brand",
  sky: "brand",
  cyan: "brand",
  amber: "warning",
  warning: "warning",
  orange: "warning",
  yellow: "warning",
  success: "worked",
  green: "worked",
  emerald: "worked",
  teal: "worked",
  lime: "worked",
});

/**
 * The nearest on-set colour to an off-set one: same meaning where we know it,
 * then the closest shade number within that meaning. `white` has no shade, so a
 * family with no number resolves to the lightest entry of its meaning.
 */
/** Names with no shade number, which the arithmetic below cannot place. */
const UNSHADED = Object.freeze({ white: "white", black: "gray-900" });

export function nearestColor(token) {
  if (token in UNSHADED) return UNSHADED[token];
  const match = /^(.*)-(\d+)$/.exec(token);
  const family = match ? match[1] : token;
  const shade = match ? Number(match[2]) : 0;
  const meaning = FAMILY_MEANING[family] ?? "neutral";
  const candidates = COLOR_MEANINGS[meaning];

  // A tie moves to the DARKER shade: gray-500 becomes gray-600, not gray-400.
  // Contrast is the safer direction to be wrong in, and it is the move the
  // owner already approved when they saw the census.
  let best = candidates[0];
  let bestGap = Infinity;
  for (const candidate of candidates) {
    const candidateShade = Number(/-(\d+)$/.exec(candidate)?.[1] ?? 0);
    const gap = Math.abs(candidateShade - shade);
    if (gap <= bestGap) {
      bestGap = gap;
      best = candidate;
    }
  }
  return best;
}

/** Class words that begin `text-` but set neither size nor colour. */
const NON_STYLE_TEXT = new Set([
  "text-left",
  "text-center",
  "text-right",
  "text-justify",
  "text-start",
  "text-end",
  "text-wrap",
  "text-nowrap",
  "text-balance",
  "text-pretty",
  "text-clip",
  "text-ellipsis",
  "text-current",
  "text-inherit",
  "text-transparent",
]);

/** Strips `dark:`, `hover:`, `lg:` and friends. */
function bareClass(word) {
  const at = word.lastIndexOf(":");
  return at === -1 ? word : word.slice(at + 1);
}

const ARBITRARY = /^text-\[(-?[\d.]+)(px|rem|em)]$/;

/**
 * The nearest role and what it renders at. A size that sits between two roles —
 * 12px is the big one, with 926 uses split almost evenly between labels and
 * hints — names both, because only a human can say which the text is.
 */
function suggestRole(px) {
  const ranked = ROLE_STEPS.map((step) => ({
    step,
    gap: Math.abs(step - px),
  })).sort((a, b) => a.gap - b.gap || b.step - a.step);

  const first = ROLE_FOR_PX[ranked[0].step];
  const second = ROLE_FOR_PX[ranked[1]?.step];
  const near = `${first} (${pxForRole(first)}px)`;
  if (!second || ranked[1].gap - ranked[0].gap > 2) return near;
  return `${near} or ${second} (${pxForRole(second)}px) — pick by role, not by size`;
}

/**
 * Every way this file's rules are broken inside one class chunk.
 * Returns `{ rule, token, use }` for each, where `use` is the replacement.
 */
export function designSetViolations(chunk, { file = "" } = {}) {
  const inStatusTag = file.replace(/\\/g, "/").endsWith(STATUS_TAG_FILE);
  const found = [];

  for (const raw of chunk.split(/\s+/)) {
    const word = bareClass(raw.trim());
    if (!word.startsWith("text-") || NON_STYLE_TEXT.has(word)) continue;

    if (word in ROLE_CLASSES) continue;

    if (word in OFF_SET_SIZES) {
      const px = OFF_SET_SIZES[word];
      found.push({ rule: "size", token: word, use: suggestRole(px) });
      continue;
    }

    const arbitrary = ARBITRARY.exec(word);
    if (arbitrary) {
      const px =
        arbitrary[2] === "px"
          ? Number(arbitrary[1])
          : Math.round(Number(arbitrary[1]) * 16);
      found.push({ rule: "size", token: word, use: suggestRole(px) });
      continue;
    }

    // Colours: strip an opacity suffix, then judge the shade.
    const token = word.slice("text-".length).replace(/\/\d+$/, "");
    if (!/^[a-z-]+(?:-\d+)?$/.test(token)) continue;
    if (SET_COLORS.has(token)) continue;
    if (inStatusTag && STATUS_TAG_COLORS.includes(token)) continue;

    found.push({
      rule: "color",
      token: word,
      use: `text-${nearestColor(token)}`,
    });
  }

  return found;
}
