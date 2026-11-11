import type { AxeAllowEntry } from "./axe";

/**
 * Serious and critical WCAG 2.1 A/AA violations this sweep still allows
 * (#5708 S19). Each entry names the rule, a selector substring, why it is
 * still here, and the issue that owns the fix. A full run fails when an entry
 * matches nothing, so a fixed violation is deleted rather than left behind.
 *
 * Pages under `src/redesign/conversions`, `missing`, `held`, `referral-payouts`,
 * `stuck-links`, `invite-claims`, `rejection-notes`, `member`, `errors`, `ui`
 * and `frame` are edited by other agents. Findings there are listed here.
 *
 * Do not allow `button-name` on `#axe-planted-unnamed`. That node is planted
 * by the sweep itself to prove a nameless icon button fails.
 *
 * axe names one node by whichever class is unique on that page. The dark mock
 * banner is therefore four selectors, and `.right-0`, `.left-0` and
 * `.pointer-events-none` are broader than the banner.
 */
const FRAME_ACCOUNT =
  "Frame account control in redesign/frame/FrameProfileMenu.tsx: the accessible name does not contain the visible initials. That folder is locked for this slice.";

const FRAME_ACCOUNT_FALLBACK_URLS = [
  "/banner",
  "/banner/floating-widget",
  "/banner/modal-popups",
  "/banner/popup-history",
  "/brands/brand/665f0c0ffee00000000b1001/TH",
  "/brands/create-brand",
  "/brands?tab=top-brands",
  "/withdraw",
] as const;

export const AXE_ALLOWLIST: readonly AxeAllowEntry[] = [
  {
    rule: "label-content-name-mismatch",
    selectorIncludes: ".bg-ggc-ink",
    reason: FRAME_ACCOUNT,
    issue: 5708,
  },
  ...FRAME_ACCOUNT_FALLBACK_URLS.map((url): AxeAllowEntry => ({
    rule: "label-content-name-mismatch",
    url,
    selectorIncludes: ".text-ggc-surface",
    reason: `${FRAME_ACCOUNT} On this route .bg-ggc-ink is not unique, so axe names the same control .text-ggc-surface.`,
    issue: 5708,
  })),
  {
    rule: "label-content-name-mismatch",
    url: "/activity",
    selectorIncludes: 'button[aria-label="Open ',
    reason:
      "Activity rows name the event type while the visible sentence is different (platform-activity/PlatformActivityPage.tsx). The page tests pin the current name, so this is not a one-line fix.",
    issue: 5708,
  },
  {
    rule: "label-content-name-mismatch",
    url: "/withdraw",
    selectorIncludes: ".px-5.max-md\\:min-w-44.max-md\\:shrink-0",
    reason:
      "Withdraw method totals name the method while the visible lines are the title, share and amounts (withdraw/WithdrawTotals.tsx). The mismatch is structural.",
    issue: 5708,
  },
  {
    rule: "label-content-name-mismatch",
    url: "/withdraw",
    selectorIncludes: ".px-6.py-5.max-md\\:gap-1",
    reason:
      "Withdraw total cards name the method while the visible lines are the title and amounts (withdraw/WithdrawTotals.tsx). The mismatch is structural.",
    issue: 5708,
  },
  {
    rule: "label-content-name-mismatch",
    url: "/brands/create-brand",
    selectorIncludes: ".min-h-9",
    reason:
      "The countries control is named by aria-labelledby on a label outside the button, and the button shows the count and names (create-brand/CountriesField.tsx). Scoped to this route because min-h-9 is used elsewhere.",
    issue: 5708,
  },
];
