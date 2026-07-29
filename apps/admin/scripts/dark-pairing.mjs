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

/** `dark:sm:hover:!bg-gray-100` -> { variants: Set{dark,sm,hover}, base } */
function parseToken(token) {
  const segments = token.split(":");
  const base = segments.pop().replace(/^!/, "");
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
