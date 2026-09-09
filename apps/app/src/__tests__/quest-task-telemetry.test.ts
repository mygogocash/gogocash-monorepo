import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("expo-constants", () => ({
  default: {
    expoConfig: {
      version: "1.0.0",
      ios: { buildNumber: "1" },
      android: { versionCode: 1 },
    },
  },
}));

const recordQuestTaskActivity = vi.hoisted(() =>
  vi.fn().mockResolvedValue(true),
);
const requestIdentity = { accessToken: "token-a", accountId: "user-a" };

vi.mock("@mobile/api/questTaskAnalytics", () => ({
  recordQuestTaskActivity,
}));

vi.mock("@mobile/config/env", () => ({
  getMobileEnv: () => ({
    apiUrl: "https://api-staging.gogocash.co",
    accountDataSource: "backend",
    appEnv: "development",
  }),
  isProductionMobileEnv: () => false,
}));

import {
  getOrCreateSessionId,
  registerAnalyticsAdapter,
  resetAnalyticsSessionId,
  unregisterAnalyticsAdapter,
} from "@mobile/analytics/bus";
import {
  writeGranularConsent,
  _resetConsentCacheForTesting,
} from "@mobile/pdpa/cookieConsentStorage";
import type { QuestTaskRow } from "@mobile/quest/questTaskMapper";
import {
  buildQuestTaskClickedPayload,
  buildQuestTaskViewedPayload,
  fireQuestTaskClicked,
  questTaskEventIdentity,
  rankBandOf,
  resetQuestTelemetryDedupeForTests,
  takeLeaderboardViewedOnce,
  takeNewQuestTaskImpressions,
  takeQuestStartedOnce,
} from "@mobile/quest/questTaskTelemetry";

function row(
  overrides: Partial<QuestTaskRow> & Pick<QuestTaskRow, "taskKey" | "questId">,
): QuestTaskRow {
  return {
    current: 0,
    icon: "go",
    key: `${overrides.questId}:${overrides.taskKey}`,
    points: "+10 Points",
    pointsValue: 10,
    progressLabel: "",
    state: "not_started",
    stateLabel: "",
    target: 1,
    taskType: "brand_purchase",
    title: "Task",
    unit: "purchase",
    href: "/shop/offer-1",
    ...overrides,
  };
}

describe("quest task telemetry builders", () => {
  it("questTaskEventIdentity > given missing questId or taskKey > then null", () => {
    expect(questTaskEventIdentity({ questId: "", taskKey: "a" })).toBeNull();
    expect(questTaskEventIdentity({ questId: "q", taskKey: "" })).toBeNull();
    expect(questTaskEventIdentity({})).toBeNull();
    expect(questTaskEventIdentity({ questId: "q", taskKey: "t" })).toEqual({
      questId: "q",
      taskId: "t",
    });
  });

  it("buildQuestTaskClickedPayload > given missing identity > then null", () => {
    expect(
      buildQuestTaskClickedPayload(
        row({ questId: "", taskKey: "t" }),
        0,
        "quest_tasks",
      ),
    ).toBeNull();
  });

  it("buildQuestTaskClickedPayload > given identity > then full click props", () => {
    expect(
      buildQuestTaskClickedPayload(
        row({
          questId: "507f1f77bcf86cd799439011",
          taskKey: "brand",
          state: "in_progress",
          href: "/shop/x",
        }),
        2,
        "quest_tasks_desktop",
      ),
    ).toEqual({
      quest_id: "507f1f77bcf86cd799439011",
      task_id: "brand",
      task_index: 2,
      task_type: "brand_purchase",
      task_state: "in_progress",
      has_destination: true,
      source_section: "quest_tasks_desktop",
    });
  });

  it("buildQuestTaskViewedPayload > given missing identity > then null", () => {
    expect(
      buildQuestTaskViewedPayload(row({ questId: "q", taskKey: "" }), 1),
    ).toBeNull();
  });

  it("rankBandOf > bands ordinals and unranked", () => {
    expect(rankBandOf("1st")).toBe("1");
    expect(rankBandOf("2nd")).toBe("2-3");
    expect(rankBandOf("3rd")).toBe("2-3");
    expect(rankBandOf("4th")).toBe("4-10");
    expect(rankBandOf("12th")).toBe("11-50");
    expect(rankBandOf("51st")).toBe("51-200");
    expect(rankBandOf("201st")).toBe("200+");
    expect(rankBandOf("-")).toBe("unranked");
    expect(rankBandOf("")).toBe("unranked");
  });
});

