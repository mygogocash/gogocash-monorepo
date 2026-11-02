// @vitest-environment happy-dom
/**
 * Quest home redesign (#4247): one render test per drawn state 1A–1E.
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
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  fetchAdminQuests: vi.fn(),
  fetchQuestLeaderboard: vi.fn(),
  getQuestLiveScoring: vi.fn(),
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
    fetchQuestLeaderboard: api.fetchQuestLeaderboard,
  };
});

vi.mock("@/lib/api/adminV2SharedApi", async () => {
  const actual = await vi.importActual<
    typeof import("@/lib/api/adminV2SharedApi")
  >("@/lib/api/adminV2SharedApi");
  return {
    ...actual,
    getQuestLiveScoring: api.getQuestLiveScoring,
  };
});

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    can: (permission: string) =>
      permission === "quest:manage" ? perms.manage : true,
    canMutateGlobal: true,
    apiRole: "approver",
    role: "admin",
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

import QuestHomePage from "./QuestHomePage";
import {
  FIXTURE_LEADERBOARD,
  FIXTURE_LIVE_OFF,
  FIXTURE_LIVE_ON,
  FIXTURE_NOVEMBER,
  FIXTURE_NOW_FROM_25TH_MS,
  FIXTURE_NOW_MS,
  FIXTURE_OCTOBER,
} from "./questHomeFixtures";

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <QuestHomePage />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  perms.manage = true;
  vi.spyOn(Date, "now").mockReturnValue(FIXTURE_NOW_MS);
  api.fetchAdminQuests.mockResolvedValue([FIXTURE_OCTOBER, FIXTURE_NOVEMBER]);
  api.fetchQuestLeaderboard.mockResolvedValue(FIXTURE_LEADERBOARD);
  api.getQuestLiveScoring.mockResolvedValue(FIXTURE_LIVE_ON);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe("QuestHomePage: drawn states", () => {
  it("1A Quest home", async () => {
    renderPage();
    await waitFor(() => {
      expect(screen.getByText("Members with points")).toBeTruthy();
      expect(screen.getByText(/alice/i)).toBeTruthy();
    });
    expect(
      screen.getByRole("heading", { level: 1, name: "Quest home" }),
    ).toBeTruthy();
    expect(screen.getByText("GGC October 2026")).toBeTruthy();
    expect(screen.getByText("Running")).toBeTruthy();
    expect(screen.getByText("Prize pool")).toBeTruthy();
    expect(screen.getByText("3,000.00")).toBeTruthy();
    expect(screen.getByText("Top 5 now")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Edit quest" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open winners" })).toHaveAttribute(
      "href",
      "/quest/q_oct_2026/edit?panel=winners",
    );
    expect(screen.getByText("Other quests running now and next")).toBeTruthy();
  });

  it("1B Next month's quest missing", async () => {
    vi.spyOn(Date, "now").mockReturnValue(FIXTURE_NOW_FROM_25TH_MS);
    api.fetchAdminQuests.mockResolvedValue([FIXTURE_OCTOBER]);
    renderPage();
    await waitFor(() => {
      expect(screen.getByText(/Next month's quest is missing/i)).toBeTruthy();
    });
    expect(
      screen.getByRole("link", { name: "Create November quest" }),
    ).toBeTruthy();
  });

  it("1C Board empty: live scoring is off", async () => {
    api.getQuestLiveScoring.mockResolvedValue(FIXTURE_LIVE_OFF);
    renderPage();
    await waitFor(() => {
      expect(
        screen.getByText(/never switched on for live scoring/i),
      ).toBeTruthy();
    });
    expect(
      screen.getByText("No standings while live scoring is off."),
    ).toBeTruthy();
    // Frames stay at 0.
    expect(screen.getAllByText("0").length).toBeGreaterThanOrEqual(3);
  });

  it("1D No quest this month", async () => {
    api.fetchAdminQuests.mockResolvedValue([FIXTURE_NOVEMBER]);
    renderPage();
    await waitFor(() => {
      expect(screen.getByText("No quest this month")).toBeTruthy();
    });
    expect(screen.getByRole("link", { name: "Open quest list" })).toBeTruthy();
  });

  it("1E Could not load", async () => {
    api.fetchAdminQuests.mockRejectedValue(new Error("boom"));
    renderPage();
    await waitFor(() => {
      expect(screen.getByText(/Could not load quest home/i)).toBeTruthy();
    });
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });
});

describe("QuestHomePage: Top 5 names each member by username (D3, #3667)", () => {
  const [alice, bob, cara] = FIXTURE_LEADERBOARD.data;

  it("given a member with no username > then the user ID alone with Copy user ID, never the email", async () => {
    api.fetchQuestLeaderboard.mockResolvedValue({
      ...FIXTURE_LEADERBOARD,
      data: [alice, { ...bob, username: "" }, { ...cara, username: "   " }],
    });
    renderPage();
    expect(await screen.findByText("1. alice")).toBeTruthy();

    const top5 = screen.getByText("Top 5 now").closest("section");
    if (!top5) throw new Error("no Top 5 section");
    expect(within(top5).getByText("u2").className).toContain("font-ggc-mono");
    expect(within(top5).getByText("u3").className).toContain("font-ggc-mono");
    expect(
      within(top5).getAllByRole("button", { name: "Copy user ID" }),
    ).toHaveLength(2);
    // The email never stands in for the name, and nobody is named "u2" twice.
    expect(top5.textContent).not.toContain("@");
    expect(within(top5).getAllByText("u2")).toHaveLength(1);
    expect(within(top5).queryByText("alice@example.com")).toBeNull();
  });

  it("given a username with spaces around it > then it is shown trimmed", async () => {
    api.fetchQuestLeaderboard.mockResolvedValue({
      ...FIXTURE_LEADERBOARD,
      data: [{ ...alice, username: "  alice  " }],
    });
    renderPage();
    const line = await screen.findByText("1. alice");
    expect(line.textContent).toBe("1. alice");
    expect(screen.queryByRole("button", { name: /^Copy user ID/ })).toBeNull();
  });
});
