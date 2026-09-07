/**
 * GoGoTrack post-activation PostHog survey (project 214303).
 *
 * Dashboard survey: "GoGoTrack post-activation feedback"
 * https://us.posthog.com/project/214303/surveys/019fa665-c63f-0000-a955-e012699b581c
 *
 * Trigger event (client + server): `gototrack_activation_completed`.
 * The production survey also has a URL icontains "gototrack" condition and an
 * inactive internal targeting flag. Native posthog-react-native skips any
 * survey with a URL/selector condition, so `prepareGoGoTrackPostActivationSurvey`
 * strips those display-only gates for this survey id after the SDK fetches
 * definitions. Seen/responded state is still honoured by the SDK.
 */

export const GOTOTRACK_POST_ACTIVATION_SURVEY_ID =
  "019fa665-c63f-0000-a955-e012699b581c";

export const GOTOTRACK_POST_ACTIVATION_SURVEY_TRIGGER_EVENT =
  "gototrack_activation_completed" as const;

export type PostHogSurveyFlagKey = {
  key?: string | null;
  value?: string | null;
};

export type PostHogSurveyLike = {
  id: string;
  conditions?: {
    url?: string;
    selector?: string;
    [key: string]: unknown;
  } | null;
  internal_targeting_flag_key?: string | null;
  feature_flag_keys?: PostHogSurveyFlagKey[] | null;
};

function isGoGoTrackPostActivationSurvey(survey: PostHogSurveyLike): boolean {
  return survey.id === GOTOTRACK_POST_ACTIVATION_SURVEY_ID;
}

/**
 * Native matching (`getActiveMatchingSurveys`) returns false whenever
 * `conditions.url` or `conditions.selector` is set. The live survey is URL
 * targeted at "gototrack", which is correct for web `window.location` but
 * makes the popover impossible on Android — the only real GoGoTrack
 * activation surface.
 *
 * The survey's internal targeting flag (`survey-targeting-90cda3722f-custom`)
 * has also been `active: false` since launch, so `/flags` never enables it.
 * Drop that flag requirement for this id so a real activation event can arm
 * the popover. Do not strip seen/responded handling.
 */
export function prepareGoGoTrackPostActivationSurvey<
  T extends PostHogSurveyLike,
>(survey: T): T {
  if (!isGoGoTrackPostActivationSurvey(survey)) {
    return survey;
  }

  const nextConditions = survey.conditions
    ? { ...survey.conditions }
    : survey.conditions;
  if (nextConditions) {
    delete nextConditions.url;
    delete nextConditions.selector;
  }

  const nextFlagKeys = survey.feature_flag_keys?.map((entry) =>
    entry.key === "internal_targeting_flag_key"
      ? { ...entry, value: null }
      : entry,
  );

  return {
    ...survey,
    conditions: nextConditions,
    internal_targeting_flag_key: null,
    ...(nextFlagKeys ? { feature_flag_keys: nextFlagKeys } : {}),
  };
}

export function prepareGoGoTrackPostActivationSurveys<
  T extends PostHogSurveyLike,
>(surveys: readonly T[]): T[] {
  return surveys.map((survey) => prepareGoGoTrackPostActivationSurvey(survey));
}
