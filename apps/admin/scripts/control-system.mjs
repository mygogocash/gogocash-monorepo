/**
 * The admin control system: two control sizes, four colour roles, three
 * surfaces — and the rule that detects departures from them.
 *
 * Shared, like `dark-pairing.mjs`, between the static gate
 * (`check-control-system.mjs`) and the TypeScript components that render these
 * classes, so the rule and the thing it polices cannot drift apart. A `.mjs`
 * module rather than `.ts` because the gate runs under bare node.
 *
 * WHY THIS EXISTS. Measured across `src` on 2026-08-25: seven different ways to
 * build a button, six explicit control heights, four fills serving the single
 * "primary action" job (`brand-500` x112, `brand-600` x51, `blue-600` x19,
 * `blue-700` x16 — and `brand-500` is #465fff, so `blue-600` reads as the same
 * button in a slightly different colour), and twelve distinct dark surfaces.
 * `docs/DESIGN_SYSTEM.md` already prescribed most of the target; it simply was
 * not enforced, so `bg-gray-800` outnumbers the documented card surface 247
 * to 113. See `docs/CONTROL_SYSTEM_CLEANUP_PLAN.md`.
 */

/**
 * Sizes. Two, expressed mobile-first with heights the tree already uses.
 *
 * The small size is 28px, which is below a comfortable tap target, so both
 * sizes step one rung up below the desktop breakpoint. That breakpoint is `lg`
 * on purpose: `ADMIN_DESKTOP_NAV_MIN_PX` in `src/context/SidebarContext.tsx`
 * is 1024, which is exactly Tailwind's `lg`, and DESIGN_SYSTEM.md requires JS
 * and CSS to share that cutoff. Expressing the bump as a CSS breakpoint rather
 * than reading a hook also keeps these components renderable on the server
 * with no hydration mismatch.
 *
 * There is no pointer-based variant because this codebase has no pointer
 * detection anywhere — no `pointer: coarse`, no `hover: none`. "Touch" here has
 * always meant "narrower than the nav cutoff", and inventing a second
 * definition of touch would put two disagreeing answers in one codebase.
 */
export const CONTROL_HEIGHT = {
  L: "h-11 lg:h-9",
  S: "h-9 lg:h-7",
};

/** Square counterpart for icon-only controls, which have no text to pad. */
export const CONTROL_ICON_SIZE = {
  L: "h-11 w-11 lg:h-9 lg:w-9",
  S: "h-9 w-9 lg:h-7 lg:w-7",
};

/** Horizontal padding pairs with the height so a control row lines up. */
export const CONTROL_PADDING = {
  L: "px-4",
  S: "px-3",
};

export const CONTROL_TEXT = {
  L: "text-sm",
  S: "text-xs",
};

/**
 * Colour roles. Four, because everything else in the tree was one of these
 * four jobs wearing a different colour.
 *
 * Secondary keeps `border-gray-300` / `dark:border-gray-600`, which is what
 * PrimaryButton, SecondaryButton, SupportButton, SearchBar and SortByDropdown
 * already pair today. That is deliberately NOT the card border
 * (`gray-200` / `dark:gray-800`): controls and surfaces have always used
 * different border weights here, and collapsing them would flatten a real
 * distinction rather than tidy a mess.
 */
export const CONTROL_ROLE = {
  primary:
    "bg-brand-500 text-white hover:bg-brand-600 disabled:bg-brand-300 dark:disabled:bg-brand-800",
  secondary:
    "border border-gray-300 bg-white text-gray-800 hover:bg-gray-50 dark:border-gray-600 dark:bg-gray-900 dark:text-gray-200 dark:hover:bg-white/[0.06]",
  danger:
    "bg-error-500 text-white hover:bg-error-600 disabled:bg-error-300 dark:disabled:bg-error-800",
  ghost:
    "text-brand-600 hover:bg-brand-50 dark:text-brand-400 dark:hover:bg-brand-500/10",
};

/**
 * Surfaces. Three, exactly as DESIGN_SYSTEM.md already prescribes.
 *
 * `dark:bg-gray-900` is legal and absent from the banned list below because it
 * is both the page background and the fill of every text input; it is not
 * drift.
 */
export const SURFACE = {
  page: "bg-gray-50 dark:bg-gray-900",
  card: "rounded-2xl border border-gray-200 bg-white dark:border-gray-800 dark:bg-white/[0.03]",
  inset:
    "rounded-xl border border-gray-200 bg-gray-50 dark:border-gray-800 dark:bg-white/[0.02]",
};

/**
 * Heights that are neither rung of the ladder nor its touch step-up.
 *
 * `min-h-` and `max-h-` are matched and reported WHOLE. A bare `\b` before
 * `h-` matches inside `min-h-10`, which would report the token as `h-10` — a
 * string that does not appear in the file, sending whoever fixes it hunting,
 * and putting a fingerprint in the baseline that no longer matches once the
 * real class is edited. A tab pinned to `min-h-10` is still a control off the
 * ladder, so it is reported; it is just reported by its real name.
 */
const OFF_LADDER_HEIGHT = /(?<![\w-])(?:min-|max-)?h-(?:8|10|12)\b/g;

