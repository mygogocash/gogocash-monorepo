/**
 * Native presentation is owned by PostHogSurveyProvider (PostHogRoot.native)
 * plus the getSurveys patch in createPostHogClient.native. Capturing
 * `gototrack_activation_completed` on the live client arms the popover.
 */
export function presentGoGoTrackPostActivationSurvey(): void {
  return;
}
