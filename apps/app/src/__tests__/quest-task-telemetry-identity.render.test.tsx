import { renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  recordQuestTaskActivity: vi.fn().mockResolvedValue(true),
  session: null as { _id?: string; access_token?: string } | null,
}));

vi.mock("@mobile/analytics/bus", () => ({
  getOrCreateSessionId: () => "session-1",
  trackClientEvent: vi.fn(),
}));

vi.mock("@mobile/analytics/useLoginState", () => ({
  useLoginState: () => (mocks.session ? "authenticated" : "guest"),
}));

vi.mock("@mobile/api/questTaskAnalytics", () => ({
  recordQuestTaskActivity: mocks.recordQuestTaskActivity,
}));

vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => mocks.session,
}));

vi.mock("@mobile/config/env", () => ({
  getMobileEnv: () => ({ apiUrl: "https://api.test" }),
}));

import {
  resetQuestTelemetryDedupeForTests,
  useQuestTaskImpressions,
} from "@mobile/quest/questTaskTelemetry";
import type { QuestTaskRow } from "@mobile/quest/questTaskMapper";

function row(taskKey: string): QuestTaskRow {
  return {
    current: 0,
    icon: "go",
    key: `quest-a:${taskKey}`,
    points: "+10 Points",
    pointsValue: 10,
    progressLabel: "",
    questId: "quest-a",
    state: "not_started",
    stateLabel: "",
    target: 1,
    taskKey,
    taskType: "brand_purchase",
    title: "Task",
    unit: "purchase",
  };
}

describe("quest task telemetry identity", () => {
  beforeEach(() => {
    resetQuestTelemetryDedupeForTests();
    mocks.recordQuestTaskActivity.mockClear();
    mocks.session = null;
  });

  it("pins impressions and the click call-site identity to account A", async () => {
    mocks.session = { _id: "user-a", access_token: "token-a" };

    const hook = renderHook(() =>
      useQuestTaskImpressions([row("brand")], true),
    );

    expect(hook.result.current).toEqual({
      accessToken: "token-a",
      accountId: "user-a",
    });
    await waitFor(() => {
      expect(mocks.recordQuestTaskActivity).toHaveBeenCalledWith(
        expect.objectContaining({
          questId: "quest-a",
          requestIdentity: {
            accessToken: "token-a",
            accountId: "user-a",
          },
        }),
      );
    });
  });

  it("fails closed for an opaque token with no non-secret account scope", async () => {
    mocks.session = { access_token: "opaque-secret-token" };

    const hook = renderHook(() =>
      useQuestTaskImpressions([row("brand")], true),
    );

    expect(hook.result.current).toBeNull();
    await waitFor(() => {
      expect(mocks.recordQuestTaskActivity).not.toHaveBeenCalled();
    });
  });

  it("records after session hydration instead of losing the view to guest dedupe", async () => {
    const rows = [row("brand")];
    const hook = renderHook(() => useQuestTaskImpressions(rows, true));

    expect(mocks.recordQuestTaskActivity).not.toHaveBeenCalled();

    mocks.session = { _id: "user-a", access_token: "token-a" };
    hook.rerender();

    await waitFor(() => {
      expect(mocks.recordQuestTaskActivity).toHaveBeenCalledWith(
        expect.objectContaining({
          requestIdentity: {
            accessToken: "token-a",
            accountId: "user-a",
          },
        }),
      );
    });
  });
});
