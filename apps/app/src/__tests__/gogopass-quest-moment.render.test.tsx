import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { GoGoPassUpsellAudience } from "@mobile/billing/upsell/gogoPassUpsellModel";
import type { QuestTaskRow } from "@mobile/quest/questTaskMapper";

/*
 * Slice B4 on the real Quest task list: behind EXPO_PUBLIC_ENABLE_GOGOPASS_UPSELL
 * a member's completed task shows the bonus the server actually awarded, and a
 * prospect sees one row under a completed task stating what that exact award
 * would have added. With the flag off the list is unchanged.
 */

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

vi.mock("expo-constants", () => ({
  default: {
    expoConfig: {
      version: "1.0.0",
      ios: { buildNumber: "1" },
      android: { versionCode: 1 },
    },
  },
}));

vi.mock("@mobile/api/questTaskAnalytics", () => ({
  recordQuestTaskActivity: vi.fn().mockResolvedValue(true),
}));

const audience = vi.hoisted(() => ({
  current: { kind: "hidden" } as GoGoPassUpsellAudience,
}));
const tasks = vi.hoisted(() => ({
  catalog: [] as unknown[],
  progress: [] as unknown[],
}));

vi.mock("@mobile/billing/upsell/useGoGoPassUpsellAudience", async () => {
  const actual = await vi.importActual<
    typeof import("@mobile/billing/upsell/useGoGoPassUpsellAudience")
  >("@mobile/billing/upsell/useGoGoPassUpsellAudience");
  return { ...actual, useGoGoPassUpsellAudience: () => audience.current };
});

vi.mock("@mobile/quest/questTaskResource", async () => {
  const actual = await vi.importActual<typeof import("@mobile/quest/questTaskResource")>(
    "@mobile/quest/questTaskResource",
  );
  const ready = (rows: unknown[]) => ({ error: null, retry: vi.fn(), rows, status: "ready" });
  return {
    ...actual,
    useQuestTaskCatalog: () => ({
      ...ready(tasks.catalog),
      catalogSource: "canonical",
      configRevision: 0,
      questId: "quest",
    }),
    useQuestTaskRows: () => ready(tasks.progress),
  };
});

import { setGoGoPassUpsellCapStoreForTests } from "@mobile/billing/upsell/gogoPassUpsellCap";
import { CustomerQuestScreen } from "@mobile/screens/CustomerQuestScreen";

const POLICY = { questBoostPercent: 20, waiverCapSatang: 2_000, waiversPerMonth: 2 };
const FLAG = "EXPO_PUBLIC_ENABLE_GOGOPASS_UPSELL";
const originalFlag = process.env[FLAG];
const PROSPECT_ROW =
  "Members get +20% on eligible Quests. This one would have added +30 points.";

function spendRow(overrides: Partial<QuestTaskRow>): QuestTaskRow {
  return {
    current: 0,
    icon: "orbit",
    key: "quest:spend",
    points: "+150 Points",
    pointsValue: 150,
    progressLabel: "",
    questId: "quest",
    state: "not_started",
    stateLabel: "",
    target: 150000,
    taskKey: "spend",
    taskType: "spend_target",
    title: "Spend target task",
    unit: "thb_minor",
    ...overrides,
  };
}

function useProgress(activeAwardedPoints: number) {
  tasks.catalog = [spendRow({})];
  tasks.progress = [
    spendRow({
      activeAwardedPoints,
      current: 150000,
      progressLabel: "THB 1,500 / THB 1,500",
      state: "completed",
      stateLabel: "Completed",
    }),
  ];
}

function renderTasks() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(CustomerQuestScreen),
    ),
  );
  fireEvent.click(screen.getByText("Task"));
}

beforeEach(() => {
  // The base GoGoPass flag fails closed (brief section 9); these tests switch
  // only the upsell flag.
  vi.stubEnv("EXPO_PUBLIC_ENABLE_GOGOPASS", "1");
  audience.current = { kind: "hidden" };
  const values = new Map<string, string>();
  setGoGoPassUpsellCapStoreForTests({
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value);
    },
  });
});

afterEach(() => {
  cleanup();
  setGoGoPassUpsellCapStoreForTests(null);
  if (originalFlag === undefined) delete process.env[FLAG];
  else process.env[FLAG] = originalFlag;
  vi.unstubAllEnvs();
});

describe("Quest award GoGoPass moment", () => {
  it("flag off: the task list is unchanged", async () => {
    delete process.env[FLAG];
    audience.current = { kind: "member", periodType: "normal", policy: POLICY };
    useProgress(180);
    renderTasks();
    expect(screen.getByText("Spend target task")).toBeTruthy();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByText(/GoGoPass/)).toBeNull();
  });

  it("member: shows the bonus the server awarded on this task", () => {
    process.env[FLAG] = "1";
    audience.current = { kind: "member", periodType: "normal", policy: POLICY };
    useProgress(180);
    renderTasks();
    expect(screen.getByText("+30 GoGoPass bonus")).toBeTruthy();
    expect(screen.queryByText(PROSPECT_ROW)).toBeNull();
  });

  it("prospect: one row under the completed task with this award's real boost", async () => {
    process.env[FLAG] = "1";
    audience.current = { kind: "prospect", policy: POLICY };
    useProgress(150);
    renderTasks();
    expect(await screen.findByText(PROSPECT_ROW)).toBeTruthy();
    expect(screen.queryByText(/GoGoPass bonus/)).toBeNull();
  });
});
