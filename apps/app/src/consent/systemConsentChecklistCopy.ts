import { SYSTEM_CONSENT_SHARED_COPY } from "@mobile/consent/systemConsentCopy";

/**
 * Read-only OS grant checklist copy for Privacy / Account Settings
 * (#2652 / epic #2646 T5).
 *
 * English values are `tc()` reverse-lookup keys. Overlay TH/VI must land in
 * the same edit (`mobile-overlay.{en,th,vi}.json`).
 *
 * Keep PDPA Consent Preferences copy out of this module — OS grants are a
 * separate layer (plan Phase 3). Shared "Open settings" CTA reuses T7 chrome
 * so GoGoTrack notification recovery and push denied recovery stay aligned.
 */
export const SYSTEM_CONSENT_CHECKLIST_COPY = {
  sectionTitle: "Device permissions",
  sectionHint:
    "These are system permissions on this device. GoGoCash does not ask again from this list — open settings to change a grant.",
  notificationsLabel: "Notifications",
  mediaLabel: "Camera & photos",
  usageAccessLabel: "Usage access",
  trackingLabel: "App tracking",
  statusGranted: "Allowed",
  statusDenied: "Turned off",
  statusUndetermined: "Not asked yet",
  statusUnavailable: "Not available here",
  statusSupportedBuilds:
    "Available on supported builds — this Play build uses GoGoLink instead.",
  trackingHint:
    "Only used for rewarded ads measurement on Watch. Not required for cashback.",
  openSettings: SYSTEM_CONSENT_SHARED_COPY.openSettings,
} as const;

export function listSystemConsentChecklistCustomerStrings(): readonly string[] {
  return Object.values(SYSTEM_CONSENT_CHECKLIST_COPY);
}
