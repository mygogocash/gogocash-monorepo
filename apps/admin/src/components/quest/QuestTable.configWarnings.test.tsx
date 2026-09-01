// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ResponseQuestDate } from "@/types/quest";

/**
 * GGQ September 2026 went live holding zero tasks and nothing on the page said
 * so. The customer app filled its screen from qualifying brands, the admin task
 * count read 0 beside an effective count of 7, and the quest looked healthy
 * from every angle for hours.
 *
 * The API now computes that state (`config_warnings`, one entry per problem an
 * operator must act on) but a value the admin never renders is not a warning.
 * These tests pin the rendering, which is the only half an operator can see.
 */
const questQueries = vi.hoisted(() => ({
  fetchAdminQuests: vi.fn(),
  fetchQuestManagementCapabilities: vi.fn(),
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({ role: "super_admin", can: () => true }),
}));

vi.mock("@/lib/api/adminModulesApi", () => ({
  getMembershipTiers: vi.fn().mockResolvedValue([]),
}));

vi.mock("@/components/form/date-picker", () => ({ default: () => null }));

vi.mock("next-auth/react", () => ({
  useSession: () => ({ data: { user: {} }, status: "authenticated" }),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/quest",
}));

vi.mock("@/lib/query/questQueries", () => ({
  fetchAdminQuests: questQueries.fetchAdminQuests,
  fetchQuestManagementCapabilities:
    questQueries.fetchQuestManagementCapabilities,
  questListQueryKey: ["quest", "list"],
  questManagementCapabilitiesQueryKey: ["quest", "management-capabilities"],
  fetchQuestEffectiveTasks: vi.fn(),
  fetchQuestLeaderboard: vi.fn(),
  fetchQuestTaskDeeplinkSummary: vi.fn(),
  fetchQuestTaskInsights: vi.fn(),
  createQuestRevision: vi.fn(),
  publishQuestRevision: vi.fn(),
  saveQuestCampaign: vi.fn(),
  saveQuestRewards: vi.fn(),
  saveQuestTasks: vi.fn(),
  questLeaderboardQueryKey: (id: string) => ["quest", id, "leaderboard"],
  questEffectiveTasksQueryKey: (id: string) => ["quest", id, "effective-tasks"],
  questTaskDeeplinkSummaryQueryKey: (id: string) => [
    "quest",
    id,
    "task-deeplinks",
  ],
  questTaskInsightsQueryKey: (id: string) => ["quest", id, "task-insights"],
}));

vi.mock("@/lib/query/offersQueries", () => ({
  fetchOffersList: vi.fn().mockResolvedValue({ data: [] }),
  offersListQueryKey: () => ["offers", "list", "quest-config-warnings"],
}));

import QuestTable from "./QuestTable";

const NO_TASKS =
  "This quest is live with no tasks. Customers are seeing an automatic brand list instead of yours. Add tasks now.";
const NO_PRIZES =
  "This quest is live with no prizes. Members are earning points with nothing to win. Add a prize now.";

const liveQuest = (
  overrides: Partial<ResponseQuestDate> = {},
): ResponseQuestDate =>
  ({
    _id: "quest-1",
    name: "GGQ September 2026",
    start_date: "2026-08-31T17:01:00.000Z",
    end_date: "2026-09-30T16:59:00.000Z",
    status: "open",
    tasks: [],
    rewards: [],
    ...overrides,
  }) as unknown as ResponseQuestDate;

function renderEditor(quest: ResponseQuestDate) {
  questQueries.fetchAdminQuests.mockResolvedValue([quest]);
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <QuestTable view="edit" questId={quest._id} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  questQueries.fetchAdminQuests.mockReset();
  questQueries.fetchQuestManagementCapabilities.mockReset().mockResolvedValue({
    revision_workflow_enabled: false,
    direct_create_enabled: true,
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("QuestTable config warnings", () => {
  it("given a live quest with no tasks > then the operator is told what customers see", async () => {
    renderEditor(
      liveQuest({
        config_warnings: [
          { code: "QUEST_LIVE_WITHOUT_TASKS", message: NO_TASKS },
        ],
      }),
    );

    expect(await screen.findByText(NO_TASKS)).toBeTruthy();
    // The same heading the negative tests assert is absent, so the two halves
    // of the contract are pinned against each other rather than in isolation.
    expect(screen.getByText(/This live quest needs attention/i)).toBeTruthy();
  });

  it("given two warnings > then both are shown rather than only the first", async () => {
    renderEditor(
      liveQuest({
        config_warnings: [
          { code: "QUEST_LIVE_WITHOUT_TASKS", message: NO_TASKS },
          { code: "QUEST_LIVE_WITHOUT_REWARDS", message: NO_PRIZES },
        ],
      }),
    );

    expect(await screen.findByText(NO_TASKS)).toBeTruthy();
    expect(screen.getByText(NO_PRIZES)).toBeTruthy();
  });

  it("given a healthy quest > then no warning strip is rendered at all", async () => {
    renderEditor(liveQuest({ config_warnings: [] }));

    expect(
      await screen.findByRole("link", { name: /Back to quest list/i }),
    ).toBeTruthy();
    // Scoped to this strip's own heading: the editor already carries other
    // role="status" text, so a bare role query would pass for the wrong reason.
    expect(screen.queryByText(/This live quest needs attention/i)).toBeNull();
  });

  /**
   * An older API simply omits the field. Reading it as "no warnings" is the
   * only safe default: inventing one would put a red box on every quest.
   */
  it("given a server that does not send the field > then nothing is rendered", async () => {
    renderEditor(liveQuest());

    expect(
      await screen.findByRole("link", { name: /Back to quest list/i }),
    ).toBeTruthy();
    // Scoped to this strip's own heading: the editor already carries other
    // role="status" text, so a bare role query would pass for the wrong reason.
    expect(screen.queryByText(/This live quest needs attention/i)).toBeNull();
  });
});
