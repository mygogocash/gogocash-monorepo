/**
 * The admin design set, as rules a linter can apply.
 *
 * The set itself — the eight roles and the twenty-five colours — is declared in
 * `src/lib/adminDesignSet.ts`, which is what a developer reads. This file is the
 * machine-readable twin: the same set, plus the mapping from every off-set value
 * to the on-set one that replaces it. A test pins the two together so they cannot
 * drift apart.
 *
 * Consumed by `check-design-set.mjs`, which is the whole-tree gate, and by the
 * design-token ratchet `scripts/design-tokens/audit.mjs`. Both read a file
 * through `designSetChunks` and `isSuppressed` below, so they agree on which
 * classes the gate sees and which `design-ok:` comments it honours (#3357).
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

/**
 * The October 2026 redesign has its own approved guide. Inside this folder a
 * text class may use only the guide's sizes and colours, and the set above stays
 * out; outside it the guide's tokens are off-set like any other value.
 */
export const REDESIGN_DIR = "src/redesign/";

export const REDESIGN_TEXT_SIZES = Object.freeze([
  "text-ggc-page-title",
  "text-ggc-section-title",
  "text-ggc-card-title",
  "text-ggc-body",
  "text-ggc-caption",
  "text-ggc-stat-large",
  "text-ggc-stat",
  "text-ggc-id",
  "text-ggc-id-body",
  "text-ggc-control-sm",
]);

export const REDESIGN_TEXT_COLORS = Object.freeze([
  "ggc-page",
  "ggc-surface",
  "ggc-surface-raised",
  "ggc-field",
  "ggc-subtle",
  "ggc-line",
  "ggc-line-strong",
  "ggc-ink",
  "ggc-ink-muted",
  "ggc-ink-faint",
  "ggc-ink-disabled",
  "ggc-accent",
  "ggc-accent-strong",
  "ggc-on-accent",
  "ggc-accent-tint",
  "ggc-accent-tint-line",
  "ggc-accent-soft",
  "ggc-warning",
  "ggc-warning-soft",
  "ggc-notice",
  "ggc-notice-line",
  "ggc-notice-ink",
  "ggc-danger",
  "ggc-danger-strong",
  "ggc-danger-soft",
  "ggc-info",
  "ggc-info-soft",
  "ggc-gold",
  "ggc-gold-soft",
  "ggc-violet",
  "ggc-violet-soft",
  "ggc-plus",
  "ggc-plus-soft",
  "ggc-chart-green",
  "ggc-chart-blue",
  "ggc-chart-grey",
  "ggc-chart-mint",
  "ggc-chart-red",
  "ggc-chart-gold",
  "ggc-chart-violet",
  "ggc-focus",
]);

const SET_COLORS = new Set(Object.values(COLOR_MEANINGS).flat());
const REDESIGN_SIZES = new Set(REDESIGN_TEXT_SIZES);
const REDESIGN_COLORS = new Set(REDESIGN_TEXT_COLORS);
const GUIDE_SIZE = "a guide size (text-ggc-*)";
const GUIDE_COLOR = "a guide colour (text-ggc-*)";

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

/**
 * `text-shadow-*` is its own utility family — a shadow, not a size and not a
 * text colour. Judged as a colour it resolves to `white`, and the gate would
 * tell a developer to replace a shadow with a paint.
 */
const SHADOW_PREFIX = "text-shadow";

/**
 * The last `char` that sits outside brackets and parentheses. Tailwind puts a
 * colon inside both an arbitrary variant (`[&:hover]:text-sm`) and a tagged
 * arbitrary value (`text-[color:var(--x)]`), so a plain `lastIndexOf` splits
 * those in the wrong place.
 */
function lastTopLevel(word, char) {
  let depth = 0;
  for (let i = word.length - 1; i >= 0; i -= 1) {
    const c = word[i];
    if (c === "]" || c === ")") depth += 1;
    else if (c === "[" || c === "(") depth -= 1;
    else if (c === char && depth === 0) return i;
  }
  return -1;
}

/**
 * Reduces a written class to the part this file judges, and reports the pieces
 * separately so a caller can name the class as written.
 *
 * Strips, in order: variant prefixes; the important marker in BOTH syntaxes
 * (v4 writes `text-sm!`, v3 wrote `!text-sm`, and both compile here); and a
 * modifier (`/6` leading, `/50` or `/[0.5]` opacity). Every one of these was
 * once a way to write an off-set value the gate could not see.
 */
