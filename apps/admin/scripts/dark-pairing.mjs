/**
 * Classifier for light-mode Tailwind surfaces that ship without a `dark:` twin —
 * the defect that renders a white card on a dark page.
 *
 * Kept as a standalone module, and plain JS, so exactly one implementation backs
 * both consumers: the `check-dark-pairs` CLI gate (static, whole-tree) and
 * `DashboardAvailability.test.tsx` (runtime, catches class strings assembled from
 * variables that a static pass cannot see). Duplicating the rule in a TS copy for
 * the test would let the two drift, and a drifting gate stops finding things.
 *
 * Scope is RESTING state only. Tokens behind an interaction variant (`hover:`,
 * `focus:`, …) are skipped: the resting state carries the theme, so a light
 * `hover:bg-gray-50` over a correctly-dark base is a polish issue, not the
 * white-card bug. Including them produced 36 extra findings — mostly
 * theme-neutral brand focus rings — which buried the real signal.
 *
 * Matching is FAMILY-level (bg / text / border / divide) and variant-set-exact.
 * "Any dark: token in the string" would let `dark:text-white` excuse an unpaired
 * `bg-gray-50`, which is precisely the ExecutiveSummary bgIcon bug. Requiring the
 * same shade would be too strict, since dark twins legitimately change shade.
 */

import { REDESIGN_TEXT_SIZES } from "./design-set.mjs";

/** Colour families in use: the project `@theme` ramps plus the stock ones. */
const RAMP =
  "gray|brand|success|error|warning|blue-light|orange|theme-pink|theme-purple|" +
  "red|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|" +
  "fuchsia|pink|rose|slate|zinc|neutral|stone";

/** Trailing `/50`, `/[0.03]` opacity modifiers are tolerated, not required. */
const ALPHA = "(?:/(?:\\d{1,3}|\\[[^\\]]+\\]))?";

/**
 * A base utility counts as a light surface when it paints a light background,
 * dark ink, or a light hairline — the three things that read as "broken" on a
 * dark page.
 */
const LIGHT_SURFACE = [
  { family: "bg", re: new RegExp(`^bg-white${ALPHA}$`) },
  {
    family: "bg",
    re: new RegExp(`^bg-(?:${RAMP})-(?:25|50|100|200)${ALPHA}$`),
  },
  { family: "text", re: new RegExp(`^text-black${ALPHA}$`) },
  {
    family: "text",
    re: new RegExp(`^text-(?:${RAMP})-(?:700|800|900|950)${ALPHA}$`),
  },
  {
    // 300 is deliberately excluded: it is the standard input-border shade and
    // reads acceptably in both themes, whereas 50/100/200 are the hairline
    // shades that visibly bleed onto dark surfaces.
    family: "border",
    re: new RegExp(`^border-(?:${RAMP})-(?:50|100|200)${ALPHA}$`),
  },
  {
    family: "divide",
    re: new RegExp(`^divide-(?:${RAMP})-(?:25|50|100|200)${ALPHA}$`),
  },
];

/**
 * Any token that sets the same property, at any shade — the twin candidate.
 * `gray-dark` is the one named (non-numeric) surface token in the `@theme` block
 * (`--color-gray-dark`, globals.css), and it is what the dropdowns pair with.
 */
const NAMED = "white|black|transparent|current|gray-dark";
const FAMILY_ANY = {
  bg: new RegExp(`^bg-(?:${NAMED}|(?:${RAMP})-\\d{2,3})`),
  text: new RegExp(`^text-(?:${NAMED}|(?:${RAMP})-\\d{2,3})`),
  border: new RegExp(`^border-(?:${NAMED}|(?:${RAMP})-\\d{2,3})`),
  divide: new RegExp(`^divide-(?:${NAMED}|(?:${RAMP})-\\d{2,3})`),
};

/**
 * Variants that make a token conditional on interaction rather than resting
 * state. A light value behind one of these does not produce a white card.
 */
const INTERACTION_VARIANTS = [
  "hover",
  "focus",
  "focus-visible",
  "focus-within",
  "active",
  "visited",
  "target",
  "disabled",
  "checked",
  "indeterminate",
  "placeholder",
  "file",
  "selection",
  "first-line",
  "marker",
];

