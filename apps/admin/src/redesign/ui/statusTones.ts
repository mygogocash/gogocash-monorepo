/**
 * Every pill in the guide's status language
 * (docs/design/admin-redesign/guide/status-language.md, Pages 1-6), mapped to
 * its token pair. A pill always says its state in words; the tone only
 * supports them. The Brands (Page 6) pills joined once that page was approved
 * (23 Oct 2026, #3513).
 *
 * Where two approved pages draw a pill differently, the guide lists an open
 * question in #3507; the pick for each is commented on its line.
 */

/** One token pair per tone: text colour on fill (plus a border for review). */
export const STATUS_TONE_CLASSES = {
  info: "bg-ggc-info-soft text-ggc-info",
  neutral: "bg-ggc-subtle text-ggc-ink-muted",
  positive: "bg-ggc-accent-soft text-ggc-accent-strong",
  warning: "bg-ggc-warning-soft text-ggc-warning",
  /**
   * Could not check: a state the page could not read. The warning pair, so it
   * is never mistaken for the green "all clear" (#5705, P1-2).
   */
  unknown: "bg-ggc-warning-soft text-ggc-warning",
  /** Needs review: the warning pair with a 1px `notice-line` border (Page 1). */
  review: "border border-ggc-notice-line bg-ggc-warning-soft text-ggc-warning",
  danger: "bg-ggc-danger-soft text-ggc-danger-strong",
  /** Returned: `ink` on `line` (Page 2). */
  returned: "bg-ggc-line text-ggc-ink",
  gold: "bg-ggc-gold-soft text-ggc-gold",
  violet: "bg-ggc-violet-soft text-ggc-violet",
  plus: "bg-ggc-plus-soft text-ggc-plus",
  /** Main link (Page 6): a dark tag, `ink` filled with white text. */
  dark: "bg-ggc-ink text-ggc-on-accent",
} as const;

export type StatusTone = keyof typeof STATUS_TONE_CLASSES;

export const STATUS_TONES = {
  // Missing conversions (Page 5, the reference).
  New: "info",
  Tracking: "neutral",
  Submitted: "neutral",
  Approved: "positive",
  Paid: "positive",
  // #3507 open question: Pages 2-3 draw Rejected in `danger` on an off-token
  // fill, Page 5 in `danger-strong` on `danger-soft`. Picked Page 5.
  Rejected: "danger",

  // Withdraw (Pages 1-2).
  // #3507 open question: Page 1 draws Pending white with a `line` border,
  // Page 2 in `warning` on `warning-soft`. Picked Page 2.
  Pending: "warning",
  "Needs review": "review",
  "Awaiting details": "info",
  // #3507 open question: Page 2 draws Expired on #EEF1EF, which is no token.
  // Picked `ink-muted` on `subtle`.
  Expired: "neutral",
  // #3507 open question: Page 2 draws Returned `ink` on `line`, Page 3's
  // withdrawal rows in `info`. Picked Page 2.
  Returned: "returned",
  Verified: "positive",
  // #3507 open question: Page 1 draws Unverified in `warning`, Page 3's
  // contact rows in `ink-muted` on `subtle`. Picked Page 1.
  Unverified: "warning",

  // Rewards and compensation (Page 4). Giveaway is the one reward type drawn
  // in a state colour; the board draws it that way, so builds keep it.
  Prize: "gold",
  Giveaway: "positive",
  Compensation: "violet",
  Scheduled: "info",
  Now: "neutral",
  Freeze: "danger",

  // Member profile (Page 3). Partner sources and "admin · role" pills are
  // free text: render them with `tone="neutral"`.
  "GoGoPass Plus": "plus",
  // Only the Gold tier is drawn; the other tiers are not on the boards yet.
  "Gold tier": "gold",
  // #3507 open question: Page 3 draws Frozen in `danger` on an off-token
  // fill, as Page 2 draws Rejected. Picked `danger-strong` on `danger-soft`,
  // the same as Freeze.
  Frozen: "danger",
  Unfrozen: "positive",

  // Conversion types and referrals (Page 3).
  Affiliate: "neutral",
  "Missing claim": "neutral",
  // #3507 open question: the board draws GoGoQuest in `info` (#2457C5 on
  // #EAF0FB), a state colour on a category. Kept `info` on `info-soft`.
  GoGoQuest: "info",
  // #3507 open question: Referral in `plus`, a membership colour. Kept it.
  Referral: "plus",
  Done: "positive",
  Default: "positive",
  Active: "positive",
  "Can withdraw": "positive",
  Monthly: "neutral",
  "From the last tap": "neutral",
  Undone: "neutral",

  // Brands (Page 6), approved 23 Oct 2026. Owner, 22 Oct: Paused replaces the
  // draft's Hidden by partner, and a programme that can't go live (cashback
  // not allowed, not approved by the partner, switched off) is Inactive with
  // the reason on the line under it.
  Live: "positive",
  Inactive: "neutral",
  "Waiting for review": "info",
  Paused: "warning",
  "Not chosen yet": "warning",
  "Main link": "dark",
  // A category tag on the brand's logo cell, never a state.
  "Top brand": "gold",

  // #4350 kit words (campaigns, inbox, banners, GoGoPass). Tones follow the
  // settled pairs above: info for waiting/scheduled, warning for needs-a-look,
  // danger for stop/fail, positive for live/done, neutral otherwise. Showing,
  // Not final, Payment failed and the two Waiting words follow the boards
  // instead (founder, 10 Nov 2026, #4350 option A).
  Showing: "positive",
  "Starts later": "info",
  Ended: "neutral",
  "Needs a picture": "warning",
  "Switched off": "neutral",
  Draft: "neutral",
  Archived: "neutral",
  Running: "positive",
  "Not final": "neutral",
  Incomplete: "warning",
  Locked: "danger",
  "Prizes sent": "positive",
  "Free trial": "info",
  "Payment failed": "warning",
  "Waiting for approval": "info",
  "Waiting for payment": "warning",
  Waiting: "info",
  Following: "info",
  Muted: "neutral",
  Blocked: "danger",
} as const satisfies Record<string, StatusTone>;

/** A pill the guide names. Free-text neutral pills take `tone` instead. */
export type StatusName = keyof typeof STATUS_TONES;

/**
 * Role words staff see on people pills (D4 / #4348). The API rank `approver`
 * becomes "Approver"; never leave the raw rank on screen.
 */
export const ADMIN_ROLE_WORDS = {
  superadmin: "Super Admin",
  admin: "Admin",
  approver: "Approver",
  support: "Support",
  viewer: "Viewer",
} as const;

export type AdminRoleKey = keyof typeof ADMIN_ROLE_WORDS;

/**
 * D4 people label: role word, middle dot, then the person's name
 * ("Admin · krit.s"). Free-text pills pass the result as `label` with
 * `tone="neutral"`.
 */
export function personRoleLabel(role: string, username: string): string {
  const word =
    ADMIN_ROLE_WORDS[role as AdminRoleKey] ?? (role.trim() ? role : "Admin");
  return `${word} · ${username}`;
}