export function bareClass(word) {
  const trimmed = word.trim();

  const colon = lastTopLevel(trimmed, ":");
  const afterVariants = colon === -1 ? trimmed : trimmed.slice(colon + 1);

  const withoutImportant = afterVariants.replace(/^!/, "").replace(/!$/, "");

  const slash = lastTopLevel(withoutImportant, "/");
  const base =
    slash === -1 ? withoutImportant : withoutImportant.slice(0, slash);

  return { token: afterVariants, base };
}

/** Anything in brackets: `text-[13pt]`, `text-[#f00]`, `text-[color:var(--x)]`. */
const ARBITRARY = /^text-\[(.*)]$/;

/** Lengths Tailwind will accept for a font size, in px where we can convert. */
const TO_PX = {
  px: 1,
  rem: 16,
  em: 16,
  pt: 4 / 3,
  pc: 16,
  in: 96,
  cm: 96 / 2.54,
  mm: 9.6 / 2.54,
};
const LENGTH = /^(-?[\d.]+)(px|rem|em|pt|pc|in|cm|mm|ch|ex|vw|vh|vmin|vmax|%)$/;
const COLOR_FUNCTION = /^(rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(/;

/**
 * "text-head-sm (14px)" — the nearest role and what it renders at. A size that
 * sits between two roles — 12px is the big one, with 926 uses split almost
 * evenly between labels and hints — names both, because only a human can say
 * which the text is.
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
 * What an arbitrary value is, and what to use instead. A bracket is by
 * definition outside a fixed set, so every one of these is a finding; the only
 * question is whether it is a size or a colour, which decides the advice.
 */
function judgeArbitrary(inner) {
  const tagged = /^(length|color|number|percentage):(.*)$/.exec(inner);
  const tag = tagged?.[1];
  const value = tagged ? tagged[2] : inner;

  if (tag === "color") return { rule: "color", use: "a colour from the set" };

  const length = LENGTH.exec(value);
  if (length && (tag === "length" || tag === undefined)) {
    const px = TO_PX[length[2]] ? Number(length[1]) * TO_PX[length[2]] : null;
    return {
      rule: "size",
      use: px === null ? "a role from the set" : suggestRole(Math.round(px)),
    };
  }
  if (tag === "length") return { rule: "size", use: "a role from the set" };

  if (value.startsWith("#") || COLOR_FUNCTION.test(value)) {
    return { rule: "color", use: "a colour from the set" };
  }
  // A bare CSS variable or anything else unrecognised: a text colour is what
  // reaches for one most often, and the advice is honest either way.
  return { rule: "color", use: "a colour from the set" };
}

/**
 * How one class breaks the redesign guide, or null when it does not. Here the
 * owner's roles and colours are findings too: the guide replaces the set inside
 * the folder rather than adding to it.
 */
function redesignViolation(base) {
  if (REDESIGN_SIZES.has(base)) return null;
  const color = base.slice("text-".length);
  if (REDESIGN_COLORS.has(color)) return null;

  if (base in ROLE_CLASSES || base in OFF_SET_SIZES) {
    return { rule: "size", use: GUIDE_SIZE };
  }

  const arbitrary = ARBITRARY.exec(base);
  if (arbitrary) {
    const { rule } = judgeArbitrary(arbitrary[1]);
    return { rule, use: rule === "size" ? GUIDE_SIZE : GUIDE_COLOR };
  }

  // The same shape test the set applies below, so both judge the same words.
  if (!/^[a-z-]+(?:-\d+)?$/.test(color)) return null;
  return { rule: "color", use: GUIDE_COLOR };
}

/**
 * Every way this file's rules are broken inside one class chunk.
 * Returns `{ rule, token, use }` for each, where `use` is the replacement and
 * `token` is the class as written, minus only its variant prefixes.
 */
export function designSetViolations(chunk, { file = "" } = {}) {
  const normalised = file.replace(/\\/g, "/");
  const inStatusTag = normalised.endsWith(STATUS_TAG_FILE);
  // Leading slash on both sides, so a relative `src/redesign/x.tsx` matches
  // and a folder that merely ends in `src` (`mysrc/redesign/`) does not.
  const inRedesign = `/${normalised}`.includes(`/${REDESIGN_DIR}`);
  const found = [];

  for (const raw of chunk.split(/\s+/)) {
    if (!raw.trim()) continue;
    const { token, base } = bareClass(raw);
    if (!base.startsWith("text-")) continue;
    if (NON_STYLE_TEXT.has(base) || base.startsWith(SHADOW_PREFIX)) continue;

    if (inRedesign) {
      const violation = redesignViolation(base);
      if (violation) found.push({ ...violation, token });
      continue;
    }

    if (base in ROLE_CLASSES) continue;

    if (base in OFF_SET_SIZES) {
      found.push({
        rule: "size",
        token,
        use: suggestRole(OFF_SET_SIZES[base]),
      });
      continue;
    }

    const arbitrary = ARBITRARY.exec(base);
    if (arbitrary) {
      const { rule, use } = judgeArbitrary(arbitrary[1]);
      found.push({ rule, token, use });
      continue;
    }

    const color = base.slice("text-".length);
    if (!/^[a-z-]+(?:-\d+)?$/.test(color)) continue;
    if (SET_COLORS.has(color)) continue;
    if (inStatusTag && STATUS_TAG_COLORS.includes(color)) continue;

    found.push({ rule: "color", token, use: `text-${nearestColor(color)}` });
  }

  return found;
}

/*
 * How the gate reads a file. These lived as private copies in
 * check-design-set.mjs and in the token audit, kept equal by a text comparison
 * that did not pin how either used them. They live here once instead.
 */

const SUPPRESS_MARK = "design-ok:";
const SUPPRESS_LOOKBEHIND = 6; // the line itself plus five above

/**
 * Blanks out comment bodies while preserving every byte offset and newline, so
 * line numbers stay exact. Without this, a JSDoc block that documents class
 * strings in prose is reported as real code.
 */
function maskComments(text) {
  return text.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, (match) =>
    match.replace(/[^\n]/g, " "),
  );
}

/**
 * Candidate class chunks with their offsets. Quoted strings are taken whole;
 * template literals are split on `${...}` so an interpolation cannot glue two
 * unrelated class groups into one chunk.
 */
function extractChunks(text) {
  const chunks = [];
  const quoted = /(["'])((?:\\.|(?!\1)[^\\\n])*)\1/g;
  for (let m; (m = quoted.exec(text));) {
    chunks.push({ value: m[2], index: m.index });
  }
  const template = /`((?:\\.|[^`\\])*)`/g;
  for (let m; (m = template.exec(text));) {
    const body = m[1];
    const start = m.index + 1;
    let cursor = 0;
    for (const part of body.split(/\$\{[^}]*\}/g)) {
      const at = body.indexOf(part, cursor);
      const offset = at === -1 ? cursor : at;
      chunks.push({ value: part, index: start + offset });
      cursor = offset + part.length;
    }
  }
  return chunks;
}

function lineOf(text, index) {
  let line = 1;
  for (let i = 0; i < index; i += 1) if (text[i] === "\n") line += 1;
  return line;
}

/**
 * Whether a `design-ok:` comment sits on 1-based `lineNumber` or within the
 * five lines above it. `lines` is the file split on "\n".
 */
export function isSuppressed(lines, lineNumber) {
  const first = Math.max(0, lineNumber - SUPPRESS_LOOKBEHIND);
  for (let i = lineNumber - 1; i >= first; i -= 1) {
    if (lines[i]?.includes(SUPPRESS_MARK)) return true;
  }
  return false;
}

/**
 * Every class chunk in one file that breaks the set and carries no
 * `design-ok:` comment, as `{ index, line, value, violations }`. `index` is the
 * chunk's offset in `source`: the opening quote of a quoted chunk, the first
 * character of a template part. Comments are masked first, so a class after
 * `https://` on the same line is never seen.
 */
export function designSetChunks(source, { file = "" } = {}) {
  const text = maskComments(source);
  const lines = source.split("\n");
  const found = [];
  for (const chunk of extractChunks(text)) {
    const violations = designSetViolations(chunk.value, { file });
    if (violations.length === 0) continue;
    const line = lineOf(text, chunk.index);
    if (isSuppressed(lines, line)) continue;
    found.push({ index: chunk.index, line, value: chunk.value, violations });
  }
  return found;
}
