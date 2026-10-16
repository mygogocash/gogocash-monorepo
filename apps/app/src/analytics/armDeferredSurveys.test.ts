import { readFileSync } from "node:fs";
import { join } from "node:path";

import { beforeEach, describe, expect, it, vi } from "vitest";

const readAnalyticsConsentGrantedSync = vi.hoisted(() => vi.fn());
const armGoGoTrackPostActivationSurveyIfDue = vi.hoisted(() => vi.fn());

vi.mock("@mobile/pdpa/cookieConsentStorage", () => ({
  readAnalyticsConsentGrantedSync,
}));
vi.mock("@mobile/gototrack/telemetry", () => ({
  armGoGoTrackPostActivationSurveyIfDue,
}));

import {
  armDeferredSurveys,
  armDeferredSurveysOnTransition,
} from "./armDeferredSurveys";

describe("armDeferredSurveys", () => {
  beforeEach(() => {
    readAnalyticsConsentGrantedSync.mockReset();
    armGoGoTrackPostActivationSurveyIfDue.mockReset();
    armGoGoTrackPostActivationSurveyIfDue.mockResolvedValue(undefined);
  });

  it("does not touch the pending record without analytics consent", () => {
    readAnalyticsConsentGrantedSync.mockReturnValue(false);

    armDeferredSurveys();

    expect(armGoGoTrackPostActivationSurveyIfDue).not.toHaveBeenCalled();
  });

  it("arms exactly once per call when consent is granted", () => {
    readAnalyticsConsentGrantedSync.mockReturnValue(true);

    armDeferredSurveys();

    expect(armGoGoTrackPostActivationSurveyIfDue).toHaveBeenCalledOnce();
  });

  it("never throws into the caller when consent read or arming fails", async () => {
    readAnalyticsConsentGrantedSync.mockReturnValue(true);
    armGoGoTrackPostActivationSurveyIfDue.mockRejectedValue(new Error("boom"));
    expect(() => armDeferredSurveys()).not.toThrow();

    readAnalyticsConsentGrantedSync.mockImplementation(() => {
      throw new Error("consent exploded");
    });
    expect(() => armDeferredSurveys()).not.toThrow();
    await Promise.resolve();
  });
});

describe("armDeferredSurveysOnTransition", () => {
  beforeEach(() => {
    readAnalyticsConsentGrantedSync.mockReset();
    readAnalyticsConsentGrantedSync.mockReturnValue(true);
    armGoGoTrackPostActivationSurveyIfDue.mockReset();
    armGoGoTrackPostActivationSurveyIfDue.mockResolvedValue(undefined);
  });

  it("re-checks on a foreground return", () => {
    armDeferredSurveysOnTransition("foregrounded");
    expect(armGoGoTrackPostActivationSurveyIfDue).toHaveBeenCalledOnce();
  });

  it.each(["backgrounded", "none"] as const)(
    "does nothing on %s",
    (transition) => {
      armDeferredSurveysOnTransition(transition);
      expect(armGoGoTrackPostActivationSurveyIfDue).not.toHaveBeenCalled();
    },
  );

  it("still honours the consent gate on foreground", () => {
    readAnalyticsConsentGrantedSync.mockReturnValue(false);
    armDeferredSurveysOnTransition("foregrounded");
    expect(armGoGoTrackPostActivationSurveyIfDue).not.toHaveBeenCalled();
  });
});

describe("AppLifecycleTracker wiring", () => {
  const tracker = readFileSync(
    join(__dirname, "AppLifecycleTracker.tsx"),
    "utf8",
  );

  it("arms deferred surveys on cold start and on every lifecycle transition", () => {
    expect(tracker).toContain("armDeferredSurveys();");
    expect(tracker).toContain("armDeferredSurveysOnTransition(transition)");
  });
});
