// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ResponseQuestDate } from "@/types/quest";

/**
 * The revision workflow is the optional route: prepare next month's economics
 * in an isolated draft, publish it later. Direct create is the default and now
 * carries the same guards, so the operator asked for this panel to stop taking
 * up the editor.
 *
 * It is HIDDEN rather than deleted, and hidden by the SERVER's own readiness
 * flag rather than a hardcoded false. Two reasons:
 *   - a draft that already exists must still be publishable, or turning the
 *     panel off would strand it with no way to finish it;
 *   - if the rollout gate is ever switched back on, the panel returns without
 *     a code change.
 */
const questQueries = vi.hoisted(() => ({
  fetchAdminQuests: vi.fn(),
  fetchQuestManagementCapabilities: vi.fn(),
  fetchQuestEffectiveTasks: vi.fn(),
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
  fetchQuestEffectiveTasks: questQueries.fetchQuestEffectiveTasks,
  questListQueryKey: ["quest", "list"],
  questManagementCapabilitiesQueryKey: ["quest", "management-capabilities"],
  fetchQuestLeaderboard: vi.fn().mockResolvedValue({ data: [] }),
  distributeQuestRank: vi.fn(),
  fetchQuestTaskDeeplinkSummary: vi.fn().mockResolvedValue({ data: [] }),
  fetchQuestTaskInsights: vi.fn().mockResolvedValue({ tasks: [], totals: {} }),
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
  offersListQueryKey: () => ["offers", "list", "quest-revision-visibility"],
}));

import QuestTable from "./QuestTable";

const HEADING = /Quest revision workflow/i;

const quest = (overrides: Partial<ResponseQuestDate> = {}) =>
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

const catalog = (workflowEnabled: boolean) => ({
  contract_version: 1 as const,
  quest_id: "quest-1",
  config_revision: 0,
  catalog_source: "canonical" as const,
  stored_task_count: 0,
  effective_task_count: 0,
  capabilities: {
    can_edit_campaign_economics: true,
    can_edit_task_economics: true,
    can_edit_task_economics_live: true,
    can_edit_rewards: true,
    can_edit_rewards_live: true,
    can_edit_presentation: true,
    can_create_revision: workflowEnabled,
    freeze_reason: null,
  },
  revision_workflow: {
    workflow_enabled: workflowEnabled,
    task_v2_enabled: workflowEnabled,
    publish_ready: workflowEnabled,
    can_create_revision: workflowEnabled,
    can_publish: false,
    blockers: [],
  },
  tasks: [],
});

function renderEditor(
  selected: ResponseQuestDate,
  workflowEnabled: boolean,
): void {
  questQueries.fetchAdminQuests.mockResolvedValue([selected]);
  questQueries.fetchQuestEffectiveTasks.mockResolvedValue(
    catalog(workflowEnabled),
  );
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <QuestTable view="edit" questId={selected._id} />
    </QueryClientProvider>,
  );
}

/** The editor is on screen, so a missing heading means hidden, not still loading. */
async function waitForEditor() {
  expect(
    await screen.findByRole("link", { name: /Back to quest list/i }),
  ).toBeTruthy();
}

beforeEach(() => {
  questQueries.fetchAdminQuests.mockReset();
  questQueries.fetchQuestEffectiveTasks.mockReset();
  questQueries.fetchQuestManagementCapabilities.mockReset().mockResolvedValue({
    revision_workflow_enabled: false,
    direct_create_enabled: true,
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("QuestTable revision workflow visibility", () => {
  it("given the server has the workflow switched off > then the panel is not on the page", async () => {
    renderEditor(quest(), false);
    await waitForEditor();
    await waitFor(() =>
      expect(questQueries.fetchQuestEffectiveTasks).toHaveBeenCalled(),
    );

    expect(screen.queryByText(HEADING)).toBeNull();
  });

  it("given the server has it switched on > then the panel is still offered", async () => {
    renderEditor(quest(), true);
    await waitForEditor();

    expect(await screen.findByText(HEADING)).toBeTruthy();
  });

  /**
   * A draft created before the panel was hidden would otherwise have no
   * publish control anywhere in the admin — hidden would become stranded.
   */
  it("given an existing revision draft > then the panel stays even with the workflow off", async () => {
    renderEditor(quest({ publication_status: "draft" }), false);
    await waitForEditor();

    expect(await screen.findByText(HEADING)).toBeTruthy();
  });
});
