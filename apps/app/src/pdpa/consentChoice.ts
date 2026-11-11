import type { CookieConsentPurpose } from "@mobile/pdpa/api";
import { resolveBannerAcceptGrants } from "@mobile/pdpa/consentBannerCopy";
import {
  recordConsentDecision,
  writeAnalyticsConsent,
  writeCookieConsentDismissed,
  writeGranularConsent,
} from "@mobile/pdpa/cookieConsentStorage";

/**
 * Records a banner or system-alert choice, shared by the web banner and the
 * phone apps' system alert (#5116 follow-up).
 *
 * What is recorded is exactly what the banner recorded before the alert existed:
 * the same purposes, the same grants, the same storage writes. The only thing that
 * differs is `consentText`, which names the wording the person actually saw.
 * A choice is marked dismissed only after its audit row is saved, so a failed or
 * refused save leaves the person to choose again.
 */

export type ConsentChoice = "accept" | "decline";

/** The writes a choice makes. Injectable so the record logic is testable. */
export type ConsentChoiceStorage = {
  recordDecision(input: {
    method: string;
    purposes: CookieConsentPurpose[];
  }): Promise<boolean>;
  writeGranular(
    updates: { product_analytics: boolean; marketing_analytics: boolean },
    options: { skipRemote: true },
  ): Promise<unknown>;
  writeAnalytics(granted: boolean, options: { skipRemote: true }): Promise<void>;
  markDismissed(): Promise<void>;
};

export const cookieConsentChoiceStorage: ConsentChoiceStorage = {
  recordDecision: recordConsentDecision,
  writeGranular: writeGranularConsent,
  writeAnalytics: writeAnalyticsConsent,
  markDismissed: writeCookieConsentDismissed,
};

/**
 * The wording each surface shows, as the audit row names it. Web keeps the strings
 * the banner has always recorded. The phone apps name the system alert.
 */
const CONSENT_WORDING = {
  web: {
    accept: {
      essential: "banner accept (web)",
      product: "banner accept (web)",
      marketing: "banner accept (web)",
    },
    decline: {
      essential: "reject non-essential (web)",
      product: "reject non-essential (web)",
      marketing: "banner decline (web)",
    },
  },
  app: {
    accept: {
      essential: "system alert accept (app)",
      product: "system alert accept (app)",
      marketing: "system alert accept (app)",
    },
    decline: {
      essential: "system alert decline (app)",
      product: "system alert decline (app)",
      marketing: "system alert decline (app)",
    },
  },
} as const;

function consentSurface(platformOS: string): "web" | "app" {
  return platformOS === "web" ? "web" : "app";
}

/** The purpose rows one choice records on one platform. */
export function buildConsentPurposes(
  platformOS: string,
  choice: ConsentChoice,
): CookieConsentPurpose[] {
  const words = CONSENT_WORDING[consentSurface(platformOS)][choice];

  if (choice === "decline") {
    return [
      {
        purposeCode: "CASHBACK_TRACKING",
        granted: true,
        consentText: `Essential cashback & contract — ${words.essential}`,
      },
      {
        purposeCode: "ANALYTICS_TRACKING",
        granted: false,
        consentText: `Product analytics — ${words.product}`,
      },
      {
        purposeCode: "marketing_analytics",
        granted: false,
        consentText: `Marketing analytics — ${words.marketing}`,
      },
    ];
  }

  const grants = resolveBannerAcceptGrants(platformOS);
  return [
    {
      purposeCode: "CASHBACK_TRACKING",
      granted: true,
      consentText: `Essential cashback & contract — ${words.essential}`,
    },
    {
      purposeCode: "ANALYTICS_TRACKING",
      granted: grants.product_analytics,
      consentText: `Product analytics — ${words.product}`,
    },
    ...(grants.marketing_analytics
      ? [
          {
            purposeCode: "marketing_analytics",
            granted: true,
            consentText: `Marketing analytics — ${words.marketing}`,
          },
        ]
      : []),
  ];
}

/**
 * Saves one choice. Returns true only when the audit row is saved and the local
 * grants are written; only then is the choice marked dismissed. Returns false,
 * without marking anything, when the save is refused or any step throws.
 */
export async function recordConsentChoice(
  platformOS: string,
  choice: ConsentChoice,
  storage: ConsentChoiceStorage = cookieConsentChoiceStorage,
): Promise<boolean> {
  try {
    if (!(await recordConsentAudit(platformOS, choice, storage))) return false;
    await saveConsentLocally(platformOS, choice, storage);
    return true;
  } catch {
    return false;
  }
}

/**
 * Step one of a choice: the audit row. Resolves false, and writes nothing else, when
 * the save is refused or throws.
 */
async function recordConsentAudit(
  platformOS: string,
  choice: ConsentChoice,
  storage: ConsentChoiceStorage,
): Promise<boolean> {
  try {
    return await storage.recordDecision({
      method: "IN_APP_ONBOARDING",
      purposes: buildConsentPurposes(platformOS, choice),
    });
  } catch {
    return false;
  }
}

/**
 * Step two, once the audit row is saved: the local grants, then the dismissal. A throw
 * is not caught here. Each caller decides what a failed local write means on its surface.
 */
async function saveConsentLocally(
  platformOS: string,
  choice: ConsentChoice,
  storage: ConsentChoiceStorage,
): Promise<void> {
  if (choice === "accept") {
    const grants = resolveBannerAcceptGrants(platformOS);
    // PDPA: persist the grants so PostHog and GA may start on the next load.
    // skipRemote: the audit row was just written above.
    await storage.writeGranular(
      {
        product_analytics: grants.product_analytics,
        marketing_analytics: grants.marketing_analytics,
      },
      { skipRemote: true },
    );
  } else {
    await storage.writeAnalytics(false, { skipRemote: true });
  }
  await storage.markDismissed();
}

/** What the web banner shows while it saves a choice. */
export type WebBannerView = {
  setSubmitting: (submitting: boolean) => void;
  setWriteFailed: (failed: boolean) => void;
  dismiss: () => void;
};

/**
 * Saves one choice for the web banner, in the order the banner has always used. A
 * refused audit save shows the failure text and leaves the banner up. A local write that
 * throws after the audit row is saved is not caught: the promise rejects, the banner shows
 * no message and is not dismissed, and its buttons are enabled again. The banner let that
 * error escape before the shared module existed too, so the web surface is unchanged.
 */
export async function saveWebBannerChoice(
  platformOS: string,
  choice: ConsentChoice,
  view: WebBannerView,
  storage: ConsentChoiceStorage = cookieConsentChoiceStorage,
): Promise<void> {
  view.setSubmitting(true);
  view.setWriteFailed(false);
  const recorded = await recordConsentAudit(platformOS, choice, storage);
  view.setSubmitting(false);
  if (!recorded) {
    view.setWriteFailed(true);
    return;
  }
  await saveConsentLocally(platformOS, choice, storage);
  view.dismiss();
}
