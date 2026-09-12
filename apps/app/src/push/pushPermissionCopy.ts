import {
  SYSTEM_CONSENT_PUSH_COPY,
  SYSTEM_CONSENT_SHARED_COPY,
} from "@mobile/consent/systemConsentCopy";

/**
 * Push OS-consent copy for Account Settings (#2650 / epic #2646).
 *
 * Reuses T7 (#2654 / #2656) `SYSTEM_CONSENT_*` strings so primer + denied
 * recovery stay one source of truth. English values are `tc()` lookup keys.
 */
export const pushPermissionCopy = {
  primerTitle: SYSTEM_CONSENT_PUSH_COPY.primerTitle,
  primerBody: SYSTEM_CONSENT_PUSH_COPY.primerBody,
  deniedTitle: SYSTEM_CONSENT_PUSH_COPY.deniedTitle,
  deniedBody: SYSTEM_CONSENT_PUSH_COPY.deniedBody,
  primerContinue: SYSTEM_CONSENT_SHARED_COPY.continue,
  primerNotNow: SYSTEM_CONSENT_SHARED_COPY.notNow,
  openSettings: SYSTEM_CONSENT_SHARED_COPY.openSettings,
} as const;
