// @vitest-environment happy-dom
/**
 * Quest list redesign (#4248): boards 1A–1C.
 */
import React from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { questListQueryKey } from "@/lib/query/questQueries";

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

vi.mock(
  "next/navigation",
  async () => (await import("../testing/addressHistory")).addressNavigationMock,
);

vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: React.ComponentProps<"a">) => (
    <a href={String(href)} {...props}>
      {children}
    </a>
  ),
}));

import { address, lagAddress, startAt } from "../testing/addressHistory";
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

function renderPage(client = makeTestQueryClient()) {
  return render(
    <QueryClientProvider client={client}>
      <QuestListPage />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  startAt("/quest");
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

describe("Quest list keeps its view in the address (#5707 S13)", () => {
  const sixtyRunning = () =>
    Array.from({ length: 60 }, (_, i) => ({
      ...FIXTURE_OCTOBER,
      _id: `q${String(i).padStart(4, "0")}`,
      name: `Quest number ${String(i).padStart(2, "0")}`,
    }));
  const statusSelect = () => screen.getByRole("combobox", { name: "Status" });
  const kindSelect = () => screen.getByRole("combobox", { name: "Kind" });
  const search = () => screen.getByRole("searchbox", { name: "Search quests" });

  it("a deep link restores Status, Kind, the page and Show", async () => {
    api.fetchAdminQuests.mockResolvedValue(sixtyRunning());
    startAt("/quest?status=running&kind=monthly&page=2&size=10");
    renderPage();
    const table = await screen.findByRole("table", { name: "Quests" });
    await within(table).findByText("Quest number 10");
    expect(statusSelect()).toHaveValue("running");
    expect(kindSelect()).toHaveValue("monthly");
    expect(screen.getByRole("combobox", { name: "Show" })).toHaveValue("10");
    expect(pagerRange(pagerNav())).toBe("Showing 11 to 20 of 60 results");
    expect(address()).toBe("/quest?status=running&kind=monthly&page=2&size=10");
  });

  it("the choices rewrite this entry: Status, Kind, Next and Show, and Show 25 is never written", async () => {
    api.fetchAdminQuests.mockResolvedValue(sixtyRunning());
    renderPage();
    await screen.findByRole("table", { name: "Quests" });
    const before = window.history.length;

    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await waitFor(() => expect(address()).toBe("/quest?page=2"));
    fireEvent.change(statusSelect(), { target: { value: "running" } });
    await waitFor(() => expect(address()).toBe("/quest?status=running"));
    fireEvent.change(kindSelect(), { target: { value: "sponsor" } });
    await waitFor(() =>
      expect(address()).toBe("/quest?status=running&kind=sponsor"),
    );
    fireEvent.change(kindSelect(), { target: { value: "" } });
    await waitFor(() => expect(address()).toBe("/quest?status=running"));
    chooseShow(pagerNav(), 50);
    await waitFor(() =>
      expect(address()).toBe("/quest?status=running&size=50"),
    );
    chooseShow(pagerNav(), 25);
    await waitFor(() => expect(address()).toBe("/quest?status=running"));
    fireEvent.change(statusSelect(), { target: { value: "" } });
    await waitFor(() => expect(address()).toBe("/quest"));
    expect(window.history.length).toBe(before);
  });

  it("shows page 1 of a search before and after the address catches up", async () => {
    api.fetchAdminQuests.mockResolvedValue(
      sixtyRunning().map((quest, index) =>
        index < 35 ? quest : { ...quest, name: `Other quest ${index}` },
      ),
    );
    startAt("/quest?page=6&size=10");
    renderPage();
    const table = await screen.findByRole("table", { name: "Quests" });
    expect(within(table).getByText("Other quest 50")).toBeInTheDocument();
    expect(pagerRange(pagerNav())).toBe("Showing 51 to 60 of 60 results");

    lagAddress();
    fireEvent.change(search(), { target: { value: "Quest number" } });
    // Still verify the settled address if the interim page is wrong.
    expect.soft(pagerRange(pagerNav())).toBe("Showing 1 to 10 of 35 results");
    expect
      .soft(within(table).queryByText("Quest number 00"))
      .toBeInTheDocument();

    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(address()).toBe("/quest?size=10");
    expect(pagerRange(pagerNav())).toBe("Showing 1 to 10 of 35 results");
    expect(within(table).getByText("Quest number 00")).toBeInTheDocument();
  });

  it("keeps a deep-linked page through a revisit with too few cached rows", async () => {
    const client = makeTestQueryClient();
    const rows = sixtyRunning();
    client.setQueryData(questListQueryKey, rows.slice(0, 30), {
      updatedAt: FIXTURE_NOW_MS - 1000,
    });
    const freshRead = Promise.withResolvers<typeof rows>();
    api.fetchAdminQuests.mockReturnValue(freshRead.promise);
    startAt("/quest?page=3");
    renderPage(client);

    expect(address()).toBe("/quest?page=3");
    expect(screen.queryByText("Quest number 25")).not.toBeInTheDocument();

    await act(async () => freshRead.resolve(rows));
    const row = await screen.findByText("Quest number 50");
    expect(row).toBeInTheDocument();
    expect(pagerRange(pagerNav())).toBe("Showing 51 to 60 of 60 results");
    expect(address()).toBe("/quest?page=3");
  });

  it("restores the table and filter controls on Back and Forward", async () => {
    api.fetchAdminQuests.mockResolvedValue([
      ...sixtyRunning(),
      FIXTURE_SPONSOR,
      FIXTURE_ENDED,
      {
        ...FIXTURE_ENDED,
        _id: "q_ended_sponsor",
        name: "September Sponsor",
        quest_type: "sponsor",
      },
    ]);
    startAt("/quest?status=running&kind=monthly&page=2&size=10");
    renderPage();
    const table = await screen.findByRole("table", { name: "Quests" });
    expect(within(table).getByText("Quest number 10")).toBeInTheDocument();
    act(() =>
      window.history.pushState(
        null,
        "",
        "/quest?status=ended&kind=sponsor&size=50",
      ),
    );

    act(() => window.history.back());
    expect(statusSelect()).toHaveValue("running");
    expect(kindSelect()).toHaveValue("monthly");
    expect(screen.getByRole("combobox", { name: "Show" })).toHaveValue("10");
    expect(pagerRange(pagerNav())).toBe("Showing 11 to 20 of 60 results");
    expect(within(table).getByText("Quest number 10")).toBeInTheDocument();

    act(() => window.history.forward());
    expect(statusSelect()).toHaveValue("ended");
    expect(kindSelect()).toHaveValue("sponsor");
    expect(screen.getByRole("combobox", { name: "Show" })).toHaveValue("50");
    expect(pagerRange(pagerNav())).toBe("Showing 1 to 1 of 1 results");
    expect(within(table).getByText("September Sponsor")).toBeInTheDocument();
  });

  it("drops words this page would not write and leaves other keys alone", async () => {
    startAt("/quest?status=Running&kind=all&size=25&kept=1");
    renderPage();
    await screen.findByRole("table", { name: "Quests" });
    await waitFor(() => expect(address()).toBe("/quest?kept=1"));
    expect(statusSelect()).toHaveValue("");
    expect(kindSelect()).toHaveValue("");
  });

  it("a page past the end shows the last page and names it in the address", async () => {
    api.fetchAdminQuests.mockResolvedValue(sixtyRunning());
    startAt("/quest?page=9");
    renderPage();
    const table = await screen.findByRole("table", { name: "Quests" });
    await within(table).findByText("Quest number 50");
    await waitFor(() => expect(address()).toBe("/quest?page=3"));
    expect(pagerRange(pagerNav())).toBe("Showing 51 to 60 of 60 results");
  });

  it("keeps a deep link's page while the list loads", async () => {
    api.fetchAdminQuests.mockReturnValue(new Promise(() => {}));
    startAt("/quest?page=2");
    renderPage();
    await screen.findByText(/Loading quest list/i);
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(address()).toBe("/quest?page=2");
  });

  it("Clear filters drops Status and Kind and keeps Show", async () => {
    startAt("/quest?status=ended&kind=sponsor&size=10");
    renderPage();
    await screen.findByText("No quest matches");
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    await waitFor(() => expect(address()).toBe("/quest?size=10"));
    expect(await screen.findByText("GGC October 2026")).toBeInTheDocument();
  });

  it("keeps a deep-linked page when the list cannot be read", async () => {
    api.fetchAdminQuests.mockRejectedValue(new Error("boom"));
    startAt("/quest?page=3");
    renderPage();
    expect(
      await screen.findByText(/Could not load quest list/i),
    ).toBeInTheDocument();
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(address()).toBe("/quest?page=3");
  });

  it("a failed revisit shows the error and keeps a page the cached rows cannot fill", async () => {
    const client = makeTestQueryClient();
    client.setQueryData(questListQueryKey, sixtyRunning().slice(0, 30), {
      updatedAt: FIXTURE_NOW_MS - 1000,
    });
    api.fetchAdminQuests.mockRejectedValue(new Error("boom"));
    startAt("/quest?page=3");
    renderPage(client);
    expect(
      await screen.findByText(/Could not load quest list/i),
    ).toBeInTheDocument();
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(address()).toBe("/quest?page=3");
  });

  it("Next after a search that kept page 1 turns to page 2 of the search", async () => {
    api.fetchAdminQuests.mockResolvedValue(
      sixtyRunning().map((quest, index) =>
        index < 35 ? quest : { ...quest, name: `Other quest ${index}` },
      ),
    );
    startAt("/quest?size=10");
    renderPage();
    const table = await screen.findByRole("table", { name: "Quests" });
    await within(table).findByText("Quest number 00");

    fireEvent.change(search(), { target: { value: "Quest number" } });
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(address()).toBe("/quest?size=10");
    expect(pagerRange(pagerNav())).toBe("Showing 1 to 10 of 35 results");

    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(address()).toBe("/quest?size=10&page=2");
    expect(pagerRange(pagerNav())).toBe("Showing 11 to 20 of 35 results");
    expect(within(table).getByText("Quest number 10")).toBeInTheDocument();
  });

  it("Kind goes back to page 1", async () => {
    api.fetchAdminQuests.mockResolvedValue(sixtyRunning());
    startAt("/quest?page=2");
    renderPage();
    const table = await screen.findByRole("table", { name: "Quests" });
    await within(table).findByText("Quest number 25");
    fireEvent.change(kindSelect(), { target: { value: "monthly" } });
    await waitFor(() => expect(address()).toBe("/quest?kind=monthly"));
    expect(pagerRange(pagerNav())).toBe("Showing 1 to 25 of 60 results");
  });

  it("Show goes back to page 1", async () => {
    api.fetchAdminQuests.mockResolvedValue(sixtyRunning());
    startAt("/quest?page=2");
    renderPage();
    const table = await screen.findByRole("table", { name: "Quests" });
    await within(table).findByText("Quest number 25");
    chooseShow(pagerNav(), 10);
    await waitFor(() => expect(address()).toBe("/quest?size=10"));
    expect(pagerRange(pagerNav())).toBe("Showing 1 to 10 of 60 results");
  });

  it("a revisit shows cached rows that fill the page at once while the list is read again", async () => {
    const client = makeTestQueryClient();
    client.setQueryData(questListQueryKey, sixtyRunning(), {
      updatedAt: FIXTURE_NOW_MS - 1000,
    });
    api.fetchAdminQuests.mockReturnValue(new Promise(() => {}));
    startAt("/quest?page=2");
    renderPage(client);

    const table = screen.getByRole("table", { name: "Quests" });
    expect(within(table).getByText("Quest number 25")).toBeInTheDocument();
    expect(screen.queryByText(/Loading quest list/i)).not.toBeInTheDocument();
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(api.fetchAdminQuests).toHaveBeenCalledTimes(1);
    expect(address()).toBe("/quest?page=2");
    expect(
      within(screen.getByRole("table", { name: "Quests" })).getByText(
        "Quest number 25",
      ),
    ).toBeInTheDocument();
  });
});
