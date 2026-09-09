// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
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
  distributeQuestRank: vi.fn(),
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
const NO_SCORING =
  "This quest is live without tracked-pending scoring. Customers see an empty leaderboard because pending shops do not count yet. Turn on tracked-pending scoring for this month.";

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

/**
 * Each warning now lives in the STEP IT IS ABOUT, not in one combined box at
 * the top. The operator's reason: a prize problem announced above the General
 * fields is a problem announced in the wrong room — they read it, then have to
 * work out which step to go and fix.
 *
 * The signal is not lost from elsewhere: the step rail already turns the
 * Rewards and Tasks steps amber, so the combined box was repeating what the
 * rail says while burying WHERE to act.
 */
async function openStep(name: RegExp) {
  const step = await screen.findByRole("button", { name });
  fireEvent.click(step);
}

describe("QuestTable config warnings", () => {
  it("given a live quest with no tasks > then the warning is inside the Tasks step", async () => {
    renderEditor(
      liveQuest({
        config_warnings: [
          { code: "QUEST_LIVE_WITHOUT_TASKS", message: NO_TASKS },
        ],
      }),
    );

    await openStep(/Step 3, Tasks/i);
    const panel = document.getElementById("quest-detail-panel-tasks");
    expect(panel).toBeTruthy();
    expect(panel?.textContent).toContain(NO_TASKS);
  });

  it("given a live quest without tracked-pending scoring > then the warning is inside the Winners screen", async () => {
    renderEditor(
      liveQuest({
        config_warnings: [
          {
            code: "QUEST_LIVE_WITHOUT_PROVISIONAL_SCORING",
            message: NO_SCORING,
          },
        ],
      }),
    );

    const leaderboard = await screen.findByRole("button", {
      name: /Winners/,
    });
    fireEvent.click(leaderboard);
    const panel = document.getElementById("quest-detail-panel-leaderboard");
    expect(panel).toBeTruthy();
    expect(panel?.textContent).toContain(NO_SCORING);
  });

  it("given a live quest with no prizes > then the warning is inside the Rewards step", async () => {
    renderEditor(
      liveQuest({
        config_warnings: [
          { code: "QUEST_LIVE_WITHOUT_REWARDS", message: NO_PRIZES },
        ],
      }),
    );

    await openStep(/Step 2, Rewards/i);
    const panel = document.getElementById("quest-detail-panel-rewards");
    expect(panel).toBeTruthy();
    expect(panel?.textContent).toContain(NO_PRIZES);
  });

  it("given both problems > then neither is announced above the steps", async () => {
    // The combined box is gone. Its job is now done by the rail plus the two
    // in-place warnings, so repeating it here would be a third copy.
    renderEditor(
      liveQuest({
        config_warnings: [
          { code: "QUEST_LIVE_WITHOUT_TASKS", message: NO_TASKS },
          { code: "QUEST_LIVE_WITHOUT_REWARDS", message: NO_PRIZES },
        ],
      }),
    );

    await screen.findByRole("link", { name: /Back to quest list/i });
    expect(screen.queryByText(/This live quest needs attention/i)).toBeNull();
  });

  it("given a healthy quest > then neither step carries a warning", async () => {
    renderEditor(liveQuest({ config_warnings: [] }));

    await openStep(/Step 3, Tasks/i);
    expect(
      document.getElementById("quest-detail-panel-tasks")?.textContent,
    ).not.toContain(NO_TASKS);
  });

  /**
   * An older API simply omits the field. Reading it as "no warnings" is the
   * only safe default: inventing one would put a red box on every quest.
   */
  it("given a server that does not send the field > then nothing is rendered", async () => {
    renderEditor(liveQuest());

    await openStep(/Step 3, Tasks/i);
    expect(
      document.getElementById("quest-detail-panel-tasks")?.textContent,
    ).not.toContain(NO_TASKS);
  });
});
