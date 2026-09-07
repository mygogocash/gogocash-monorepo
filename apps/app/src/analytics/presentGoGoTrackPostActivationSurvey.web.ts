import posthog, { DisplaySurveyType } from "posthog-js";

import { GOTOTRACK_POST_ACTIVATION_SURVEY_ID } from "./gototrackPostActivationSurvey";
import { isWebPostHogCapturing } from "./createPostHogClient.web";

/**
 * Force the live popover after a successful GoGoTrack activation.
 *
 * Automatic matching still requires the client event + URL icontains
 * "gototrack". Activation immediately opens a merchant deeplink, so the URL
 * check often loses the race. `ignoreConditions` keeps the SDK popover on
 * the activation screen; PostHog still records `survey shown` against this id.
 */
export function presentGoGoTrackPostActivationSurvey(): void {
  if (!isWebPostHogCapturing()) {
    return;
  }
  try {
    posthog.displaySurvey(GOTOTRACK_POST_ACTIVATION_SURVEY_ID, {
      ignoreConditions: true,
      ignoreDelay: true,
      displayType: DisplaySurveyType.Popover,
    });
  } catch (error) {
    console.warn(
      "[analytics] GoGoTrack post-activation survey display failed",
      error,
    );
  }
}
