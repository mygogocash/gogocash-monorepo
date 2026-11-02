// @vitest-environment happy-dom
/**
 * Quest tasks redesign (#4250): boards 1A–1D plus viewer permission.
 */
import React from "react";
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

const api = vi.hoisted(() => ({
  fetchAdminQuests: vi.fn(),
  fetchQuestEffectiveTasks: vi.fn(),
  fetchQuestTaskDeeplinkSummary: vi.fn(),
  fetchQuestTaskInsights: vi.fn(),
  saveQuestTasks: vi.fn(),
}));

const perms = vi.hoisted(() => ({
  manage: true,
}));

vi.mock("@/lib/query/questQueries", async () => {
  const actual = await vi.importActual<
    typeof import("@/lib/query/questQueries")
  >("@/lib/query/questQueries");
  return {
    ...actual,
    fetchAdminQuests: api.fetchAdminQuests,
    fetchQuestEffectiveTasks: api.fetchQuestEffectiveTasks,
    fetchQuestTaskDeeplinkSummary: api.fetchQuestTaskDeeplinkSummary,
    fetchQuestTaskInsights: api.fetchQuestTaskInsights,
    saveQuestTasks: api.saveQuestTasks,
  };
});

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    can: (permission: string) =>
      permission === "quest:manage" ? perms.manage : true,
    canMutateGlobal: true,
    apiRole: perms.manage ? "super_admin" : "viewer",
    role: perms.manage ? "super_admin" : "viewer",
  }),
}));

vi.mock("next-auth/react", () => ({
  useSession: () => ({
    data: {
      user: {
        email: perms.manage ? "admin@gogocash.co" : "analyst@gogocash.co",
        role: perms.manage ? "super_admin" : "viewer",
      },
    },
  }),
}));

import QuestTasksPage from "./QuestTasksPage";
import {
  FIXTURE_DEEPLINK_SHOPEE,
  FIXTURE_DEEPLINK_STALE,
  FIXTURE_INSIGHT_SHOPEE,
  FIXTURE_NOW_MS,
  FIXTURE_QUEST,
} from "./questTasksFixtures";

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <QuestTasksPage />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  perms.manage = true;
  vi.spyOn(Date, "now").mockReturnValue(FIXTURE_NOW_MS);
  api.fetchAdminQuests.mockResolvedValue([FIXTURE_QUEST]);
  api.fetchQuestEffectiveTasks.mockResolvedValue({
    contract_version: 1,
    quest_id: FIXTURE_QUEST._id,
    config_revision: 3,
    catalog_source: "stored",
    stored_task_count: 5,
    effective_task_count: 5,
    capabilities: {
      can_edit_campaign_economics: true,
      can_edit_task_economics: true,
      can_edit_rewards: true,
      can_edit_presentation: true,
      can_create_revision: true,
      freeze_reason: null,
    },
    revision_workflow: {
      workflow_enabled: true,
      task_v2_enabled: true,
      publish_ready: false,
      can_create_revision: true,
      can_publish: false,
      blockers: [],
    },
    tasks: [],
  });
  api.fetchQuestTaskDeeplinkSummary.mockResolvedValue({
    data: [FIXTURE_DEEPLINK_SHOPEE, FIXTURE_DEEPLINK_STALE],
  });
  api.fetchQuestTaskInsights.mockResolvedValue({
    tasks: [FIXTURE_INSIGHT_SHOPEE],
    totals: {
      clicks: 40,
      clickPeople: 18,
      clickPeopleAuthed: 15,
      views: 100,
      viewPeople: 60,
      clickThroughRatePct: 40,
    },
  });
  api.saveQuestTasks.mockResolvedValue(FIXTURE_QUEST);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe("QuestTasksPage: drawn states (#4250)", () => {
  it("1A Quest tasks", async () => {
    renderPage();
    expect(await screen.findByLabelText("Quest")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Quest tasks" })).toBeTruthy();
    expect(screen.getByText(/times a member can earn each task/i)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add a task" })).toBeTruthy();
    expect(await screen.findByText(/Shop at Shopee/i)).toBeTruthy();
    expect(screen.getByText(/Sponsor/i)).toBeTruthy();
    // Lazada fixture is stale (>3 Bangkok days); Shopee is fresh.
    expect(screen.getAllByText(/No taps yet/i).length).toBe(1);
    expect(screen.getByText(/brands earning points/i)).toBeTruthy();
  });

  it("1B A task on edit mode", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText(/Shop at Shopee/i);
    await user.click(screen.getByText(/Shop at Shopee/i));
    expect(await screen.findByLabelText("Task kind")).toBeTruthy();
    expect(screen.getByLabelText("Points")).toBeTruthy();
    expect(screen.getByLabelText("Team notes")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save task" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Remove task" })).toBeTruthy();
  });

  it("1C Remove a task", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText(/Shop at Shopee/i);
    await user.click(screen.getByText(/Shop at Shopee/i));
    await user.click(screen.getByRole("button", { name: "Remove task" }));
    const dialog = await screen.findByRole("dialog", {
      name: "Remove this task?",
    });
    expect(
      within(dialog).getByText(/Points members already earned stay/i),
    ).toBeTruthy();
  });

  it("1D Could not load", async () => {
    api.fetchAdminQuests.mockRejectedValue({
      response: { data: { message: "Quest service unavailable" } },
    });
    renderPage();
    expect(await screen.findByText(/Could not load quests/i)).toBeTruthy();
    expect(screen.getByText(/Quest service unavailable/i)).toBeTruthy();
    expect(screen.getByRole("button", { name: /Try again/i })).toBeTruthy();
  });

  it("viewer analyst@gogocash.co sees no edit or decision control", async () => {
    perms.manage = false;
    renderPage();
    await screen.findByText(/Shop at Shopee/i);
    expect(screen.queryByRole("button", { name: "Add a task" })).toBeNull();
    await userEvent.setup().click(screen.getByText(/Shop at Shopee/i));
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: "Save task" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Remove task" })).toBeNull();
    });
  });
});