function isInteractionVariant(variant) {
  return (
    INTERACTION_VARIANTS.includes(variant) ||
    variant.startsWith("group-") ||
    variant.startsWith("peer-") ||
    variant.startsWith("aria-") ||
    variant.startsWith("data-")
  );
}

/**
 * `dark:sm:hover:!bg-gray-100` -> { variants: Set{dark,sm,hover}, base }.
 * Colons inside brackets or parentheses belong to an arbitrary variant or value
 * (`supports-[display:grid]:`, `bg-[color:#fff]`), not to the variant list.
 */
function parseToken(token) {
  const segments = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < token.length; i += 1) {
    const c = token[i];
    if (c === "[" || c === "(") depth += 1;
    else if (c === "]" || c === ")") depth -= 1;
    else if (c === ":" && depth === 0) {
      segments.push(token.slice(start, i));
      start = i + 1;
    }
  }
  const base = token.slice(start).replace(/^!/, "");
  return { variants: new Set(segments), base };
}

/**
 * Variant sets must match apart from `dark` itself, so `sm:bg-white` is not
 * considered paired by a bare `dark:bg-gray-900`. Compared as sets, because
 * `dark:sm:` and `sm:dark:` are both valid and both appear in the wild.
 */
function sameVariantsIgnoringDark(a, b) {
  const strip = (set) =>
    [...set]
      .filter((v) => v !== "dark")
      .sort()
      .join("|");
  return strip(a) === strip(b);
}

/**
 * RAW COLOURS (#5705). A Tailwind arbitrary colour, `bg-[#EAF0FB]` or
 * `bg-[rgb(234,240,251)]`, has no light and dark value: it paints the same in
 * both themes. The Member hub tiles shipped that way and read 1.7:1 in dark.
 *
 * The rule is stricter than the ramp rule above, on purpose. Every raw colour
 * needs a `dark:` twin, whatever its shade, because a mid-tone fill can still
 * be wrong on a dark ground and only a person can say it is not. Interaction
 * variants count too: a ramp's hover shade sits on a themed base, but
 * `placeholder:text-[#757575]` is the whole placeholder, and it read 3.85:1 on
 * the dark field. A correct exception carries a `dark-ok:` comment that names
 * the value (`check-dark-pairs.mjs` reads it through `rawColourValue`). The
 * design-token ratchet's `design-ok:` never counts here: the ratchet asks for
 * it on every new raw hex, so accepting it would excuse every one.
 */

/** Utilities whose arbitrary value is a colour, longest first. */
const RAW_FAMILIES = [
  "ring-offset",
  "decoration",
  "outline",
  "divide",
  "border-x",
  "border-y",
  "border-t",
  "border-r",
  "border-b",
  "border-l",
  "border-s",
  "border-e",
  "border",
  "accent",
  "shadow",
  "stroke",
  "caret",
  "ring",
  "fill",
  "text",
  "from",
  "via",
  "bg",
  "to",
];

/** `#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa`, or rgb()/hsl() with literal numbers. */
const RAW_VALUE =
  /^(?:#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})|(?:rgba?|hsla?)\(\s*-?[\d.]+[^)]*\))$/;

/** `bg-[#fff]/50` and `bg-[#fff]/[0.5]`: the modifier is not part of the value. */
const MODIFIER = /\/(?:\d{1,3}|\[[^\]]+\])$/;

/**
 * Splits a base utility into its family and value, `border-t-[#eee]` into
 * `border-t` and `[#eee]`, or null when no colour family starts it. The v4
 * important marker (`bg-[#fff]!`) and an opacity modifier are dropped.
 */
function familyAndValue(base) {
  const family = RAW_FAMILIES.find((f) => base.startsWith(`${f}-`));
  if (!family) return null;
  const value = base
    .slice(family.length + 1)
    .replace(/!$/, "")
    .replace(MODIFIER, "");
  return { family, value };
}

/**
 * The family and the colour of a raw colour utility, `bg` and `#EAF0FB` for
 * `bg-[color:#EAF0FB]`, or null when the base is not one.
 */
