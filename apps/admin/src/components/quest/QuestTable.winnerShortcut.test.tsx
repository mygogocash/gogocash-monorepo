// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ResponseQuestDate } from "@/types/quest";

/**
 * The quest list's shortcut to the winner list.
 *
 * The list is where an operator stands when the question is "which round am I
 * announcing this week", and the edit page cannot answer that — it only ever
 * shows one round. So the Actions column carries the same gate the editor
 * does: one glance down the column says which rounds are ready and which are
 * still taking late approvals.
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
  offersListQueryKey: () => ["offers", "list", "quest-winner-shortcut"],
}));

import QuestTable from "./QuestTable";

const quest = (
  over: Partial<ResponseQuestDate> & { _id: string; name: string },
): ResponseQuestDate =>
  ({
    start_date: "2026-08-01T00:00:00.000Z",
    end_date: "2026-08-31T00:00:00.000Z",
    status: "close",
    banner_en: "",
    banner_th: "",
    sub_banner_en: "",
    sub_banner_th: "",
    tasks: [],
    rewards: [],
    ...over,
  }) as unknown as ResponseQuestDate;

/*
 * Dates are relative to the moment the test runs rather than pinned to the
 * calendar. A fixture that says "August 2026" is settling only during one week
 * of real time; these two stay in their states forever.
 */
const daysAgo = (n: number) =>
  new Date(Date.now() - n * 86_400_000).toISOString();

/** Ended yesterday, so it is inside its seven settling days. */
const settling = quest({
  _id: "quest-settling",
  name: "GGQ August 2026",
  start_date: daysAgo(32),
  end_date: daysAgo(1),
  reward_distribution_delay_days: 7,
});

/** Ended long enough ago that nothing can still arrive. */
const final = quest({
  _id: "quest-final",
  name: "GGQ July 2026",
  start_date: daysAgo(90),
  end_date: daysAgo(60),
  reward_distribution_delay_days: 7,
});

const rowFor = async (name: string) => {
  const cell = await screen.findByText(name);
  const row = cell.closest("tr");
  if (!row) throw new Error(`no row for ${name}`);
  return within(row);
};

function renderList() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <QuestTable view="list" />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_QUEST_STEPPER_ENABLED", "true");
  questQueries.fetchAdminQuests
    .mockReset()
    .mockResolvedValue([settling, final]);
  questQueries.fetchQuestManagementCapabilities.mockReset().mockResolvedValue({
    revision_workflow_enabled: false,
    direct_create_enabled: true,
  });
  questQueries.fetchQuestEffectiveTasks.mockReset().mockResolvedValue(null);
  questQueries.fetchQuestLeaderboard.mockReset().mockResolvedValue(null);
});

afterEach(() => {
  cleanup();

  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe("Quest list winner shortcut", () => {
  /*
   * The menu is portalled to <body>, so it is deliberately NOT inside the row:
   * the quest list sits in a horizontal scroll container, and a box that
   * scrolls on one axis clips the other. Opening is scoped to the row; reading
   * the menu is not.
   */
  const openActions = async (name: string) => {
    const row = await rowFor(name);
    await userEvent.click(row.getByRole("button", { name: /actions/i }));
  };

  it("given a row > then the destinations sit behind one Actions button", async () => {
    renderList();

    const row = await rowFor("GGQ July 2026");
    expect(row.getByRole("button", { name: /actions/i })).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: /^Edit$/i })).toBeNull();
  });

  it("given the menu is open > then it offers Edit and Winners", async () => {
    renderList();

    await openActions("GGQ July 2026");
    expect(screen.getByRole("menuitem", { name: /^Edit$/i })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: /winners/i })).toBeTruthy();
  });

  it("given the menu is open > then Winners lands on that round's winner list", async () => {
    renderList();

    await openActions("GGQ July 2026");
    expect(
      screen.getByRole("menuitem", { name: /winners/i }).getAttribute("href"),
    ).toBe("/quest/quest-final/edit?panel=winners");
  });

  it("given the menu is open > then Edit still goes to the editor", async () => {
    // The menu adds a destination; it must not take one away.
    renderList();

    await openActions("GGQ July 2026");
    expect(
      screen.getByRole("menuitem", { name: /^Edit$/i }).getAttribute("href"),
    ).toBe("/quest/quest-final/edit");
  });

  it("given a settled round > then the menu item reads as ready", async () => {
    // On the item, not in a tooltip: a hover-only answer is no answer on a
    // touch screen, and this is the whole reason to open the menu.
    renderList();

    await openActions("GGQ July 2026");
    expect(
      screen.getByRole("menuitem", { name: /winners/i }).textContent,
    ).toMatch(/final/i);
  });

  it("given a round still settling > then the menu item says so", async () => {
    renderList();

    await openActions("GGQ August 2026");
    expect(
      screen.getByRole("menuitem", { name: /winners/i }).textContent,
    ).toMatch(/locked/i);
  });

  it("given the menu is shut > then its destinations are not on the page", async () => {
    renderList();

    await rowFor("GGQ July 2026");
    expect(screen.queryByRole("menuitem", { name: /winners/i })).toBeNull();
  });
});