/**
 * A height alone proves nothing — `h-8 w-8 animate-spin` is a spinner and
 * `h-10 w-10 object-cover` is an avatar, and neither is a control. Horizontal
 * padding is what separates them: every real control in this tree pads its
 * text, and no spinner, skeleton or image does. Sampled against all 41 files
 * holding an off-ladder height and the split was clean.
 */
const CONTROL_SIGNAL = /\bpx-\d/;
const NOT_A_CONTROL = /\b(?:object-(?:cover|contain)|animate-spin|sr-only)\b/;

/**
 * Fills are judged only on chunks that react to a pointer.
 *
 * The complaint this gate answers is about ACTIONS wearing four different
 * colours, not about status pills. A badge and a button can carry the same
 * `bg-blue-100`, and a chunk scanner cannot tell them apart by shape — but it
 * can tell them apart by behaviour: essentially every button in this tree
 * declares a hover, focus or disabled state, and no badge does. Requiring one
 * of those keeps the rule pointed at the founder's actual complaint instead of
 * repainting every status pill in the admin.
 *
 * Accepted false negative: a button with no interaction state at all. Rare, and
 * a button that does not respond to hover has a worse problem than its colour.
 */
const INTERACTIVE_SIGNAL = /\b(?:hover|focus|focus-visible|active|disabled):/;

/**
 * Fills that duplicate a role which already has a colour.
 *
 * `blue`, `red` and `green` are raw Tailwind palettes still reachable because
 * globals.css never declares `--color-*: initial`; they shadow `brand`, `error`
 * and `success`. `brand-700`+ is past the hover step. Bare `bg-brand-600` is
 * the hover state used as a resting fill, so it is matched only without a
 * variant prefix — `hover:bg-brand-600` is correct and must not be flagged.
 *
 * `bg-success-500` / `bg-warning-500` are matched only without a trailing
 * opacity, because `dark:bg-success-500/15` is the documented badge treatment.
 */
const BANNED_FILL = [
  { pattern: /(?<![\w:-])bg-blue-\d{2,3}\b/g, use: "bg-brand-500" },
  { pattern: /(?<![\w:-])bg-red-\d{2,3}\b/g, use: "the bg-error-* ramp" },
  { pattern: /(?<![\w:-])bg-green-\d{2,3}\b/g, use: "the bg-success-* ramp" },
  {
    pattern: /(?<![\w:-])bg-brand-(?:700|800|900|950)\b/g,
    use: "bg-brand-500",
  },
  {
    pattern: /(?<![\w:-])bg-brand-600\b/g,
    use: "bg-brand-500 (brand-600 is the hover step, not a resting fill)",
  },
  {
    pattern: /(?<![\w:-])bg-(?:success|warning)-500\b(?!\/)/g,
    use: "a -50/-100 badge background, per DESIGN_SYSTEM.md",
  },
];

/**
 * Dark surfaces outside the three-surface set. Partial-opacity greys are the
 * long tail — `/30`, `/40`, `/50`, `/60` — which read as five nearly identical
 * cards stacked on one page.
 */
const BANNED_SURFACE = [
  {
    pattern: /\bdark:bg-gray-(?:700|800|950)\b(?!\/)/g,
    use: "dark:bg-white/[0.03] for a card, dark:bg-white/[0.02] for an inset panel",
  },
  {
    pattern: /\bdark:bg-gray-\d{2,3}\/\d{1,3}\b/g,
    use: "dark:bg-white/[0.03] or dark:bg-white/[0.02]",
  },
  {
    pattern: /\bdark:border-gray-700\b/g,
    use: "dark:border-gray-800 on a card, dark:border-gray-600 on a control",
  },
];

/**
 * Departures from the control system in one class string.
 *
 * Mirrors `unpairedLightTokens`: pure, chunk-scoped, and returns the offending
 * tokens so the gate can print them. Chunk-scoped means the same false
 * negatives that file accepts are accepted here too — class names assembled
 * from variables, and arbitrary values.
 *
 * @param {string} classString one string literal, or one static segment of a
 *   template literal
 * @returns {Array<{token: string, rule: string, use: string}>}
 */
export function controlSystemViolations(classString) {
  const found = [];

  const isControl =
    CONTROL_SIGNAL.test(classString) && !NOT_A_CONTROL.test(classString);

  if (isControl) {
    for (const token of classString.match(OFF_LADDER_HEIGHT) ?? []) {
      found.push({
        token,
        rule: "off-ladder-height",
        use: "CONTROL_HEIGHT.L (h-11 lg:h-9) or CONTROL_HEIGHT.S (h-9 lg:h-7)",
      });
    }
  }

  if (INTERACTIVE_SIGNAL.test(classString)) {
    for (const { pattern, use } of BANNED_FILL) {
      for (const token of classString.match(pattern) ?? []) {
        found.push({ token, rule: "off-role-fill", use });
      }
    }
  }

  for (const { pattern, use } of BANNED_SURFACE) {
    for (const token of classString.match(pattern) ?? []) {
      found.push({ token, rule: "off-system-surface", use });
    }
  }

  return found;
}
