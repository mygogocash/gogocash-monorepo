import type { AppStateTransition } from "@mobile/analytics/appLifecycleCore";
import { armGoGoTrackPostActivationSurveyIfDue } from "@mobile/gototrack/telemetry";
import { readAnalyticsConsentGrantedSync } from "@mobile/pdpa/cookieConsentStorage";

/**
 * Session-start hook for deferred surveys. The GoGoTrack survey arms only here
 * (never at activation), and only with analytics consent — without it the
 * pending record is kept for a later consented session. Fire-and-forget; it
 * never throws into the lifecycle flow.
 */
export function armDeferredSurveys(): void {
  try {
    if (!readAnalyticsConsentGrantedSync()) return;
    void armGoGoTrackPostActivationSurveyIfDue().catch(() => undefined);
  } catch {
    // Telemetry must never throw into the app lifecycle.
  }
}

/** A return to foreground is a new session; every other transition is not. */
export function armDeferredSurveysOnTransition(
  transition: AppStateTransition,
): void {
  if (transition === "foregrounded") armDeferredSurveys();
}