function rawColourParts(base) {
  const parts = familyAndValue(base);
  if (!parts || !parts.value.startsWith("[") || !parts.value.endsWith("]")) {
    return null;
  }
  const inner = parts.value.slice(1, -1).replace(/^color:/, "");
  return RAW_VALUE.test(inner) ? { family: parts.family, value: inner } : null;
}

/** The raw colour family of a base utility, or null when it is not one. */
function rawColourFamily(base) {
  return rawColourParts(base)?.family ?? null;
}

/**
 * The colour a raw colour token paints, as written: `#00AA80` for
 * `md:bg-[#00AA80]/50`, `rgb(234,240,251)` for `bg-[rgb(234,240,251)]`, or
 * null when the token is not a raw colour. A `dark-ok:` reason must name it.
 *
 * @param {string} token one class, variants included
 * @returns {string | null}
 */
export function rawColourValue(token) {
  return rawColourParts(parseToken(token).base)?.value ?? null;
}

/** A side border (`border-t`) is also painted by the whole `border`. */
function twinFamilies(family) {
  return family.startsWith("border-") ? [family, "border"] : [family];
}

/**
 * Values that set a width, a side, a style, a size, an alignment or an offset,
 * never a colour: `border-2`, `border-x`, `border-dashed`, `ring-[3px]`,
 * `outline-offset-2`, `text-sm`, `text-center`, `shadow-lg`.
 */
const NOT_A_COLOUR = new RegExp(
  `^(?:${[
    "\\d+(?:\\.\\d+)?",
    "[xytrblse]",
    "px|solid|dashed|dotted|double|hidden|none|inset|reverse|auto",
    "offset-.+",
    "xs|sm|md|base|lg|\\d?xl|inner",
    "left|center|right|justify|start|end|wrap|nowrap|balance|pretty|clip|ellipsis",
    "\\[(?:length:|number:)?-?[\\d.]+[a-z%]*\\]",
  ].join("|")})$`,
);

/** `text-ggc-body` is a size and `shadow-ggc-panel` a shadow, not colours. */
const GGC_TEXT_SIZES = new Set(REDESIGN_TEXT_SIZES);

/**
 * Whether a `dark:` utility sets a colour for one of these families: a token
 * (`bg-ggc-info-soft`), a ramp or named colour, or an arbitrary colour
 * (`border-[color-mix(…)]`). Widths, styles and sizes are not twins.
 */
function setsColour(base, families) {
  const parts = familyAndValue(base);
  if (!parts || !families.includes(parts.family)) return false;
  const { family, value } = parts;
  if (value === "" || NOT_A_COLOUR.test(value)) return false;
  if (value.startsWith("ggc-")) {
    if (family === "shadow") return false;
    if (family === "text") return !GGC_TEXT_SIZES.has(`text-${value}`);
  }
  return true;
}

/**
 * Raw colour tokens in `classString` with no `dark:` twin for the same family
 * and the same variants. Empty array means correctly paired.
 *
 * @param {string} classString one `className` value / one static template chunk
 * @returns {string[]} the offending tokens, verbatim
 */
export function unpairedRawColourTokens(classString) {
  const tokens = String(classString ?? "")
    .split(/\s+/)
    .filter(Boolean);
  const parsed = tokens.map(parseToken);

  const missing = [];
  parsed.forEach((token, i) => {
    if (token.variants.has("dark")) return;
    const family = rawColourFamily(token.base);
    if (!family) return;
    const families = twinFamilies(family);
    const paired = parsed.some(
      (other) =>
        other.variants.has("dark") &&
        setsColour(other.base, families) &&
        sameVariantsIgnoringDark(token.variants, other.variants),
    );
    if (!paired) missing.push(tokens[i]);
  });
  return missing;
}

/**
 * Whether a `/` after `before` (the code so far) opens a regex literal rather
 * than dividing: it follows an operator, an opening bracket, a comma or a
 * keyword such as `return`. Not after `}`, `)` or `<`, so a JSX `/>` or
 * `</div>` is never read as one.
 */
function regexCanStart(before) {
  let k = before.length - 1;
  while (k >= 0 && /\s/.test(before[k])) k -= 1;
  if (k < 0 || "(,=:[!&|?{;+-*%>~^".includes(before[k])) return true;
  return /\b(?:return|typeof|case|in|of|void|yield|await|else|do)$/.test(
    before.slice(Math.max(0, k - 9), k + 1),
  );
}

