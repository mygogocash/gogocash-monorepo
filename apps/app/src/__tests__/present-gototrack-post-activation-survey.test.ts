import { afterEach, describe, expect, it, vi } from "vitest";

const displaySurvey = vi.hoisted(() => vi.fn());
const isWebPostHogCapturing = vi.hoisted(() => vi.fn(() => true));

vi.mock("posthog-js", () => ({
  default: { displaySurvey },
  DisplaySurveyType: { Popover: "popover", Inline: "inline" },
}));

vi.mock("@mobile/analytics/createPostHogClient.web", () => ({
  isWebPostHogCapturing,
}));

afterEach(() => {
  displaySurvey.mockClear();
  isWebPostHogCapturing.mockReset();
  isWebPostHogCapturing.mockReturnValue(true);
});

describe("presentGoGoTrackPostActivationSurvey (web)", () => {
  it("displaySurvey > given capturing SDK > then forces the live survey id past URL/event race", async () => {
    const { presentGoGoTrackPostActivationSurvey } = await import(
      "@mobile/analytics/presentGoGoTrackPostActivationSurvey.web"
    );
    const { GOTOTRACK_POST_ACTIVATION_SURVEY_ID } = await import(
      "@mobile/analytics/gototrackPostActivationSurvey"
    );

    presentGoGoTrackPostActivationSurvey();

    expect(displaySurvey).toHaveBeenCalledWith(
      GOTOTRACK_POST_ACTIVATION_SURVEY_ID,
      expect.objectContaining({
        ignoreConditions: true,
        ignoreDelay: true,
        displayType: "popover",
      }),
    );
  });

  it("displaySurvey > given SDK not capturing > then does not present", async () => {
    isWebPostHogCapturing.mockReturnValue(false);
    vi.resetModules();
    vi.doMock("posthog-js", () => ({
      default: { displaySurvey },
      DisplaySurveyType: { Popover: "popover", Inline: "inline" },
    }));
    vi.doMock("@mobile/analytics/createPostHogClient.web", () => ({
      isWebPostHogCapturing,
    }));

    const { presentGoGoTrackPostActivationSurvey } = await import(
      "@mobile/analytics/presentGoGoTrackPostActivationSurvey.web"
    );

    presentGoGoTrackPostActivationSurvey();
    expect(displaySurvey).not.toHaveBeenCalled();
  });
});
