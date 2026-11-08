// @vitest-environment happy-dom
/**
 * Quest list redesign (#4248): boards 1A–1C.
 */
import React from "react";
import { QueryClientProvider } from "@tanstack/react-query";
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

import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";
import {
  expectOnCardFace,
  stubViewport,
} from "@/redesign/testing/stackedCards";
import { formatDateTimeLine } from "@/redesign/format";
import {
  chooseShow,
  pagerNav,
  pagerRange,
} from "@/redesign/testing/pagerControls";
import { expectTableFit } from "@/redesign/testing/tableFit";

function renderPage() {
  const client = makeTestQueryClient();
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

describe("QuestListPage: on a phone, below 768px (#5707)", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("draws one card per quest with its status, facts and both links, and no table", async () => {
    stubViewport(390);
    renderPage();
    const list = await screen.findByRole("list", { name: "Quests" });
    expect(screen.queryByRole("table")).toBeNull();
    const items = within(list).getAllByRole("listitem");
    expect(items).toHaveLength(4);
    const first = items[0];
    // Only the page's h1 is above the list, so each card is an h2 (#5707
    // review round 1, L3); the heading adds the start, as Runs shows it (L4).
    expect(
      within(first).getByRole("heading", {
        level: 2,
        name: `Quest GGC October 2026, starts ${formatDateTimeLine(FIXTURE_OCTOBER.start_date)}`,
      }),
    ).toBeInTheDocument();
    expect(within(first).getByText("Running").closest("details")).toBeNull();
    // Every fact on the card's face, never under More details (L1).
    expectOnCardFace(first, {
      status: "Running",
      runs: formatDateTimeLine(FIXTURE_OCTOBER.start_date),
      tasks: "2 tasks",
      winners: "Not final",
    });
    const edit = within(first).getByRole("link", {
      name: "Edit GGC October 2026",
    });
    expect(edit).toHaveAttribute("href", "/quest/q_oct_2026/edit");
    expect(edit.closest("details")).toBeNull();
    expect(
      within(first).getByRole("link", { name: "Winners of GGC October 2026" }),
    ).toHaveAttribute("href", "/quest/q_oct_2026/edit?panel=winners");
  });

  it("from 768px it is the table", async () => {
    stubViewport(768);
    renderPage();
    expect(
      await screen.findByRole("table", { name: "Quests" }),
    ).toBeInTheDocument();
  });
});

describe("QuestListPage: Show on page 1 (#5707)", () => {
  it("draws the rows the chosen size says, without pressing Next first", async () => {
    api.fetchAdminQuests.mockResolvedValue(
      Array.from({ length: 60 }, (_, i) => ({
        ...FIXTURE_OCTOBER,
        _id: `q${String(i).padStart(4, "0")}`,
        name: `Quest number ${String(i).padStart(2, "0")}`,
      })),
    );
    renderPage();
    const table = await screen.findByRole("table", { name: "Quests" });
    await within(table).findByText("Quest number 00");
    const bodyRows = () => within(table).getAllByRole("row").length - 1;
    const nav = pagerNav();
    expect(bodyRows()).toBe(25);
    chooseShow(nav, 10);
    expect(pagerRange(nav)).toBe("Showing 1 to 10 of 60 results");
    expect(bodyRows()).toBe(10);
    chooseShow(nav, 50);
    expect(pagerRange(nav)).toBe("Showing 1 to 50 of 60 results");
    expect(bodyRows()).toBe(50);
  });
});

describe("the table fits its frame (#5707 UX review, P1-1 and P2-9)", () => {
  it("pins Quest and its links, and at 1280 it fits with no forced 960px", async () => {
    renderPage();
    expectTableFit(await screen.findByRole("table", { name: "Quests" }), {
      pinStart: "Quest",
      pinEnd: "Actions",
      fitsAt1280: true,
    });
  });
});
