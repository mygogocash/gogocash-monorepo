// First-run PDPA consent decisions: record the audit row, then save locally.
//
// prod-readiness F13: a decision is only a decision once the server has
// persisted it. The audit POST goes first; only a confirmed write is saved on
// the device, and the caller dismisses the prompt only after that. A failed
// POST keeps the prompt up — consent is never silently lost.
//
// `recordThenSaveOnboardingConsent` is the one implementation of that rule. The
// web banner (CustomerCookieConsentBanner) builds its own web-worded rows and
// runs them through it; the native OS alert uses `acceptAnalyticsConsent` /
// `rejectNonEssentialConsent` below. Both post method IN_APP_ONBOARDING, which
// is what the API's consent_banner_shown / consent_denied hooks key on
// (apps/api/src/analytics/pdpa-consent-analytics.hooks.ts).

import { reportReferralStep } from "@mobile/auth/referralStep";
import { getMobileEnv } from "@mobile/config/env";
import type { CookieConsentPurpose } from "@mobile/pdpa/api";

import {
  resolveBannerAcceptGrants,
  resolveNativeMarketingAllowed,
} from "./consentBannerCopy";
import {
  type GranularConsent,
  recordConsentDecision,
  writeAnalyticsConsent,
  writeCookieConsentDismissed,
  writeGranularConsent,
  writeGranularConsentWithReceipt,
} from "./cookieConsentStorage";

export const ONBOARDING_CONSENT_METHOD = "IN_APP_ONBOARDING";

export async function recordThenSaveOnboardingConsent(input: {
  purposes: CookieConsentPurpose[];
  /** Local persist; runs only after the server confirmed the audit row. */
  save: () => Promise<unknown>;
}): Promise<boolean> {
  let recorded = false;
  try {
    recorded = await recordConsentDecision({
      method: ONBOARDING_CONSENT_METHOD,
      purposes: input.purposes,
    });
  } catch {
    recorded = false;
  }
  if (!recorded) return false;
  await input.save();
  return true;
}

export type NativeConsentOS = "ios" | "android";

/**
 * PDPA demonstrability: the audit row names the wording the person actually
 * saw. The OS alert is not the banner, and iOS and Android show different
 * bodies, so each gets its own surface tag.
 */
function nativeAlertSurface(os: NativeConsentOS): string {
  return `native-alert-${os}`;
}

/** Native alert "Allow analytics": product analytics only; marketing is withheld on native. */
export async function acceptAnalyticsConsent(os: NativeConsentOS): Promise<boolean> {
  reportReferralStep({ apiUrl: getMobileEnv().apiUrl, step: "consent_accepted" });
  const grants = resolveBannerAcceptGrants(os);
  // The alert never reads or requests ATT (att: null), so on iOS marketing can
  // never be granted from here even if the native grants ever change.
  const marketing = resolveNativeMarketingAllowed({
    os,
    att: null,
    marketing: grants.marketing_analytics,
  });
  const surface = nativeAlertSurface(os);
  return recordThenSaveOnboardingConsent({
    purposes: [
      {
        consentText: `Essential cashback & contract — banner accept (${surface})`,
        granted: true,
        purposeCode: "CASHBACK_TRACKING",
      },
      {
        consentText: `Product analytics — banner accept (${surface})`,
        granted: grants.product_analytics,
        purposeCode: "ANALYTICS_TRACKING",
      },
      ...(marketing
        ? [
            {
              consentText: `Marketing analytics — banner accept (${surface})`,
              granted: true,
              purposeCode: "marketing_analytics",
            },
          ]
        : []),
    ],
    // skipRemote: the audit row was just written above.
    save: () =>
      writeGranularConsent(
        {
          product_analytics: grants.product_analytics,
          marketing_analytics: marketing,
        },
        { skipRemote: true },
      ),
  });
}

/** Native alert "Essential only": every optional purpose off. */
export async function rejectNonEssentialConsent(
  os: NativeConsentOS,
): Promise<boolean> {
  // A refusal is the funnel's largest drop-off; gating it out would blind us there.
  reportReferralStep({ apiUrl: getMobileEnv().apiUrl, step: "consent_declined" });
  const surface = nativeAlertSurface(os);
  return recordThenSaveOnboardingConsent({
    purposes: [
      {
        consentText: `Essential cashback & contract — reject non-essential (${surface})`,
        granted: true,
        purposeCode: "CASHBACK_TRACKING",
      },
      {
        consentText: `Product analytics — reject non-essential (${surface})`,
        granted: false,
        purposeCode: "ANALYTICS_TRACKING",
      },
      {
        consentText: `Marketing analytics — banner decline (${surface})`,
        granted: false,
        purposeCode: "marketing_analytics",
      },
    ],
    save: () => writeAnalyticsConsent(false, { skipRemote: true }),
  });
}

type ConsentUpdates = Partial<Omit<GranularConsent, "essential">>;

/**
 * A Privacy Center save is a consent decision. On native it also retires the
 * first-run alert, so a member who chose there is not asked again on Home.
 * Web keeps its existing behaviour: the banner's dismissed flag is untouched.
 *
 * F13 applies here too: the prompt is retired only once the server confirmed
 * the PRIVACY_CENTER audit row. The local save still applies at once (a
 * withdrawal must never wait on the network), but after a failed POST the
 * first-run prompt stays pending, so the next Home visit asks again and
 * collects a server-confirmed IN_APP_ONBOARDING row.
 */
export async function savePrivacyCenterConsent(
  updates: ConsentUpdates,
  options: { platformOS: string },
): Promise<GranularConsent> {
  const { consent, recorded } = await writeGranularConsentWithReceipt(updates);
  if (options.platformOS !== "web" && recorded) {
    await writeCookieConsentDismissed();
  }
  return consent;
}
