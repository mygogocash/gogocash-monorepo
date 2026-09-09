// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ResponseQuestDate } from "@/types/quest";

/**
 * Editing an existing quest is not the same job as creating one, and the
 * three-step editor used to treat it as though it were.
 *
 * Create is a guided flow: the operator has nothing yet, so walking them
 * General -> Rewards -> Tasks and committing at the end is right. Editing is
 * errand-shaped — change one date, fix one prize — and the wizard footer put
 * the only save button at the bottom of step 3. Changing a date on step 1 and
 * looking for Save found "Next".
 *
 * These cases pin the split. Create keeps its footer; edit gets a save that is
 * reachable from wherever the operator happens to be standing.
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
  offersListQueryKey: () => ["offers", "list", "quest-edit-actions"],
}));

import QuestTable from "./QuestTable";

/** A finished campaign with no artwork — the state the June 2026 quest is in. */
const endedQuest = {
  _id: "quest-1",
  name: "GGQ June 2026",
  start_date: "2026-06-01T00:00:00.000Z",
  end_date: "2026-06-30T00:00:00.000Z",
  status: "close",
  banner_en: "",
  banner_th: "",
  sub_banner_en: "",
  sub_banner_th: "",
  tasks: [],
  rewards: [],
} as unknown as ResponseQuestDate;

function renderEditor(view: "create" | "edit") {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <QuestTable
        view={view}
        questId={view === "edit" ? endedQuest._id : undefined}
      />
    </QueryClientProvider>,
  );
}

const saveButtons = () =>
  screen.queryAllByRole("button", { name: /save quest changes/i });

const backButton = () => screen.queryByRole("button", { name: /^Go back$/i });
const nextButton = () => screen.queryByRole("button", { name: /^Next$/i });

const STEPS = [
  /Step 1, General/i,
  /Step 2, Rewards/i,
  /Step 3, Tasks/i,
] as const;

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_QUEST_STEPPER_ENABLED", "true");
  questQueries.fetchAdminQuests.mockReset().mockResolvedValue([endedQuest]);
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

describe("Edit quest actions", () => {
  it("given the editor opens on step 1 > then save is already on screen", async () => {
    renderEditor("edit");

    await waitFor(() => expect(saveButtons().length).toBeGreaterThan(0));
  });

  /**
   * One save, in the footer beside the step controls. It briefly also sat in
   * the header action cluster; two of the same button on one screen made the
   * commit point ambiguous, so the footer is the single home.
   */
  it("given the editor opens on step 1 > then exactly one save is offered", async () => {
    renderEditor("edit");

    await waitFor(() => expect(saveButtons()).toHaveLength(1));
  });

  it("given the editor opens on step 1 > then the header carries no save", async () => {
    renderEditor("edit");

    await waitFor(() => expect(saveButtons()).toHaveLength(1));
    const header = screen.getByRole("link", { name: /back to quest list/i })
      .parentElement as HTMLElement;
    expect(
      within(header).queryByRole("button", { name: /save quest changes/i }),
    ).toBeNull();
  });

  it("given the operator moves to step 2 > then save is still on screen", async () => {
    const user = userEvent.setup();
    renderEditor("edit");

    await user.click(
      await screen.findByRole("button", { name: /Step 2, Rewards/i }),
    );

    expect(saveButtons().length).toBeGreaterThan(0);
  });

  /**
   * Every step ends the same way: Go back, Next, Save quest changes. An edit
   * can finish on any step, so the commit sits beside the navigation on all
   * three rather than only under the last one.
   */
  it.each(STEPS.map((step, index) => [index + 1, step] as const))(
    "given step %i > then Go back, Next and Save are all offered",
    async (_stepNumber, stepPattern) => {
      const user = userEvent.setup();
      renderEditor("edit");

      await user.click(
        await screen.findByRole("button", { name: stepPattern }),
      );

      expect(backButton()).toBeTruthy();
      expect(nextButton()).toBeTruthy();
      expect(saveButtons()).toHaveLength(1);
    },
  );

  it("given step 1 > then Go back has nowhere to go and Next does", async () => {
    renderEditor("edit");

    await waitFor(() => expect(saveButtons()).toHaveLength(1));
    expect(backButton()).toBeDisabled();
    expect(nextButton()).not.toBeDisabled();
  });

  it("given the last step > then Next has nowhere to go and Go back does", async () => {
    const user = userEvent.setup();
    renderEditor("edit");

    await user.click(
      await screen.findByRole("button", { name: /Step 3, Tasks/i }),
    );

    expect(nextButton()).toBeDisabled();
    expect(backButton()).not.toBeDisabled();
  });

  /**
   * Removed with the header save. It was the only artwork path that avoided a
   * rewards write, so its absence is worth pinning rather than leaving to be
   * rediscovered.
   */
  it("given an existing quest > then no banner-only save is offered", async () => {
    renderEditor("edit");

    await waitFor(() => expect(saveButtons()).toHaveLength(1));
    expect(
      screen.queryByRole("button", { name: /save banners only/i }),
    ).toBeNull();
  });

  it("given a new quest > then the wizard footer is untouched", async () => {
    renderEditor("create");

    expect(await screen.findByRole("button", { name: /^Next$/i })).toBeTruthy();
    expect(screen.getByText(/Step 1 of 3/i)).toBeTruthy();
  });

  /**
   * Four empty required slots. The step rail exists to surface exactly this
   * before launch rather than at payout, so it may not report artwork it has
   * not checked.
   */
  it("given an existing quest with no artwork saved > then step 1 needs attention", async () => {
    renderEditor("edit");

    expect(
      await screen.findByRole("button", {
        name: /Step 1, General, needs attention/i,
      }),
    ).toBeTruthy();
  });

  it("given a finished quest > then it is not told to choose a later start", async () => {
    renderEditor("edit");

    await waitFor(() => expect(saveButtons().length).toBeGreaterThan(0));
    expect(screen.queryByText(/choose a later start/i)).toBeNull();
  });
});
