import { Platform } from "react-native";

/**
 * PH-4.3 — web-only PostHog Survey trigger stubs.
 *
 * These are consent + frequency-cap gates only, not the survey UI itself
 * (question copy/response collection is configured in the PostHog Surveys
 * product once a survey is actually created there). The contract this file
 * enforces:
 *
 * - Web-only: native never becomes eligible. PostHog Surveys is a web-SDK
 *   feature here, matching session replay's web-only scope.
 * - Requires `product_analytics` consent — same purpose the rest of the
 *   client analytics stack gates on.
 * - Frequency-capped per survey key so a visitor is never re-prompted more
 *   than once per window, stored client-side (no server round trip needed
 *   just to decide eligibility).
 * - The trigger payload is a **closed shape**: `survey_key` (a literal) and
 *   `trigger_reason` (an enum). Neither can ever carry a financial value or
 *   free-text field — there is no field for either to go in.
 */

export type SurveyKey = "activation-friction" | "withdrawal-experience";

export type SurveyTriggerReason =
  | "gototrack_activation_delay"
  | "withdraw_completed"
  | "withdraw_failed";

export type SurveyTriggerResult = {
  survey_key: SurveyKey;
  trigger_reason: SurveyTriggerReason;
};

/** Minimum time between prompts for the same survey, per survey key. */
const SURVEY_FREQUENCY_CAP_MS: Record<SurveyKey, number> = {
  "activation-friction": 30 * 24 * 60 * 60 * 1000,
  "withdrawal-experience": 90 * 24 * 60 * 60 * 1000,
};

const STORAGE_KEY_PREFIX = "gogocash_survey_last_shown_v1_";

function storageKey(surveyKey: SurveyKey): string {
  return `${STORAGE_KEY_PREFIX}${surveyKey}`;
}

function readLastShownAt(surveyKey: SurveyKey): number | null {
  if (Platform.OS !== "web") return null;
  try {
    const raw = globalThis.localStorage?.getItem(storageKey(surveyKey)) ?? null;
    if (!raw) return null;
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function recordSurveyShown(surveyKey: SurveyKey, at: number = Date.now()): void {
  if (Platform.OS !== "web") return;
  try {
    globalThis.localStorage?.setItem(storageKey(surveyKey), String(at));
  } catch {
    // Non-fatal — worst case the visitor is re-prompted earlier than intended.
  }
}

export type SurveyEligibilityInput = {
  surveyKey: SurveyKey;
  productAnalyticsConsent: boolean;
  now?: number;
};

export function isSurveyEligible(input: SurveyEligibilityInput): boolean {
  if (!input.productAnalyticsConsent) return false;
  if (Platform.OS !== "web") return false;

  const now = input.now ?? Date.now();
  const lastShownAt = readLastShownAt(input.surveyKey);
  if (lastShownAt === null) return true;

  return now - lastShownAt >= SURVEY_FREQUENCY_CAP_MS[input.surveyKey];
}

export type ActivationFrictionSurveyInput = {
  productAnalyticsConsent: boolean;
  now?: number;
};

/**
 * Trigger for a customer who stalled in the GoGoTrack activation flow.
 * Never collects financial detail — the flow it observes has none.
 */
export function triggerActivationFrictionSurvey(
  input: ActivationFrictionSurveyInput,
): SurveyTriggerResult | null {
  const surveyKey: SurveyKey = "activation-friction";
  if (
    !isSurveyEligible({
      surveyKey,
      productAnalyticsConsent: input.productAnalyticsConsent,
      now: input.now,
    })
  ) {
    return null;
  }
  recordSurveyShown(surveyKey, input.now);
  return { survey_key: surveyKey, trigger_reason: "gototrack_activation_delay" };
}

export type WithdrawalExperienceSurveyInput = {
  productAnalyticsConsent: boolean;
  outcome: "success" | "failure";
  now?: number;
};

/**
 * Trigger after a withdrawal completes or fails. Deliberately takes only an
 * outcome enum — never the withdrawal amount, method, or balance — so the
 * survey trigger payload cannot leak financial detail even by accident.
 */
export function triggerWithdrawalExperienceSurvey(
  input: WithdrawalExperienceSurveyInput,
): SurveyTriggerResult | null {
  const surveyKey: SurveyKey = "withdrawal-experience";
  if (
    !isSurveyEligible({
      surveyKey,
      productAnalyticsConsent: input.productAnalyticsConsent,
      now: input.now,
    })
  ) {
    return null;
  }
  recordSurveyShown(surveyKey, input.now);
  return {
    survey_key: surveyKey,
    trigger_reason: input.outcome === "success" ? "withdraw_completed" : "withdraw_failed",
  };
}