describe("quest task telemetry session dedupe", () => {
  beforeEach(async () => {
    resetQuestTelemetryDedupeForTests();
    _resetConsentCacheForTesting();
    unregisterAnalyticsAdapter("PH");
    await writeGranularConsent(
      { product_analytics: true },
      { skipRemote: true },
    );
    resetAnalyticsSessionId();
  });

  it("impressions > fires once per task per session, re-arms after session reset", () => {
    const captured: string[] = [];
    registerAnalyticsAdapter({
      name: "PH",
      track: (event) => {
        if (event === "quest_task_viewed") captured.push(event);
      },
    });

    const rows = [
      row({ questId: "q1", taskKey: "a" }),
      row({ questId: "q1", taskKey: "b" }),
      row({ questId: "q1", taskKey: "c" }),
      row({ questId: "q1", taskKey: "d" }),
      row({ questId: "q1", taskKey: "e" }),
      row({ questId: "q1", taskKey: "f" }),
    ];

    const first = takeNewQuestTaskImpressions(rows, "guest");
    expect(first).toHaveLength(6);
    expect(captured).toHaveLength(6);
    // Hook posts this batch as ONE first-party request (one questId, 6 view events).
    expect(new Set(first.map((event) => event.questId)).size).toBe(1);
    expect(first.every((event) => event.eventType === "view")).toBe(true);

    expect(takeNewQuestTaskImpressions(rows, "guest")).toHaveLength(0);
    expect(captured).toHaveLength(6);

    resetAnalyticsSessionId();
    expect(getOrCreateSessionId()).toMatch(/^s_/);
    const again = takeNewQuestTaskImpressions(rows, "guest");
    expect(again).toHaveLength(6);
    expect(captured).toHaveLength(12);
  });

  it("impressions > consent denied still returns first-party view batch", async () => {
    await writeGranularConsent(
      { product_analytics: false },
      { skipRemote: true },
    );
    const track = vi.fn();
    registerAnalyticsAdapter({ name: "PH", track });

    const batch = takeNewQuestTaskImpressions(
      [
        row({ questId: "q1", taskKey: "a" }),
        row({ questId: "q1", taskKey: "b" }),
      ],
      "guest",
    );
    expect(track).not.toHaveBeenCalled();
    expect(batch).toHaveLength(2);
  });

  it("quest_started > fires once per quest_id per session", () => {
    const captured: Array<Record<string, unknown>> = [];
    registerAnalyticsAdapter({
      name: "PH",
      track: (event, props) => {
        if (event === "quest_started") captured.push(props);
      },
    });

    expect(
      takeQuestStartedOnce("quest-a", "quest_tasks", "guest"),
    ).not.toBeNull();
    expect(takeQuestStartedOnce("quest-a", "quest_tasks", "guest")).toBeNull();
    expect(
      takeQuestStartedOnce("quest-b", "quest_tasks", "guest"),
    ).not.toBeNull();
    expect(captured).toHaveLength(2);
    expect(captured[0]?.quest_id).toBe("quest-a");
  });

  it("leaderboard_viewed > carries banded user_rank_band, never ordinal", () => {
    const captured: Array<Record<string, unknown>> = [];
    registerAnalyticsAdapter({
      name: "PH",
      track: (event, props) => {
        if (event === "leaderboard_viewed") captured.push(props);
      },
    });

    const payload = takeLeaderboardViewedOnce(
      "2026-07-01/2026-07-31",
      "12th",
      "authenticated",
    );
    expect(payload?.user_rank_band).toBe("11-50");
    expect(captured[0]?.user_rank_band).toBe("11-50");
    expect(String(captured[0]?.user_rank_band)).not.toMatch(/th$/);

    expect(
      takeLeaderboardViewedOnce("2026-07-01/2026-07-31", "1st", "guest"),
    ).toBeNull();
  });

  it("product_analytics denied > adapter track never called, first-party click still posts", async () => {
    await writeGranularConsent(
      { product_analytics: false },
      { skipRemote: true },
    );
    const track = vi.fn();
    registerAnalyticsAdapter({ name: "PH", track });
    recordQuestTaskActivity.mockClear();

    fireQuestTaskClicked(
      row({ questId: "507f1f77bcf86cd799439011", taskKey: "brand" }),
      0,
      "quest_tasks",
      "guest",
      requestIdentity,
    );

    expect(track).not.toHaveBeenCalled();
    expect(recordQuestTaskActivity).toHaveBeenCalledWith(
      expect.objectContaining({
        questId: "507f1f77bcf86cd799439011",
        requestIdentity,
        events: [
          expect.objectContaining({
            eventType: "click",
            taskKey: "brand",
            taskIndex: 0,
          }),
        ],
      }),
    );
  });

  it("fireQuestTaskClicked > rejecting first-party client does not throw", async () => {
    recordQuestTaskActivity.mockRejectedValueOnce(new Error("offline"));
    expect(() =>
      fireQuestTaskClicked(
        row({ questId: "507f1f77bcf86cd799439011", taskKey: "brand" }),
        1,
        "quest_tasks",
        "guest",
        requestIdentity,
      ),
    ).not.toThrow();
  });

  it("fireQuestTaskClicked > missing initiating identity skips the private write", () => {
    recordQuestTaskActivity.mockClear();

    fireQuestTaskClicked(
      row({ questId: "507f1f77bcf86cd799439011", taskKey: "brand" }),
      0,
      "quest_tasks",
      "guest",
      null,
    );

    expect(recordQuestTaskActivity).not.toHaveBeenCalled();
  });
});
