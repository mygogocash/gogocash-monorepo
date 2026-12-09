// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ResponseQuestDate } from "@/types/quest";

/**
 * Pinning tests for the classic Quest list & editor summary date formatting
 * (#5774 / #6318): the desktop table cell, mobile list card, and editor summary
 * heading must format `start_date` and `end_date` in Bangkok time
 * (`dd/mm/yyyy HH:mm`, UTC+7) rather than falling back to `formatDate`.
 */
const questQueries = vi.hoisted(() => ({
  fetchAdminQuests: vi.fn(),
  fetchQuestManagementCapabilities: vi.fn(),
  fetchQuestEffectiveTasks: vi.fn(),
  fetchQuestLeaderboard: vi.fn(),
}));

vi.mock("next-auth/react", () => ({
  useSession: () => ({ data: { user: {} }, status: "authenticated" }),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/quest",
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({ role: "super_admin", can: () => true }),
}));

vi.mock("@/lib/api/adminModulesApi", () => ({
  getMembershipTiers: vi.fn().mockResolvedValue([]),
}));

vi.mock("@/components/form/date-picker", () => ({
  default: () => null,
}));

vi.mock("@/lib/query/questQueries", () => ({
  fetchAdminQuests: questQueries.fetchAdminQuests,
  fetchQuestManagementCapabilities:
    questQueries.fetchQuestManagementCapabilities,
  fetchQuestEffectiveTasks: questQueries.fetchQuestEffectiveTasks,
  fetchQuestLeaderboard: questQueries.fetchQuestLeaderboard,
  distributeQuestRank: vi.fn(),
  questListQueryKey: ["quest", "list"],
  questManagementCapabilitiesQueryKey: ["quest", "management-capabilities"],
  fetchQuestTaskDeeplinkSummary: vi.fn().mockResolvedValue(null),
  fetchQuestTaskInsights: vi.fn().mockResolvedValue(null),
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
  offersListQueryKey: () => ["offers", "list", "quest-bangkok-datetime"],
}));

import QuestTable from "./QuestTable";

const EXPECTED_RANGE = "01/10/2026 23:00 - 31/10/2026 23:00";

const octoberQuest = {
  _id: "quest-oct-2026",
  name: "GGC October 2026",
  start_date: "2026-10-01T16:00:00.000Z",
  end_date: "2026-10-31T16:00:00.000Z",
  status: "close",
  banner_en: "",
  banner_th: "",
  sub_banner_en: "",
  sub_banner_th: "",
  tasks: [],
  rewards: [],
} as unknown as ResponseQuestDate;

function renderQuestTable(view: "list" | "edit") {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <QuestTable
        view={view}
        questId={view === "edit" ? octoberQuest._id : undefined}
      />
    </QueryClientProvider>,
  );
}

const originalInnerWidth = window.innerWidth;

function setViewportWidth(width: number) {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    writable: true,
    value: width,
  });
}

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_QUEST_STEPPER_ENABLED", "true");
  setViewportWidth(1280);
  questQueries.fetchAdminQuests.mockReset().mockResolvedValue([octoberQuest]);
  questQueries.fetchQuestManagementCapabilities.mockReset().mockResolvedValue({
    revision_workflow_enabled: false,
    direct_create_enabled: true,
  });
  questQueries.fetchQuestEffectiveTasks.mockReset().mockResolvedValue(null);
  questQueries.fetchQuestLeaderboard.mockReset().mockResolvedValue(null);
});

afterEach(() => {
  cleanup();
  setViewportWidth(originalInnerWidth);
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe("QuestTable Bangkok date-time rendering (#5774)", () => {
  it("renders the desktop quest list cell in Bangkok time (dd/mm/yyyy HH:mm)", async () => {
    setViewportWidth(1280);
    renderQuestTable("list");

    const nameCell = await screen.findByText("GGC October 2026");
    const row = nameCell.closest("tr");
    expect(row).not.toBeNull();
    expect(within(row!).getByText(EXPECTED_RANGE)).toBeTruthy();
  });

  it("renders the mobile quest card schedule in Bangkok time (dd/mm/yyyy HH:mm)", async () => {
    setViewportWidth(375);
    renderQuestTable("list");

    await screen.findByText("GGC October 2026");
    expect(screen.queryByRole("table")).toBeNull();
    expect(await screen.findByText(EXPECTED_RANGE)).toBeTruthy();
  });

  it("renders the editor summary header in Bangkok time (dd/mm/yyyy HH:mm)", async () => {
    renderQuestTable("edit");

    const heading = await screen.findByRole("heading", {
      level: 4,
      name: EXPECTED_RANGE,
    });
    expect(heading).toBeTruthy();
  });
});
