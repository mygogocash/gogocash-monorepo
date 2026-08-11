/**
 * Admin colour palette — day and night.
 *
 * THIS IS THE ONLY FILE ALLOWED TO HOLD A COLOUR LITERAL (with `elevation.ts`).
 * `src/__tests__/theme-contract.test.ts` fails the build on a hex or rgb() value
 * anywhere else under `src/` or `app/`.
 *
 * Two sources, deliberately mixed:
 *
 *  - The ACCENT is the real GoGoCash brand mint, imported from
 *    `@gogocash/brand-shell` and never re-typed here, so admin and the customer
 *    app cannot drift. (The design brief called `#10B981` "GoGoCash Neon
 *    Emerald"; the brand primary is `#00CC99`.)
 *  - The NEUTRALS are an ops-tuned slate set, local to admin. The customer app's
 *    green-tinted neutrals are built for a consumer surface; a dense data table
 *    wants a cooler, flatter ground.
 *
 * WHERE MINT MAY AND MAY NOT GO (every ratio below is asserted in the gate test):
 *
 *   #00CC99 on #F8FAFC is 1.99:1 — it FAILS as day-mode text.
 *   So in DAY, mint is a FILL AND BORDER COLOUR ONLY. Mint-role *text* uses
 *   `accentText` (#007D5E, 5.13:1). White on mint is 2.08:1 and is also banned —
 *   mint fills carry ink labels (8.58:1).
 *   In NIGHT, #00CC99 on #111827 is 8.53:1 and is fine as text.
 *
 *   Amber #F59E0B on white is 2.15:1 — also banned as day text; day uses
 *   `warningText` (#92400E, 7.09:1). #D97706 is legal for icons, borders and bar
 *   fills, and for numerals at large-text sizes only.
 */

import { brandColors } from "@gogocash/brand-shell";

import type { ResolvedTheme } from "./resolveTheme";

export type AdminColors = {
  readonly isDark: boolean;

  // ── surfaces ──────────────────────────────────────────────────────────────
  // Night gets a 3-step ladder because it carries elevation instead of shadow
  // (see elevation.ts). Day is flat: the shadow does that work there.
  readonly canvas: string;
  readonly card: string;
  readonly cardRaised: string;
  readonly cardFloating: string;
  /** Interactive control surface — inputs, selects. */
  readonly field: string;
  /** Recessed neutral fill nested inside a card. */
  readonly fieldMuted: string;

  // ── lines ─────────────────────────────────────────────────────────────────
  readonly divider: string;
  readonly border: string;
  readonly borderStrong: string;
  /**
   * Boundary of a control whose border is its only identification.
   * WCAG 1.4.11 needs 3:1 here, which a slate-200 hairline (1.23:1) fails.
   * Heavier than it looks like it should be; that is the honest cost, and it is
   * confined to things you type into.
   */
  readonly controlBorder: string;
  /** `borderTopColor` rim — this IS night-mode elevation. RN has no inset shadow. */
  readonly rimHighlight: string;

  // ── text ──────────────────────────────────────────────────────────────────
  readonly ink: string;
  readonly inkMuted: string;
  readonly inkSubtle: string;
  readonly placeholder: string;
  /** Glyphs that merely duplicate an adjacent text label. Never text. */
  readonly iconDecorative: string;

  // ── accent ────────────────────────────────────────────────────────────────
  /** Fills and marks. NOT text in day mode. */
  readonly accent: string;
  readonly accentPressed: string;
  /** Small mint-role text. */
  readonly accentText: string;
  /** Mint text sitting on a mint tint. */
  readonly accentTextStrong: string;
  readonly accentFill: string;
  /** Label colour on `accentFill`. */
  readonly onAccent: string;
  readonly accentSoft: string;
  /** 10% mint wash for a high-priority widget. Never used without its border. */
  readonly accentContainer: string;
  readonly accentContainerBorder: string;

  // ── status ────────────────────────────────────────────────────────────────
  readonly warning: string;
  readonly warningText: string;
  readonly warningSoft: string;
  readonly warningBorder: string;
  readonly danger: string;
  readonly dangerText: string;
  readonly dangerSoft: string;
  readonly dangerBorder: string;
  readonly onDanger: string;
  readonly link: string;

  // ── focus + charts ────────────────────────────────────────────────────────
  readonly focusRing: string;
  readonly chartTrack: string;
  readonly chartSeries: readonly string[];
};

