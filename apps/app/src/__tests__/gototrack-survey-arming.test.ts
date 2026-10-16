import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  GOTOTRACK_SURVEY_MIN_DELAY_MS,
  readPending,
  setGoGoTrackSurveyStoreForTests,
  writePending,
} from "@mobile/analytics/goGoTrackSurveyPending";

const trackClientEvent = vi.hoisted(() => vi.fn());
const getRegisteredAnalyticsAdapter = vi.hoisted(() => vi.fn());

vi.mock("@mobile/analytics/bus", () => ({ trackClientEvent }));
vi.mock("@mobile/analytics/adapters", () => ({ getRegisteredAnalyticsAdapter }));
vi.mock("@mobile/analytics/presentGoGoTrackPostActivationSurvey", () => ({
  presentGoGoTrackPostActivationSurvey: vi.fn(),
}));

function memoryStore() {
  const data = new Map<string, string>();
  return {
    getItem: async (key: string) => data.get(key) ?? null,
    setItem: async (key: string, value: string) => {
      data.set(key, value);
    },
    removeItem: async (key: string) => {
      data.delete(key);
    },
  };
}

const completedAt = 1_000_000;
const due = completedAt + GOTOTRACK_SURVEY_MIN_DELAY_MS + 3_600_000;

describe("armGoGoTrackPostActivationSurveyIfDue > delivery guard", () => {
  beforeEach(async () => {
    trackClientEvent.mockReset();
    getRegisteredAnalyticsAdapter.mockReset();
    setGoGoTrackSurveyStoreForTests(memoryStore());
    await writePending({
      merchantId: "shopee",
      activationEventId: "act-42",
      completedAt,
    });
  });

  afterEach(() => setGoGoTrackSurveyStoreForTests(null));

  it("keeps the pending record and emits nothing when the PH adapter is not registered", async () => {
    getRegisteredAnalyticsAdapter.mockReturnValue(undefined);
    const { armGoGoTrackPostActivationSurveyIfDue } = await import(
      "@mobile/gototrack/telemetry"
    );

    await armGoGoTrackPostActivationSurveyIfDue(due);

    expect(getRegisteredAnalyticsAdapter).toHaveBeenCalledWith("PH");
    expect(trackClientEvent).not.toHaveBeenCalled();
    expect(await readPending()).toMatchObject({ activationEventId: "act-42" });
  });

  it("delivers on a later session once the adapter registers", async () => {
    getRegisteredAnalyticsAdapter.mockReturnValueOnce(undefined);
    const { armGoGoTrackPostActivationSurveyIfDue } = await import(
      "@mobile/gototrack/telemetry"
    );
    await armGoGoTrackPostActivationSurveyIfDue(due);
    expect(trackClientEvent).not.toHaveBeenCalled();

    getRegisteredAnalyticsAdapter.mockReturnValue({ name: "PH", track: vi.fn() });
    await armGoGoTrackPostActivationSurveyIfDue(due);

    expect(trackClientEvent).toHaveBeenCalledOnce();
  });

  it("emits exactly once and clears the record when the adapter is registered", async () => {
    getRegisteredAnalyticsAdapter.mockReturnValue({ name: "PH", track: vi.fn() });
    const { armGoGoTrackPostActivationSurveyIfDue } = await import(
      "@mobile/gototrack/telemetry"
    );

    await armGoGoTrackPostActivationSurveyIfDue(due);
    await armGoGoTrackPostActivationSurveyIfDue(due);

    expect(trackClientEvent).toHaveBeenCalledOnce();
    expect(trackClientEvent).toHaveBeenCalledWith(
      "gototrack_post_activation_survey_ready",
      { merchant_id: "shopee", activation_event_id: "act-42", delay_hours: 13 },
    );
    expect(await readPending()).toBeNull();
  });

  it("keeps the record when the adapter lookup throws", async () => {
    getRegisteredAnalyticsAdapter.mockImplementation(() => {
      throw new Error("registry exploded");
    });
    const { armGoGoTrackPostActivationSurveyIfDue } = await import(
      "@mobile/gototrack/telemetry"
    );

    await expect(
      armGoGoTrackPostActivationSurveyIfDue(due),
    ).resolves.toBeUndefined();
    expect(await readPending()).not.toBeNull();
  });
});
