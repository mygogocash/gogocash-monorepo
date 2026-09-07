import { describe, expect, it } from "vitest";

import {
  GOTOTRACK_POST_ACTIVATION_SURVEY_ID,
  GOTOTRACK_POST_ACTIVATION_SURVEY_TRIGGER_EVENT,
  prepareGoGoTrackPostActivationSurvey,
  prepareGoGoTrackPostActivationSurveys,
  type PostHogSurveyLike,
} from "@mobile/analytics/gototrackPostActivationSurvey";

describe("gototrackPostActivationSurvey", () => {
  const liveSurvey: PostHogSurveyLike = {
    id: GOTOTRACK_POST_ACTIVATION_SURVEY_ID,
    conditions: {
      url: "gototrack",
      urlMatchType: "icontains",
      events: { values: [{ name: "gototrack_activation_completed" }] },
    },
    internal_targeting_flag_key: "survey-targeting-90cda3722f-custom",
    feature_flag_keys: [
      { key: "linked_flag_key", value: null },
      { key: "targeting_flag_key", value: null },
      {
        key: "internal_targeting_flag_key",
        value: "survey-targeting-90cda3722f-custom",
      },
    ],
  };

  it("pins the production survey id and trigger event", () => {
    expect(GOTOTRACK_POST_ACTIVATION_SURVEY_ID).toBe(
      "019fa665-c63f-0000-a955-e012699b581c",
    );
    expect(GOTOTRACK_POST_ACTIVATION_SURVEY_TRIGGER_EVENT).toBe(
      "gototrack_activation_completed",
    );
  });

  it("strips the URL condition and the inactive internal targeting flag", () => {
    const prepared = prepareGoGoTrackPostActivationSurvey(liveSurvey);

    expect(prepared.conditions?.url).toBeUndefined();
    expect(prepared.conditions?.selector).toBeUndefined();
    expect(prepared.internal_targeting_flag_key).toBeNull();
    expect(
      prepared.feature_flag_keys?.find(
        (entry) => entry.key === "internal_targeting_flag_key",
      )?.value,
    ).toBeNull();
  });

  it("preserves conditions.events so the SDK event gate still applies", () => {
    // The strip is unconditional because PostHogSurveyProvider calls
    // getSurveys() once per mount, at app start — long before any activation.
    // Nothing evaluated at that moment can know whether the user will
    // activate, so the gate must live where the SDK enforces it:
    // getActiveMatchingSurveys computes
    //   eventBasedTargetingFlagCheck = doesSurveyActivateByEvent(survey)
    //     ? activatedSurveys.has(survey.id) : true
    // and useActivatedSurveys only adds the id after posthog.on('capture')
    // sees `gototrack_activation_completed`. Dropping conditions.events here
    // would make the survey an app-open popover for every user.
    const prepared = prepareGoGoTrackPostActivationSurvey(liveSurvey);

    expect(prepared.conditions?.events).toEqual({
      values: [{ name: GOTOTRACK_POST_ACTIVATION_SURVEY_TRIGGER_EVENT }],
    });
  });

  it("does not mutate the survey handed in by the SDK", () => {
    prepareGoGoTrackPostActivationSurvey(liveSurvey);

    expect(liveSurvey.conditions?.url).toBe("gototrack");
    expect(liveSurvey.internal_targeting_flag_key).toBe(
      "survey-targeting-90cda3722f-custom",
    );
  });

  it("leaves other surveys untouched", () => {
    const other = {
      id: "some-other-survey",
      conditions: { url: "wallet" },
      internal_targeting_flag_key: "keep-me",
    };
    expect(prepareGoGoTrackPostActivationSurvey(other)).toEqual(other);
  });

  it("maps a list without rewriting unrelated rows", () => {
    const other = { id: "other", conditions: { url: "wallet" } };
    const [preparedLive, preparedOther] = prepareGoGoTrackPostActivationSurveys([
      liveSurvey,
      other,
    ]);
    expect(preparedLive.conditions?.url).toBeUndefined();
    expect(preparedOther).toEqual(other);
  });
});
