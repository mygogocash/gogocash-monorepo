/**
 * The admin design set: the only text sizes and text colours admin screens may use.
 *
 * Owner, 2026-09-06. The census found 15 text sizes written 23 different ways and
 * 142 text colours, with four separate names all meaning "something went wrong".
 * Every new screen had been inventing its own values. This file is the answer to
 * that: one place that names what exists, so a screen reaches for a role instead
 * of picking a number.
 *
 * Nothing is converted yet. Defining the set changes nothing on screen.
 */

export type AdminTextRole =
  | "hero"
  | "pageDescription"
  | "mainHeader"
  | "mainDescription"
  | "mediumHeader"
  | "mediumDescription"
  | "smallHeader"
  | "smallDescription";

export type AdminTextRoleToken = {
  /** What this role is for, in the owner's own words. */
  readonly purpose: string;
  readonly px: number;
  readonly lineHeight: number;
  /** The Tailwind class. Backed by a `--text-*` token in globals.css. */
  readonly className: string;
};

/**
 * Eight roles, three tiers. A header and its description come as a pair, so a
 * screen picks the tier once and both sizes follow.
 */
export const ADMIN_TEXT_ROLES: Record<AdminTextRole, AdminTextRoleToken> = {
  hero: {
    purpose: "The one big line at the top of a page",
    px: 36,
    lineHeight: 44,
    className: "text-hero",
  },
  pageDescription: {
    purpose: "The sentence under the hero",
    px: 16,
    lineHeight: 24,
    className: "text-page-desc",
  },
  mainHeader: {
    purpose: "Heading of a main section",
    px: 24,
    lineHeight: 32,
    className: "text-head-lg",
  },
  mainDescription: {
    purpose: "The sentence under a main section heading",
    px: 16,
    lineHeight: 24,
    className: "text-head-lg-desc",
  },
  mediumHeader: {
    purpose: "Heading of a block inside a section",
    px: 18,
    lineHeight: 26,
    className: "text-head-md",
  },
  mediumDescription: {
    purpose: "The sentence under a medium heading",
    px: 14,
    lineHeight: 20,
    className: "text-head-md-desc",
  },
  smallHeader: {
    purpose: "Field labels, table headers, the smallest headings",
    px: 14,
    lineHeight: 20,
    className: "text-head-sm",
  },
  smallDescription: {
    purpose: "Hints, captions, helper text",
    px: 11,
    lineHeight: 16,
    className: "text-head-sm-desc",
  },
} as const;

/**
 * Twenty-five text colours, grouped by what they mean rather than by hue.
 * The shades are exactly the ones the owner picked; where a meaning spans two
 * naming systems (amber and warning, success and green) that is deliberate and
 * reflects what the screens already use.
 */
export const ADMIN_TEXT_COLORS = {
  /** Ordinary words, lightest to darkest. */
  neutral: [
    "white",
    "gray-300",
    "gray-400",
    "gray-600",
    "gray-800",
    "gray-900",
  ],
  /** Something went wrong. */
  wrong: ["red-300", "red-500", "red-600", "red-700", "red-800"],
  /** Brand and links. */
  brand: ["brand-300", "brand-400", "brand-500", "brand-700", "brand-900"],
  /** Careful — a warning. */
  warning: ["amber-600", "amber-700", "warning-800", "amber-950", "orange-800"],
  /** That worked. */
  worked: ["success-600", "green-700", "green-800", "emerald-900"],
} as const satisfies Record<string, readonly string[]>;

/**
 * The status tag keeps its own palette. The owner asked for this exception:
 * a tag's colour is how an operator reads a row at a glance, and the tag needs
 * more separation between states than the five meanings above can give it.
 *
 * These are allowed inside the badge component only, not across admin.
 */
export const ADMIN_STATUS_TAG_COLORS = [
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
] as const;

/**
 * The October 2026 redesign keeps its own text tokens, and only inside its own
 * folder.
 *
 * The redesign has its own approved guide (pages 1-5, approved 14-15 Oct 2026;
 * docs/design/admin-redesign/canvas/project/ds/ggcadmin/tokens.json), with a
 * different type scale and a palette built for it. Mixing the two would give a
 * redesigned page two type scales and two greens. So the boundary runs both
 * ways: a page under `src/redesign/` may use only the guide's tokens, and the
 * set above (the eight roles, the twenty-five colours) stays out of it; outside
 * that folder the guide's tokens are as off-set as any other value.
 *
 * Every entry is backed by a `--text-ggc-*` or `--color-ggc-*` token in
 * globals.css: light in its `@theme` block, dark in its `.dark` block (D2,
 * #4348; #4358).
 */
export const ADMIN_REDESIGN_DIR = "src/redesign/";

/**
 * One size per guide type style. Weights are not sizes: `body-strong`, `label`
 * and `caption-strong` are `body` and `caption` with a `font-*` class.
 */
export const ADMIN_REDESIGN_TEXT_SIZES = [
  // Every group carries `design-ok:`: these strings are the guide's classes
  // being declared, and this file sits outside src/redesign/, where the gate
  // would otherwise read them as off-set. Groups follow tokens.json.
  // design-ok: Headings.
  "text-ggc-page-title",
  "text-ggc-section-title",
  "text-ggc-card-title",
  // design-ok: Text.
  "text-ggc-body",
  "text-ggc-caption",
  // design-ok: Numbers.
  "text-ggc-stat-large",
  "text-ggc-stat",
  // design-ok: Code.
  "text-ggc-id",
  "text-ggc-id-body",
  // design-ok: Controls, the 32px small button's text (guide, 24 Oct 2026).
  "text-ggc-control-sm",
] as const;

/** Every colour in the guide, by its exact name, as `text-<name>` takes it. */
export const ADMIN_REDESIGN_TEXT_COLORS = [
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
] as const;
