// @vitest-environment happy-dom
/**
 * Quest list redesign (#4248): boards 1A–1C.
 */
import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  fetchAdminQuests: vi.fn(),
  fetchQuestManagementCapabilities: vi.fn(),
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
    fetchQuestManagementCapabilities: api.fetchQuestManagementCapabilities,
  };
});

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    can: (permission: string) =>
      permission === "quest:manage" ? perms.manage : true,
    canMutateGlobal: true,
    apiRole: "super_admin",
    role: "super_admin",
    countrySet: "all",
  }),
}));

vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: React.ComponentProps<"a">) => (
    <a href={String(href)} {...props}>
      {children}
    </a>
  ),
}));

import QuestListPage from "./QuestListPage";
import {
  FIXTURE_ENDED,
  FIXTURE_NOVEMBER,
  FIXTURE_NOW_MS,
  FIXTURE_OCTOBER,
  FIXTURE_SPONSOR,
} from "./questListFixtures";

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <QuestListPage />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  perms.manage = true;
  vi.spyOn(Date, "now").mockReturnValue(FIXTURE_NOW_MS);
  api.fetchAdminQuests.mockResolvedValue([
    FIXTURE_OCTOBER,
    FIXTURE_SPONSOR,
    FIXTURE_NOVEMBER,
    FIXTURE_ENDED,
  ]);
  api.fetchQuestManagementCapabilities.mockResolvedValue({
    revision_workflow_enabled: true,
    direct_create_enabled: true,
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe("QuestListPage: drawn states", () => {
  it("1A Quest list", async () => {
    renderPage();
    await waitFor(() => {
      expect(screen.getByText("GGC October 2026")).toBeTruthy();
    });
    expect(
      screen.getByRole("heading", { level: 1, name: "Quest list" }),
    ).toBeTruthy();
    expect(screen.getByRole("link", { name: "Create quest" })).toBeTruthy();
    expect(screen.getByRole("search", { name: "Search quests" })).toBeTruthy();
    expect(screen.getByText("Partner October")).toBeTruthy();
    expect(screen.getByRole("table", { name: "Quests" })).toBeTruthy();
    expect(
      within(screen.getByRole("table", { name: "Quests" })).getAllByText(
        "Running",
      ).length,
    ).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText("Not final").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText("Prizes sent")).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "Edit GGC October 2026" }),
    ).toHaveAttribute("href", "/quest/q_oct_2026/edit");
    expect(
      screen.getByRole("link", { name: "Winners of GGC October 2026" }),
    ).toHaveAttribute("href", "/quest/q_oct_2026/edit?panel=winners");
  });

  it("1B No quest matches", async () => {
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => {
      expect(screen.getByText("GGC October 2026")).toBeTruthy();
    });
    const search = within(screen.getByRole("search")).getByRole("searchbox");
    await user.clear(search);
    await user.type(search, "zzzz-no-match");
    await waitFor(() => {
      expect(screen.getByText("No quest matches")).toBeTruthy();
    });
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    await waitFor(() => {
      expect(screen.getByText("GGC October 2026")).toBeTruthy();
    });
  });

  it("1C Could not load", async () => {
    api.fetchAdminQuests.mockRejectedValue(new Error("boom"));
    renderPage();
    await waitFor(() => {
      expect(screen.getByText(/Could not load quest list/i)).toBeTruthy();
    });
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });
});
