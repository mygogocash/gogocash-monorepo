import { describe, expect, it } from "vitest";

import {
  GOTOTRACK_POST_ACTIVATION_SURVEY_ID,
  GOTOTRACK_POST_ACTIVATION_SURVEY_TRIGGER_EVENT,
  prepareGoGoTrackPostActivationSurvey,
  prepareGoGoTrackPostActivationSurveys,
} from "@mobile/analytics/gototrackPostActivationSurvey";

describe("gototrackPostActivationSurvey", () => {
  const liveSurvey = {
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

  it("strips URL targeting and the inactive internal flag for the live survey id", () => {
    const prepared = prepareGoGoTrackPostActivationSurvey(liveSurvey);

    expect(prepared.conditions?.url).toBeUndefined();
    expect(prepared.conditions?.events).toEqual({
      values: [{ name: "gototrack_activation_completed" }],
    });
    expect(prepared.internal_targeting_flag_key).toBeNull();
    expect(
      prepared.feature_flag_keys?.find(
        (entry) => entry.key === "internal_targeting_flag_key",
      )?.value,
    ).toBeNull();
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