export const dayColors: AdminColors = {
  isDark: false,

  canvas: "#F8FAFC",
  card: "#FFFFFF",
  cardRaised: "#FFFFFF",
  cardFloating: "#FFFFFF",
  field: "#FFFFFF",
  fieldMuted: "#F1F5F9",

  divider: "#E2E8F0",
  border: "#E2E8F0",
  borderStrong: "#CBD5E1",
  controlBorder: "#64748B",
  rimHighlight: "transparent",

  ink: "#0F172A",
  inkMuted: "#475569",
  inkSubtle: "#64748B",
  placeholder: "#64748B",
  iconDecorative: "#94A3B8",

  accent: brandColors.primary, // #00CC99 — fills and marks only in day
  accentPressed: brandColors.primaryDark, // #00AA80
  accentText: brandColors.accentSoft, // #007D5E
  accentTextStrong: brandColors.accent, // #005D46
  accentFill: brandColors.primary,
  onAccent: "#0F172A", // ink on mint = 8.58:1; white on mint = 2.08:1
  accentSoft: brandColors.primarySoft, // #D8F8EF
  accentContainer: "rgba(0, 204, 153, 0.10)",
  accentContainerBorder: "rgba(0, 204, 153, 0.28)",

  warning: "#D97706",
  warningText: "#92400E",
  warningSoft: brandColors.warningSoft, // #FFF7E6
  warningBorder: "#FDE68A",
  danger: "#DC2626",
  dangerText: "#B91C1C",
  dangerSoft: "rgba(220, 38, 38, 0.08)",
  dangerBorder: "#FECACA",
  onDanger: "#FFFFFF",
  link: brandColors.link, // #0064D6

  focusRing: brandColors.accentSoft, // mint itself is 1.99:1 here — fails 1.4.11
  chartTrack: "#F1F5F9",
  chartSeries: ["#007D5E", "#3B82F6", "#B45309", "#7C3AED", "#475569"],
};

export const nightColors: AdminColors = {
  isDark: true,

  canvas: "#090D16",
  card: "#111827",
  cardRaised: "#172033",
  cardFloating: "#1E2536",
  field: "#0D1420",
  fieldMuted: "#0B111C",

  divider: "#1F2937",
  border: "#1F2937",
  borderStrong: "#2E3A4E",
  controlBorder: "#6B7280",
  rimHighlight: "rgba(255, 255, 255, 0.08)",

  ink: "#F9FAFB",
  inkMuted: "#9CA3AF",
  // Same as inkMuted on purpose: #6B7280 is 3.67:1 on the card and fails AA
  // body text, so night has two text ramps, not three.
  inkSubtle: "#9CA3AF",
  placeholder: "#8B93A1",
  iconDecorative: "#6B7280",

  accent: brandColors.primary,
  accentPressed: brandColors.dark.primaryDark, // #33D9AD
  accentText: brandColors.primary, // 8.53:1 on card — fine as text here
  accentTextStrong: brandColors.primary,
  accentFill: brandColors.primary,
  onAccent: "#0F172A",
  accentSoft: "rgba(0, 204, 153, 0.16)",
  accentContainer: "rgba(0, 204, 153, 0.10)",
  accentContainerBorder: "rgba(0, 204, 153, 0.35)",

  warning: "#F59E0B",
  warningText: "#F59E0B",
  warningSoft: "rgba(245, 158, 11, 0.16)",
  warningBorder: "rgba(245, 158, 11, 0.35)",
  danger: "#EF4444",
  // #EF4444 on the danger tint is 4.03:1 and fails; the lighter red passes.
  dangerText: "#FCA5A5",
  dangerSoft: "rgba(239, 68, 68, 0.16)",
  dangerBorder: "rgba(239, 68, 68, 0.35)",
  onDanger: "#0F172A",
  link: brandColors.dark.link, // #5B9BFF

  focusRing: brandColors.primary,
  chartTrack: "#1F2937",
  chartSeries: ["#00CC99", "#60A5FA", "#F59E0B", "#A78BFA", "#9CA3AF"],
};

export function getColorsForTheme(resolved: ResolvedTheme): AdminColors {
  return resolved === "dark" ? nightColors : dayColors;
}

/**
 * Pick a day- or night-mode value inside a `createXStyles(theme)` factory.
 *
 * Prefer a named token. Use this only for a one-off that genuinely has no token,
 * and add the token instead if it appears twice.
 */
export function pickThemed<T>(colors: AdminColors, light: T, dark: T): T {
  return colors.isDark ? dark : light;
}
