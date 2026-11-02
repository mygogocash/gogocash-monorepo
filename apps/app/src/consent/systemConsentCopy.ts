/**
 * OS permission primer + denied-recovery copy for mobile system consent
 * (epic #2646 / T7 #2654).
 *
 * English values are the `tc()` reverse-lookup keys. Overlay TH/VI must land
 * in the same edit (`mobile-overlay.{en,th,vi}.json`).
 *
 * Scope rules:
 * - Short “why” before costly OS dialogs (push, camera/photos).
 * - Denied recovery points at device Settings (T2 `openAppSettings`).
 * - Never cookie language (App Review 5.1.2(i)).
 * - ATT one-liner is Watch/AdMob-only, not PDPA. The ATT prompt itself is asked
 *   once on first launch (#5116); see src/ads/trackingPromptOnLaunch.ts.
 * - PDPA banner strings live in `src/pdpa/consentBannerCopy.ts` and are
 *   orthogonal — do not rewrite them here.
 *
 * Phase 0 Q5 is still open on #2647; shared chrome strings below work for a
 * shared PermissionPrimer sheet or per-feature sheets.
 */

export const SYSTEM_CONSENT_SHARED_COPY = {
  openSettings: "Open settings",
  notNow: "Not now",
  continue: "Continue",
} as const;

export const SYSTEM_CONSENT_PUSH_COPY = {
  primerTitle: "Turn on notifications?",
  primerBody:
    "GoGoCash uses notifications to tell you when cashback and rewards update. You can change this anytime.",
  deniedTitle: "Notifications are blocked",
  deniedBody:
    "Turn on notifications for GoGoCash in your device settings to get cashback and reward updates.",
} as const;

export const SYSTEM_CONSENT_MEDIA_COPY = {
  primerTitle: "Allow camera or photos?",
  primerBody:
    "GoGoSpend needs camera or photo access only to read a payment slip amount.",
  deniedTitle: "Camera or photo access is off",
  deniedBody:
    "Allow camera or photos for GoGoCash in your device settings to photograph or pick a payment slip.",
} as const;

/**
 * Optional one-liner shown on the rewarded-ad Watch path (iOS ATT), never on
 * cold start. Keep AdMob/measurement framing — not analytics cookies / PDPA.
 */
export const SYSTEM_CONSENT_ATT_COPY = {
  watchOneLiner:
    "You may see a tracking prompt so this rewarded ad can measure results. Decline anytime — ads still play.",
} as const;

/**
 * GoGoTrack Android Usage Access primer — one 3-step checklist shared by the
 * hub banner and `/gototrack/permissions` so the two surfaces cannot drift.
 * Step 1 names the exact button label ("Open Usage Access settings") rendered
 * on both surfaces. OS-permission copy only — never PDPA/cookie framing.
 */
export const SYSTEM_CONSENT_GOTOTRACK_COPY = {
  primerTitle: "Turn on Usage Access",
  primerBody:
    "GoGoTrack spots when you open a supported shop so cashback can follow your order. It only sees which shop app opened — never messages, passwords, or what you tap inside the shop.",
  step1: "Tap Open Usage Access settings below",
  step2: "Find GoGoCash in the list and choose it",
  step3:
    "Turn on Allow usage access, then come back here — we check automatically",
  deniedTitle: "Usage Access is still off",
  deniedBody:
    "Cashback detection stays off until Usage Access is on. Check the three steps above — the switch is inside GoGoCash's row in the Android list.",
} as const;

export const SYSTEM_CONSENT_COPY = {
  shared: SYSTEM_CONSENT_SHARED_COPY,
  push: SYSTEM_CONSENT_PUSH_COPY,
  media: SYSTEM_CONSENT_MEDIA_COPY,
  att: SYSTEM_CONSENT_ATT_COPY,
  gototrack: SYSTEM_CONSENT_GOTOTRACK_COPY,
} as const;

/** Flat list of every customer-facing English string owned by this module. */
export function listSystemConsentCustomerStrings(): readonly string[] {
  return [
    ...Object.values(SYSTEM_CONSENT_SHARED_COPY),
    ...Object.values(SYSTEM_CONSENT_PUSH_COPY),
    ...Object.values(SYSTEM_CONSENT_MEDIA_COPY),
    ...Object.values(SYSTEM_CONSENT_ATT_COPY),
    ...Object.values(SYSTEM_CONSENT_GOTOTRACK_COPY),
  ];
}