/**
 * Blanks out comment bodies while keeping every byte offset and newline, so
 * line numbers stay exact and a JSDoc that quotes class strings in prose
 * (e.g. `ui/StatusTag.tsx`) is never read as code.
 *
 * Strings are stepped over, so `accept="image/*"` or `"https://…"` never opens
 * a comment. The regex this replaced did, and hid everything from an upload
 * box's `image/*` to the next `*\/`: lines 200 to 240 of
 * `WithdrawPanelParts.tsx` were invisible to the gate (#5705, review round 1).
 * A `'` or `"` string ends at its match or at the line's end, so an apostrophe
 * in JSX text (`member's`) can only keep a comment on its own line, never hide
 * the lines after it. A template literal's `${…}` holes are code again, so a
 * comment inside one (a prettier-wrapped ternary) is still masked. A regex
 * literal (`/"/g`) is stepped over too, to the end of its line at most, so its
 * quote opens no string.
 *
 * @param {string} text a whole source file
 * @returns {string} the same text, comments replaced by spaces
 */
export function maskComments(text) {
  const blank = (s) => s.replace(/[^\n]/g, " ");
  // The brace depth at which each open `${` hole began, innermost last.
  const holes = [];
  let depth = 0;
  let out = "";
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    const next = text[i + 1];
    if (c === "/" && (next === "/" || next === "*")) {
      const close = next === "/" ? "\n" : "*/";
      const at = text.indexOf(close, i + 2);
      const stop =
        at === -1 ? text.length : next === "/" ? at : at + close.length;
      out += blank(text.slice(i, stop));
      i = stop;
    } else if (c === "/" && regexCanStart(out)) {
      let j = i + 1;
      let inClass = false;
      while (j < text.length && text[j] !== "\n") {
        const ch = text[j];
        if (ch === "\\") j += 1;
        else if (ch === "[") inClass = true;
        else if (ch === "]") inClass = false;
        else if (ch === "/" && !inClass) break;
        j += 1;
      }
      out += text.slice(i, j + 1);
      i = j + 1;
    } else if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < text.length && text[j] !== c && text[j] !== "\n") {
        j += text[j] === "\\" ? 2 : 1;
      }
      out += text.slice(i, j + 1);
      i = j + 1;
    } else if (c === "`" || (c === "}" && holes.at(-1) === depth)) {
      // Template text, from a backtick or the end of a hole, up to the next
      // backtick (the literal ends) or `${` (a hole opens).
      if (c === "}") holes.pop();
      let j = i + 1;
      while (
        j < text.length &&
        text[j] !== "`" &&
        !(text[j] === "$" && text[j + 1] === "{")
      ) {
        j += text[j] === "\\" ? 2 : 1;
      }
      if (text[j] === "$") {
        holes.push(depth);
        out += text.slice(i, j + 2);
        i = j + 2;
      } else {
        out += text.slice(i, j + 1);
        i = j + 1;
      }
    } else {
      if (c === "{") depth += 1;
      else if (c === "}") depth -= 1;
      out += c;
      i += 1;
    }
  }
  return out;
}

/**
 * Light-surface tokens in `classString` that have no dark twin in the same
 * string. Empty array means correctly paired.
 *
 * @param {string} classString one `className` value / one static template chunk
 * @returns {string[]} the offending tokens, verbatim
 */
export function unpairedLightTokens(classString) {
  const tokens = String(classString ?? "")
    .split(/\s+/)
    .filter(Boolean);
  if (tokens.length === 0) return [];
  const parsed = tokens.map(parseToken);

  const missing = [];
  parsed.forEach((token, i) => {
    if (token.variants.has("dark")) return;
    if ([...token.variants].some(isInteractionVariant)) return;
    const hit = LIGHT_SURFACE.find((rule) => rule.re.test(token.base));
    if (!hit) return;
    const paired = parsed.some(
      (other) =>
        other.variants.has("dark") &&
        FAMILY_ANY[hit.family].test(other.base) &&
        sameVariantsIgnoringDark(token.variants, other.variants),
    );
    if (!paired) missing.push(tokens[i]);
  });
  return missing;
}
