// @vitest-environment happy-dom
/**
 * MyCashback users (tab 24, #4210): one render test per drawn board 1A to 1E,
 * the permission rules, and the parts that wait on the server.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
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

import type { McbRow } from "./myCashbackUsersModel";

const api = vi.hoisted(() => ({
  listMyCashbackUsers: vi.fn(),
  getMyCashbackUsersSummary: vi.fn(),
  fetcherPost: vi.fn(),
}));

const perms = vi.hoisted(() => ({
  role: "super_admin" as string,
  apiRole: "superadmin" as string,
  countrySet: "all" as string | string[],
}));

vi.mock("@/lib/api/myCashbackUsersApi", () => ({
  listMyCashbackUsers: api.listMyCashbackUsers,
}));

vi.mock("@/lib/api/adminV2SharedApi", () => ({
  getMyCashbackUsersSummary: api.getMyCashbackUsersSummary,
}));

// The linked member: the same read today's View info page makes.
vi.mock("@/lib/axios/client", () => ({
  default: { get: vi.fn(), post: vi.fn(), patch: vi.fn() },
  fetcher: vi.fn(),
  fetcherPost: api.fetcherPost,
}));

vi.mock(
  "next/navigation",
  async () => (await import("../testing/addressHistory")).addressNavigationMock,
);

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    role: perms.role,
    apiRole: perms.apiRole,
    countrySet: perms.countrySet,
    isHq: perms.countrySet === "all",
    can: (permission: string) =>
      perms.role === "viewer" ? permission.endsWith(":view") : true,
  }),
}));

import {
  LINKED_SEARCH_NOT_KEPT,
  LINKED_SEARCH_PARKED_MAX,
  memberListSearchHref,
  readMemberListSearch,
} from "@/lib/linkedSearchHandoff";
import { makeQueryClient } from "@/lib/query/queryClient";

import { address, lagAddress, startAt } from "../testing/addressHistory";
import { stubPhoneWidth, unstubPhoneWidth } from "../testing/narrowViewport";
import { cardHeadings, cardNamed, cardParts } from "../testing/stackedCards";
import MyCashbackUsersPage from "./MyCashbackUsersPage";

const SOMSAK: McbRow = {
  _id: "5f7c0e93a1d4b28f6c3e9a17",
  firstName: "Somsak",
  lastName: "Thongdee",
  email: "somsak.t@example.com",
  phoneNumber: "0895521043",
  banned: false,
  hasLinkedGoGoCashUser: true,
  createdAt: "2020-06-11T11:42:00.000Z",
  balance: [
    { amount: 980, currency: "THB", lastUpdated: "", _id: "b1" },
    { amount: 0, currency: "USD", lastUpdated: "", _id: "b2" },
  ],
};

const JIRAPA: McbRow = {
  _id: "5f8a21c0e4b7d93a1c6e0f52",
  firstName: "Jirapa",
  lastName: "Kaewmanee",
  email: "jirapa.k@example.com",
  phoneNumber: "0812345678",
  banned: false,
  hasLinkedGoGoCashUser: false,
  createdAt: "2021-01-02T03:04:00.000Z",
  balance: [{ amount: 1240.509, currency: "THB", lastUpdated: "", _id: "b3" }],
};

const CHANIDA: McbRow = {
  _id: "5f6e3a1b9c07d24e8f5a1c33",
  firstName: "Chanida",
  lastName: "Aom",
  email: "aom.chanida@example.com",
  phoneNumber: "0957704421",
  banned: true,
  hasLinkedGoGoCashUser: true,
  createdAt: "2019-05-06T07:08:00.000Z",
  balance: [{ amount: 455.2, currency: "THB", lastUpdated: "", _id: "b4" }],
};

const LIST_PATH = "/users/mycashback";

function at(query: Record<string, string>) {
  startAt(`${LIST_PATH}?${new URLSearchParams(query)}`);
}

function listOf(rows: McbRow[], total = rows.length) {
  return {
    status: "success",
    data: rows,
    pagination: { page: 1, limit: 25, total, totalPages: 1 },
  };
}

const SUMMARY = {
  summary: {
    counts: { linked: 9840, unlinked: 1400655, banned: 118 },
    totals: {},
    items: {},
    asOf: "2026-11-01T03:00:00.000Z",
  },
};

/**
 * `POST /withdraw/list-check-admin/<mcbId>` for Somsak's account, with the
 * member as the server builds it (`buildWithdrawUserSummary`): no first or
 * last name for a member, only `_id`, `username`, `email` and `mobile`.
 */
const SOMSAK_MEMBER = {
  user: {
    _id: "64b0c0ffee0000000000a001",
    username: "somsak88",
    email: "somsak88@example.com",
    mobile: "+66895521043",
  },
  withdrawList: [],
  withdrawMethods: [],
};

/** The member detail's react-query key, shared with the member page. */
const MEMBER_KEY = ["getWithdrawDetail", SOMSAK._id];

const REF_ID = "11111111-1111-4111-8111-111111111111";
const LIST_HREF = "/users/mycashback";

function apiError(
  status: number,
  message: string,
  headers?: Record<string, string>,
) {
  return {
    response: { status, data: { statusCode: status, message }, headers },
  };
}

/**
 * The app's own query client, as production builds it: a 2 minute
 * `staleTime`, no read on mount or on window focus, a 30 minute `gcTime`, and
 * a retry of transient errors that each of this page's reads turns off itself.
 */
function renderPage(seed?: (client: QueryClient) => void) {
  const client = makeQueryClient();
  seed?.(client);
  const tree = () => (
    <QueryClientProvider client={client}>
      <MyCashbackUsersPage />
    </QueryClientProvider>
  );
  const result = render(tree());
  return { ...result, rerenderPage: () => result.rerender(tree()) };
}

/** Wait this long on the real clock. */
function pause(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function table() {
  return screen.findByRole("table", { name: "MyCashback users" });
}

function lastListQuery() {
  const calls = api.listMyCashbackUsers.mock.calls;
  return calls[calls.length - 1]?.[0] as Record<string, unknown>;
}

/** The value a KeyValueList shows next to `label`. */
function valueOf(scope: HTMLElement, label: string) {
  const term = within(scope).getByText(label, { selector: "dt" });
  return (term.nextElementSibling?.textContent ?? "").trim();
}

/** The classes of the value a KeyValueList shows next to `label`. */
function valueClass(scope: HTMLElement, label: string) {
  const term = within(scope).getByText(label, { selector: "dt" });
  return term.nextElementSibling?.querySelector("span > span")?.className ?? "";
}

function searchBox() {
  return screen.getByRole("searchbox", {
    name: "Search MyCashback accounts",
  }) as HTMLInputElement;
}

/** Every control a viewer must never see: edits and decisions. */
const EDIT_CONTROL =
  /ban|unban|link|unlink|edit|save|delete|remove|approve|reject|adjust|pay/i;

beforeEach(() => {
  perms.role = "super_admin";
  perms.apiRole = "superadmin";
  perms.countrySet = "all";
  startAt(LIST_PATH);
  vi.stubEnv("TZ", "Asia/Bangkok");
  api.listMyCashbackUsers
    .mockReset()
    .mockResolvedValue(listOf([JIRAPA, SOMSAK, CHANIDA], 48310));
  api.getMyCashbackUsersSummary.mockReset().mockResolvedValue(SUMMARY);
  api.fetcherPost.mockReset().mockResolvedValue(SOMSAK_MEMBER);
});

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

describe("1A MyCashback users", () => {
  it("draws the header, the three served counts, Sort, Search and the list", async () => {
    renderPage();

    expect(
      await screen.findByRole("heading", {
        level: 1,
        name: "MyCashback users",
      }),
    ).toBeTruthy();
    expect(
      screen.getByText(
        "Members from the old MyCashback app and their balances. A balance is withdrawn in GoGoCash once the account is linked to a member.",
      ),
    ).toBeTruthy();

    const linked = await screen.findByRole("button", {
      name: /Linked to a GoGoCash member\s*9,840\s*accounts/,
    });
    expect(linked.getAttribute("aria-pressed")).toBe("false");
    expect(
      screen.getByRole("button", { name: /Not linked\s*1,400,655\s*accounts/ }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: /Banned\s*118\s*accounts/ }),
    ).toBeTruthy();
    expect(
      screen.getByText("The member can withdraw in GoGoCash"),
    ).toBeTruthy();
    // What the server enforces on a ban; it does not stop a withdrawal.
    expect(screen.getByText("Cannot be claimed by a member")).toBeTruthy();
    expect(screen.queryByText("Cannot sign in or withdraw")).toBeNull();

    const filters = screen.getByRole("search", {
      name: "Search MyCashback accounts",
    });
    const sort = within(filters).getByRole("combobox", { name: "Sort" });
    expect((sort as HTMLSelectElement).value).toBe("newest");
    expect(
      within(sort)
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual(["Newest first", "Biggest balance"]);
    const search = within(filters).getByRole("searchbox", {
      name: "Search MyCashback accounts",
    });
    expect(search.getAttribute("placeholder")).toBe(
      "Name, email, phone or MyCashback ID",
    );

    expect(
      screen.getByRole("heading", { level: 2, name: "MyCashback users" }),
    ).toBeTruthy();
    expect(screen.getByText("Newest first.")).toBeTruthy();

    const list = await table();
    const headers = within(list).getAllByRole("columnheader");
    expect(headers.map((cell) => cell.textContent?.trim())).toEqual([
      "Member",
      "Email",
      "Phone",
      "Balance",
      "Status",
      "Action",
    ]);
    // Board 1A puts Balance and Action at the right.
    expect(
      headers
        .filter((cell) => cell.className.includes("text-right"))
        .map((cell) => cell.textContent?.trim()),
    ).toEqual(["Balance", "Action"]);
    const rows = within(list).getAllByRole("row");
    expect(rows).toHaveLength(4);

    const jirapa = within(rows[1]);
    expect(jirapa.getByText("Jirapa Kaewmanee")).toBeTruthy();
    expect(jirapa.getByText(JIRAPA._id)).toBeTruthy();
    expect(
      jirapa.getByRole("button", {
        name: `Copy MyCashback ID ${JIRAPA._id}`,
      }),
    ).toBeTruthy();
    expect(jirapa.getByText("jirapa.k@example.com")).toBeTruthy();
    expect(jirapa.getByText("081 234 5678")).toBeTruthy();
    // Money is cut to 2 decimals, never rounded.
    expect(jirapa.getByText("1,240.50 THB")).toBeTruthy();
    expect(jirapa.getByText("Not linked")).toBeTruthy();
    expect(
      jirapa.getByRole("button", {
        name: "View MyCashback account of Jirapa Kaewmanee",
      }),
    ).toBeTruthy();

    expect(within(rows[2]).getByText("Linked")).toBeTruthy();
    expect(within(rows[2]).getByText("980.00 THB")).toBeTruthy();
    // A banned account says Banned, and its link too: a linked member can
    // still withdraw a banned account's balance.
    expect(within(rows[3]).getByText("Banned")).toBeTruthy();
    expect(within(rows[3]).getByText("Linked")).toBeTruthy();

    // The pager counts the accounts the server found.
    expect(screen.getByText(/of 48310 results/)).toBeTruthy();

    // The list asked for page 1, newest first, no filter.
    expect(lastListQuery()).toEqual({
      page: 1,
      limit: 25,
      search: "",
      sort: "newest",
    });
    expect(api.getMyCashbackUsersSummary).toHaveBeenCalledWith({});
  });

  it("greys the drawn 'still hold money' number, which the counts do not cover, and points an approver to MyCashback contested", async () => {
    renderPage();
    await table();
    const group = screen.getByRole("group", {
      name: "Not linked accounts that still hold money",
    });
    expect(within(group).getByText("Waiting on the server")).toBeTruthy();
    // Never a number the server did not send.
    expect(group.textContent).not.toMatch(/\d/);
    const link = screen.getByRole("link", {
      name: "See MyCashback contested",
    });
    expect(link.getAttribute("href")).toBe("/users/mycashback/contested");
  });

  it("shows the MyCashback contested link only to an admin the menu shows that page to", async () => {
    perms.role = "viewer";
    perms.apiRole = "viewer";
    renderPage();
    await table();
    expect(
      screen.getByRole("group", {
        name: "Not linked accounts that still hold money",
      }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("link", { name: "See MyCashback contested" }),
    ).toBeNull();
  });

  it("a custom role sees the MyCashback contested link only when it holds withdraw:approve", async () => {
    // A custom role without withdraw:approve (the mock grants only :view).
    perms.role = "viewer";
    perms.apiRole = "mcb_support_custom";
    renderPage();
    await table();
    expect(
      screen.queryByRole("link", { name: "See MyCashback contested" }),
    ).toBeNull();
    cleanup();

    // The same custom role holding withdraw:approve.
    perms.role = "super_admin";
    renderPage();
    await table();
    expect(
      screen.getByRole("link", { name: "See MyCashback contested" }),
    ).toBeTruthy();
  });

  it("a list cell shows every currency that holds money", async () => {
    api.listMyCashbackUsers.mockReset().mockResolvedValue(
      listOf([
        {
          ...SOMSAK,
          balance: [
            { amount: 980, currency: "THB", lastUpdated: "", _id: "b1" },
            { amount: 12.345, currency: "USD", lastUpdated: "", _id: "b2" },
          ],
        },
      ]),
    );
    renderPage();
    const list = await table();
    const row = within(list).getAllByRole("row")[1];
    expect(within(row).getByText("980.00 THB")).toBeTruthy();
    expect(within(row).getByText("12.34 USD")).toBeTruthy();
  });

  it("each frame filters the list, and a second press shows every account", async () => {
    api.listMyCashbackUsers.mockReset().mockImplementation((query) => {
      const status = (query as { status?: string }).status;
      if (status === "unlinked") return Promise.resolve(listOf([JIRAPA]));
      if (status === "banned") return Promise.resolve(listOf([CHANIDA]));
      return Promise.resolve(listOf([JIRAPA, SOMSAK, CHANIDA]));
    });
    const user = userEvent.setup();
    renderPage();
    await table();

    const notLinked = await screen.findByRole("button", {
      name: /Not linked\s*1,400,655/,
    });
    await user.click(notLinked);
    await waitFor(() =>
      expect(lastListQuery()).toMatchObject({ status: "unlinked", page: 1 }),
    );
    expect(notLinked.getAttribute("aria-pressed")).toBe("true");
    expect(notLinked.getAttribute("title")).toBe("Show every account");

    const banned = screen.getByRole("button", { name: /Banned\s*118/ });
    await user.click(banned);
    await waitFor(() =>
      expect(lastListQuery()).toMatchObject({ status: "banned" }),
    );
    expect(banned.getAttribute("aria-pressed")).toBe("true");
    expect(notLinked.getAttribute("aria-pressed")).toBe("false");

    await waitFor(() =>
      expect(
        within(screen.getByRole("table")).getAllByRole("row"),
      ).toHaveLength(2),
    );

    await user.click(banned);
    expect(banned.getAttribute("aria-pressed")).toBe("false");
    // Every account again, from the read made a moment ago: the app's client
    // keeps a read fresh for 2 minutes, so going back reads nothing.
    await waitFor(() =>
      expect(
        within(screen.getByRole("table")).getAllByRole("row"),
      ).toHaveLength(4),
    );
    expect(
      api.listMyCashbackUsers.mock.calls.map(
        (call) => (call[0] as { status?: string }).status,
      ),
    ).toEqual([undefined, "unlinked", "banned"]);

    // A frame never re-asks the counts: they ignore the frame's own filter.
    const summaryCalls = api.getMyCashbackUsersSummary.mock.calls;
    expect(
      summaryCalls.every((call) => Object.keys(call[0]).length === 0),
    ).toBe(true);
  });

  it("sorts by the biggest balance and says so under the title", async () => {
    renderPage();
    await table();
    fireEvent.change(screen.getByRole("combobox", { name: "Sort" }), {
      target: { value: "balance" },
    });
    await waitFor(() =>
      expect(lastListQuery()).toMatchObject({ sort: "balance", page: 1 }),
    );
    expect(screen.getByText("Biggest balance first.")).toBeTruthy();
  });

  it("searches the list and the counts after the typing stops", async () => {
    const user = userEvent.setup();
    renderPage();
    await table();
    await user.type(
      screen.getByRole("searchbox", { name: "Search MyCashback accounts" }),
      "  somsak ",
    );
    await waitFor(() =>
      expect(lastListQuery()).toMatchObject({ search: "somsak", page: 1 }),
    );
    await waitFor(() =>
      expect(api.getMyCashbackUsersSummary).toHaveBeenLastCalledWith({
        search: "somsak",
      }),
    );
  });

  it("reads nothing while the admin is still typing", async () => {
    renderPage();
    await table();
    const listReads = api.listMyCashbackUsers.mock.calls.length;
    const countReads = api.getMyCashbackUsersSummary.mock.calls.length;
    const box = screen.getByRole("searchbox", {
      name: "Search MyCashback accounts",
    });
    // Keys 60ms apart, under the 300ms pause: each read writes an access row
    // against a 60-a-minute limit, so a keystroke must never read.
    for (const text of ["s", "so", "som"]) {
      fireEvent.change(box, { target: { value: text } });
      await pause(60);
    }
    expect(api.listMyCashbackUsers.mock.calls.length).toBe(listReads);
    expect(api.getMyCashbackUsersSummary.mock.calls.length).toBe(countReads);
    await waitFor(() =>
      expect(lastListQuery()).toMatchObject({ search: "som" }),
    );
    expect(
      api.listMyCashbackUsers.mock.calls
        .slice(listReads)
        .map((call) => (call[0] as { search: string }).search),
    ).toEqual(["som"]);
  });

  it("cuts a search to the server's 100 characters, typed or from a link", async () => {
    renderPage();
    await table();
    const box = screen.getByRole("searchbox", {
      name: "Search MyCashback accounts",
    }) as HTMLInputElement;
    fireEvent.change(box, { target: { value: "a".repeat(120) } });
    expect(box.value).toBe("a".repeat(100));
    await waitFor(() =>
      expect(lastListQuery()).toMatchObject({ search: "a".repeat(100) }),
    );
    await waitFor(() =>
      expect(api.getMyCashbackUsersSummary).toHaveBeenLastCalledWith({
        search: "a".repeat(100),
      }),
    );
    cleanup();

    at({ search: `  ${"b".repeat(150)}` });
    renderPage();
    await table();
    expect(lastListQuery()).toMatchObject({ search: "b".repeat(100) });
    expect(
      (
        screen.getByRole("searchbox", {
          name: "Search MyCashback accounts",
        }) as HTMLInputElement
      ).value,
    ).toBe("b".repeat(100));
  });

  it("opens with the search a link to this page carries", async () => {
    at({ search: "somsak.t@example.com" });
    renderPage();
    await table();
    expect(lastListQuery()).toMatchObject({ search: "somsak.t@example.com" });
    expect(
      (
        screen.getByRole("searchbox", {
          name: "Search MyCashback accounts",
        }) as HTMLInputElement
      ).value,
    ).toBe("somsak.t@example.com");
  });

  // #5862 P-L4: the top search hands a typed email or phone over in memory,
  // so the address carries only `?ref=`.
  it("opens with the search the top search handed over in memory (?ref=), never in the address", async () => {
    const href = memberListSearchHref("/users/mycashback", "nok.s@example.com");
    at(Object.fromEntries(new URL(href, "http://admin.test").searchParams));
    expect(new URLSearchParams(window.location.search).has("search")).toBe(
      false,
    );
    renderPage();
    await table();
    expect(lastListQuery()).toMatchObject({ search: "nok.s@example.com" });
    expect(
      (
        screen.getByRole("searchbox", {
          name: "Search MyCashback accounts",
        }) as HTMLInputElement
      ).value,
    ).toBe("nok.s@example.com");
    expect(screen.queryByText(LINKED_SEARCH_NOT_KEPT)).toBeNull();
  });

  // #5862 review L2: the tab keeps only the last LINKED_SEARCH_PARKED_MAX
  // typed searches, so typing in the top search box can drop the one this
  // page opened with while it is still on screen.
  it("keeps the handed-over search when the top search drops it from memory: a sort change still searches it", async () => {
    const href = memberListSearchHref(
      "/users/mycashback",
      "mali.k@example.com",
    );
    at(Object.fromEntries(new URL(href, "http://admin.test").searchParams));
    renderPage();
    await table();
    expect(lastListQuery()).toMatchObject({ search: "mali.k@example.com" });

    for (let n = 0; n < LINKED_SEARCH_PARKED_MAX; n += 1) {
      memberListSearchHref("/users", `typed${n}@example.com`);
    }
    expect(
      readMemberListSearch(new URLSearchParams(window.location.search)).lost,
    ).toBe(true);
    api.listMyCashbackUsers.mockClear();

    fireEvent.change(screen.getByRole("combobox", { name: "Sort" }), {
      target: { value: "balance" },
    });
    await waitFor(() =>
      expect(lastListQuery()).toMatchObject({ sort: "balance" }),
    );
    // Past the search box's debounce, so a cleared search would have read.
    await act(() => pause(350));
    for (const [query] of api.listMyCashbackUsers.mock.calls) {
      expect(query).toMatchObject({ search: "mali.k@example.com" });
    }
    expect(
      (
        screen.getByRole("searchbox", {
          name: "Search MyCashback accounts",
        }) as HTMLInputElement
      ).value,
    ).toBe("mali.k@example.com");
    expect(screen.queryByText(LINKED_SEARCH_NOT_KEPT)).toBeNull();
  });

  it("after a reload the handed-over search is gone: it lists every account and says so", async () => {
    at({ ref: "0123456789abcdef" });
    renderPage();
    await table();
    expect(lastListQuery()).toMatchObject({ search: "" });
    expect(screen.getByText(LINKED_SEARCH_NOT_KEPT)).toBeTruthy();
  });

  it("counts that fail to load say so with the server's words, and the list still shows", async () => {
    api.getMyCashbackUsersSummary
      .mockReset()
      .mockRejectedValue(apiError(500, "Counting timed out"));
    renderPage();
    await table();
    const alert = await screen.findByText("Could not load the account counts.");
    expect(alert).toBeTruthy();
    expect(screen.getByText("Counting timed out")).toBeTruthy();
  });

  it("counts that fail keep the frames, with a dash, still pressable", async () => {
    api.getMyCashbackUsersSummary
      .mockReset()
      .mockRejectedValue(apiError(500, "Counting timed out"));
    const user = userEvent.setup();
    renderPage();
    await table();
    await screen.findByText("Could not load the account counts.");
    const banned = screen.getByRole("button", {
      name: /Banned\s*—\s*accounts/,
    });
    expect(banned.getAttribute("aria-pressed")).toBe("false");
    // Never a 0 the server did not send.
    expect(screen.queryByRole("button", { name: /\b0\s*accounts/ })).toBeNull();
    await user.click(banned);
    await waitFor(() =>
      expect(lastListQuery()).toMatchObject({ status: "banned" }),
    );
    expect(banned.getAttribute("aria-pressed")).toBe("true");
  });

  it("a pressed frame stays pressed when the counts for a new search fail, and a press still clears it", async () => {
    // The counts time out at 5s over 1.41M accounts; the list has no cap.
    api.getMyCashbackUsersSummary
      .mockReset()
      .mockImplementation((query: { search?: string }) =>
        query.search
          ? Promise.reject(apiError(500, "Counting timed out"))
          : Promise.resolve(SUMMARY),
      );
    const user = userEvent.setup();
    renderPage();
    await table();
    await user.click(
      await screen.findByRole("button", { name: /Banned\s*118/ }),
    );
    await waitFor(() =>
      expect(lastListQuery()).toMatchObject({ status: "banned" }),
    );

    await user.type(
      screen.getByRole("searchbox", { name: "Search MyCashback accounts" }),
      "gmail",
    );
    await waitFor(() =>
      expect(lastListQuery()).toMatchObject({
        search: "gmail",
        status: "banned",
      }),
    );
    expect(
      await screen.findByText("Could not load the account counts."),
    ).toBeTruthy();
    // The list is still filtered, and the page says so.
    const banned = screen.getByRole("button", { name: /^Banned/ });
    expect(banned.getAttribute("aria-pressed")).toBe("true");
    expect(banned.getAttribute("title")).toBe("Show every account");

    await user.click(banned);
    await waitFor(() => expect(lastListQuery().status).toBeUndefined());
    expect(lastListQuery()).toMatchObject({ search: "gmail" });
    expect(banned.getAttribute("aria-pressed")).toBe("false");
  });

  it("a pressed frame stays pressed while the counts for a new search load", async () => {
    api.getMyCashbackUsersSummary
      .mockReset()
      .mockImplementation((query: { search?: string }) =>
        query.search ? new Promise(() => {}) : Promise.resolve(SUMMARY),
      );
    const user = userEvent.setup();
    renderPage();
    await table();
    await user.click(
      await screen.findByRole("button", { name: /Not linked\s*1,400,655/ }),
    );
    await user.type(
      screen.getByRole("searchbox", { name: "Search MyCashback accounts" }),
      "aom",
    );
    await waitFor(() =>
      expect(lastListQuery()).toMatchObject({
        search: "aom",
        status: "unlinked",
      }),
    );
    await waitFor(() =>
      expect(api.getMyCashbackUsersSummary).toHaveBeenLastCalledWith({
        search: "aom",
      }),
    );
    const notLinked = screen.getByRole("button", { name: /^Not linked/ });
    expect(notLinked.getAttribute("aria-pressed")).toBe("true");
    // A dash while the new counts load, never the last search's numbers.
    expect(notLinked.textContent).not.toMatch(/1,400,655/);
    expect(screen.getByText("Loading the account counts")).toBeTruthy();
  });

  it("releasing a pressed frame while the counts for a new search load keeps the frames, and the focus on it", async () => {
    // The counts can take up to 5s (maxTimeMS) over 1.41M accounts.
    api.getMyCashbackUsersSummary
      .mockReset()
      .mockImplementation((query: { search?: string }) =>
        query.search ? new Promise(() => {}) : Promise.resolve(SUMMARY),
      );
    const user = userEvent.setup();
    renderPage();
    await table();
    await user.click(
      await screen.findByRole("button", { name: /Banned\s*118/ }),
    );
    await user.type(searchBox(), "aom");
    await waitFor(() =>
      expect(api.getMyCashbackUsersSummary).toHaveBeenLastCalledWith({
        search: "aom",
      }),
    );
    const banned = screen.getByRole("button", { name: /^Banned/ });
    banned.focus();
    await user.keyboard("{Enter}");
    await waitFor(() =>
      expect(lastListQuery()).toEqual({
        page: 1,
        limit: 25,
        search: "aom",
        sort: "newest",
      }),
    );
    // The frame stays where the keyboard is, released, with a dash.
    expect(banned.isConnected).toBe(true);
    expect(document.activeElement).toBe(banned);
    expect(banned.getAttribute("aria-pressed")).toBe("false");
    expect(banned.textContent).not.toMatch(/118/);
    expect(screen.getByText("Loading the account counts")).toBeTruthy();
  });

  it("marks the list busy while a frame's read runs, with the last rows still on screen", async () => {
    let answer: (value: unknown) => void = () => {};
    api.listMyCashbackUsers.mockReset().mockImplementation((query) =>
      (query as { status?: string }).status === "banned"
        ? new Promise((resolve) => {
            answer = resolve;
          })
        : Promise.resolve(listOf([JIRAPA, SOMSAK, CHANIDA])),
    );
    const user = userEvent.setup();
    renderPage();
    await table();
    const region = screen.getByRole("region", { name: "MyCashback accounts" });
    await waitFor(() => expect(region.getAttribute("aria-busy")).toBe("false"));

    await user.click(
      await screen.findByRole("button", { name: /Banned\s*118/ }),
    );
    await waitFor(() => expect(region.getAttribute("aria-busy")).toBe("true"));
    expect(within(await table()).getAllByRole("row")).toHaveLength(4);

    act(() => answer(listOf([CHANIDA])));
    await waitFor(() => expect(region.getAttribute("aria-busy")).toBe("false"));
    expect(within(await table()).getAllByRole("row")).toHaveLength(2);
  });

  it("the counts' Try again reads the counts again, not the list", async () => {
    api.getMyCashbackUsersSummary
      .mockReset()
      .mockRejectedValueOnce(apiError(500, "Counting timed out"))
      .mockResolvedValue(SUMMARY);
    renderPage();
    await table();
    await screen.findByText("Could not load the account counts.");
    const listReads = api.listMyCashbackUsers.mock.calls.length;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(
      await screen.findByRole("button", { name: /Banned\s*118\s*accounts/ }),
    ).toBeTruthy();
    expect(api.getMyCashbackUsersSummary).toHaveBeenCalledTimes(2);
    expect(api.listMyCashbackUsers.mock.calls.length).toBe(listReads);
    expect(screen.queryByText("Could not load the account counts.")).toBeNull();
  });

  it("counts that fail to refresh show a dash beside the error, never the numbers it could not confirm", async () => {
    // The counts for every account, read 3 minutes ago: the page shows them
    // without a read (the app's client reads nothing on mount), and going
    // back to them after a search reads them again, past the 2 minute
    // staleTime. That read fails.
    api.getMyCashbackUsersSummary
      .mockReset()
      .mockImplementation((query: { search?: string }) =>
        query.search
          ? Promise.resolve(SUMMARY)
          : Promise.reject(apiError(500, "Counting timed out")),
      );
    renderPage((client) =>
      client.setQueryData(["mycashback-users", "v2", "summary", {}], SUMMARY, {
        updatedAt: Date.now() - 3 * 60_000,
      }),
    );
    await table();
    await screen.findByRole("button", { name: /Banned\s*118\s*accounts/ });
    expect(api.getMyCashbackUsersSummary).not.toHaveBeenCalled();

    fireEvent.change(searchBox(), { target: { value: "aom" } });
    await waitFor(() =>
      expect(api.getMyCashbackUsersSummary).toHaveBeenLastCalledWith({
        search: "aom",
      }),
    );
    fireEvent.change(searchBox(), { target: { value: "" } });
    await waitFor(() =>
      expect(api.getMyCashbackUsersSummary).toHaveBeenLastCalledWith({}),
    );
    expect(
      await screen.findByText("Could not load the account counts."),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: /Banned\s*—\s*accounts/ }),
    ).toBeTruthy();
    expect(screen.queryByText("118")).toBeNull();
  });
});

describe("1B One account opened", () => {
  it("View opens the 440px panel with the account's facts, balances and the parts that wait on the server", async () => {
    const user = userEvent.setup();
    renderPage();
    const list = await table();
    const view = within(list).getByRole("button", {
      name: "View MyCashback account of Somsak Thongdee",
    });
    await user.click(view);

    const panel = await screen.findByRole("dialog", {
      name: "Somsak Thongdee",
    });
    expect(panel.className).toContain("w-[440px]");
    // Board 1B heads the panel with the name alone: the status shows in the
    // subtitle and on the Status line, not as a pill beside the title.
    const heading = within(panel).getByRole("heading", {
      level: 2,
      name: "Somsak Thongdee",
    });
    expect(heading.parentElement?.textContent).toBe("Somsak Thongdee");
    expect(within(panel).getAllByText("Linked")).toHaveLength(1);
    expect(
      within(panel).getByText("MyCashback account · linked · 980.00 THB"),
    ).toBeTruthy();

    expect(valueOf(panel, "MyCashback ID")).toBe(SOMSAK._id);
    expect(
      within(panel).getByRole("button", {
        name: `Copy MyCashback ID ${SOMSAK._id}`,
      }),
    ).toBeTruthy();
    expect(valueOf(panel, "Name")).toBe("Somsak Thongdee");
    expect(valueOf(panel, "Email")).toBe("somsak.t@example.com");
    expect(valueOf(panel, "Phone")).toBe("089 552 1043");
    expect(valueClass(panel, "Phone")).not.toContain("text-ggc-ink-muted");
    expect(valueOf(panel, "Status")).toBe("Linked");
    expect(valueOf(panel, "Registered")).toBe("11/06/2020 · 18:42");

    // The balance per currency, cut to 2 decimals; the label names the
    // currency, so the value does not say it again (board 1B: "THB 980.00").
    expect(valueOf(panel, "THB")).toBe("980.00");
    expect(valueOf(panel, "USD")).toBe("0.00");

    // What this one account can withdraw and its own withdrawals have no
    // server read yet: greyed, never faked.
    for (const part of [
      "Can be withdrawn in GoGoCash",
      "Withdrawals from this account",
    ]) {
      const group = within(panel).getByRole("group", { name: part });
      expect(within(group).getByText("Waiting on the server")).toBeTruthy();
    }

    // The linked member, from the read today's View info page makes: the
    // server resolves the member from the stored link.
    const href = `/withdraw/${SOMSAK._id}?from=mycashback`;
    const card = within(panel).getByRole("group", { name: "Linked member" });
    // The server sends a member's username, never a first or last name.
    const member = await within(card).findByRole("link", {
      name: "somsak88",
    });
    expect(member.getAttribute("href")).toBe(href);
    expect(within(card).getByText("Opens the member profile.")).toBeTruthy();
    expect(valueOf(card, "User ID")).toBe("64b0c0ffee0000000000a001");
    // D3 (#3667): the kit's words, which name the username.
    expect(
      within(card).getByRole("button", { name: "Copy user ID of somsak88" }),
    ).toBeTruthy();
    expect(within(card).queryByText("Waiting on the server")).toBeNull();
    expect(api.fetcherPost).toHaveBeenCalledWith(
      `/withdraw/list-check-admin/${SOMSAK._id}`,
    );

    // Footer: copy the ID, and Open member goes where View info goes today.
    expect(
      within(panel).getByRole("button", { name: "Copy MyCashback ID" }),
    ).toBeTruthy();
    const openMember = within(panel).getByRole("link", { name: "Open member" });
    expect(openMember.getAttribute("href")).toBe(href);
    expect(within(panel).queryByRole("group", { name: "Open member" })).toBe(
      null,
    );

    // The open row is marked in the list.
    const rows = within(list).getAllByRole("row");
    expect(rows[2].getAttribute("aria-current")).toBe("true");
  });

  it("an account with no member says so, reads no member, and Open account goes where View info goes today", async () => {
    const user = userEvent.setup();
    renderPage();
    const list = await table();
    await user.click(
      within(list).getByRole("button", {
        name: "View MyCashback account of Jirapa Kaewmanee",
      }),
    );
    const panel = await screen.findByRole("dialog", {
      name: "Jirapa Kaewmanee",
    });
    expect(
      within(panel).getByText("No GoGoCash member is linked to this account."),
    ).toBeTruthy();
    expect(within(panel).queryByText(/Open member/)).toBeNull();
    // Its MyCashback wallet and withdrawals stay one click away.
    expect(
      within(panel)
        .getByRole("link", { name: "Open account" })
        .getAttribute("href"),
    ).toBe(`/withdraw/${JIRAPA._id}?from=mycashback`);
    expect(api.fetcherPost).not.toHaveBeenCalled();
  });

  it("a linked member that fails to load says so with the server's words, and Try again reads again", async () => {
    const user = userEvent.setup();
    api.fetcherPost
      .mockReset()
      .mockRejectedValueOnce(apiError(500, "Member summary timed out"))
      .mockResolvedValue(SOMSAK_MEMBER);
    renderPage();
    const list = await table();
    await user.click(
      within(list).getByRole("button", {
        name: "View MyCashback account of Somsak Thongdee",
      }),
    );
    const panel = await screen.findByRole("dialog", {
      name: "Somsak Thongdee",
    });
    const card = within(panel).getByRole("group", { name: "Linked member" });
    expect(
      await within(card).findByText("Could not load the linked member."),
    ).toBeTruthy();
    expect(within(card).getByText("Member summary timed out")).toBeTruthy();
    // Nothing here opens a profile.
    expect(within(card).queryByText("Opens the member profile.")).toBeNull();
    // Open member still works without it.
    expect(
      within(panel).getByRole("link", { name: "Open member" }),
    ).toBeTruthy();
    await user.click(within(card).getByRole("button", { name: "Try again" }));
    expect(
      await within(card).findByRole("link", { name: "somsak88" }),
    ).toBeTruthy();
  });

  it("the linked member shows grey lines while it loads, and Open member works meanwhile", async () => {
    const user = userEvent.setup();
    api.fetcherPost.mockReset().mockReturnValue(new Promise(() => {}));
    renderPage();
    const list = await table();
    await user.click(
      within(list).getByRole("button", {
        name: "View MyCashback account of Somsak Thongdee",
      }),
    );
    const panel = await screen.findByRole("dialog", {
      name: "Somsak Thongdee",
    });
    const card = within(panel).getByRole("group", { name: "Linked member" });
    expect(within(card).getByText("Loading the linked member")).toBeTruthy();
    expect(within(card).queryByText("Opens the member profile.")).toBeNull();
    expect(
      within(panel).getByRole("link", { name: "Open member" }),
    ).toBeTruthy();
  });

  it("D3 (#3667): a linked member with no username is the user ID alone with Copy user ID; no Member line, no placeholder, never the email", async () => {
    const user = userEvent.setup();
    const memberId = "64b0c0ffee0000000000a001";
    api.fetcherPost.mockReset().mockResolvedValue({
      ...SOMSAK_MEMBER,
      user: { _id: memberId, username: "  ", email: "x@gmail.com" },
    });
    renderPage();
    const list = await table();
    await user.click(
      within(list).getByRole("button", {
        name: "View MyCashback account of Somsak Thongdee",
      }),
    );
    const panel = await screen.findByRole("dialog", {
      name: "Somsak Thongdee",
    });
    const card = within(panel).getByRole("group", { name: "Linked member" });
    await within(card).findByText("User ID", { selector: "dt" });
    // The ID once, with the kit's own words on its copy button.
    expect(within(card).getAllByText(memberId)).toHaveLength(1);
    expect(within(card).getAllByRole("button")).toHaveLength(1);
    expect(
      within(card).getByRole("button", { name: "Copy user ID" }),
    ).toBeTruthy();
    // No name line, so nothing stands in for the username.
    expect(within(card).queryByText("Member", { selector: "dt" })).toBeNull();
    expect(within(card).queryByRole("link")).toBeNull();
    expect(within(card).queryByText("Opens the member profile.")).toBeNull();
    expect(card.textContent).not.toContain("x@gmail.com");
    expect(card.textContent).not.toMatch(
      /open member profile|username|unknown member/i,
    );
    // The footer still opens the member profile.
    expect(
      within(panel)
        .getByRole("link", { name: "Open member" })
        .getAttribute("href"),
    ).toBe(`/withdraw/${SOMSAK._id}?from=mycashback`);
  });

  it("D3 (#3667): the linked member is named by the username, never the first and last name the admin mock's read carries", async () => {
    const user = userEvent.setup();
    api.fetcherPost.mockReset().mockResolvedValue({
      ...SOMSAK_MEMBER,
      user: {
        ...SOMSAK_MEMBER.user,
        fullName: "Alice Smith",
        firstName: "Alice",
        lastName: "Smith",
      },
    });
    renderPage();
    const list = await table();
    await user.click(
      within(list).getByRole("button", {
        name: "View MyCashback account of Somsak Thongdee",
      }),
    );
    const panel = await screen.findByRole("dialog", {
      name: "Somsak Thongdee",
    });
    const card = within(panel).getByRole("group", { name: "Linked member" });
    const link = await within(card).findByRole("link", { name: "somsak88" });
    expect(link.getAttribute("href")).toBe(
      `/withdraw/${SOMSAK._id}?from=mycashback`,
    );
    expect(card.textContent).not.toMatch(/Alice|Smith/);
    expect(
      within(card).getByRole("button", { name: "Copy user ID of somsak88" }),
    ).toBeTruthy();
  });

  it("reuses the member another page read under the shared key, and a reopen reads nothing", async () => {
    const user = userEvent.setup();
    // The member page read this account two minutes ago, under the same key.
    renderPage((client) =>
      client.setQueryData(MEMBER_KEY, SOMSAK_MEMBER, {
        updatedAt: Date.now() - 2 * 60_000,
      }),
    );
    const list = await table();
    const view = within(list).getByRole("button", {
      name: "View MyCashback account of Somsak Thongdee",
    });
    await user.click(view);
    const panel = await screen.findByRole("dialog", {
      name: "Somsak Thongdee",
    });
    expect(
      await within(panel).findByRole("link", { name: "somsak88" }),
    ).toBeTruthy();
    // Close and open again: still no read, so no second access row.
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await user.click(view);
    await screen.findByRole("dialog", { name: "Somsak Thongdee" });
    await pause(50);
    expect(api.fetcherPost).not.toHaveBeenCalled();
  });

  it("opening the same account twice reads its member once", async () => {
    const user = userEvent.setup();
    renderPage();
    const list = await table();
    const view = within(list).getByRole("button", {
      name: "View MyCashback account of Somsak Thongdee",
    });
    await user.click(view);
    let panel = await screen.findByRole("dialog", { name: "Somsak Thongdee" });
    await within(panel).findByRole("link", { name: "somsak88" });
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await user.click(view);
    panel = await screen.findByRole("dialog", { name: "Somsak Thongdee" });
    await within(panel).findByRole("link", { name: "somsak88" });
    expect(api.fetcherPost).toHaveBeenCalledTimes(1);
  });

  it("a link the server no longer finds shows no member, never the account as one", async () => {
    const user = userEvent.setup();
    api.fetcherPost.mockReset().mockResolvedValue({
      myCashbackOnly: true,
      user: { _id: SOMSAK._id, firstName: "Somsak", lastName: "Thongdee" },
      withdrawList: [],
    });
    renderPage();
    const list = await table();
    await user.click(
      within(list).getByRole("button", {
        name: "View MyCashback account of Somsak Thongdee",
      }),
    );
    const panel = await screen.findByRole("dialog", {
      name: "Somsak Thongdee",
    });
    const card = within(panel).getByRole("group", { name: "Linked member" });
    expect(
      await within(card).findByText(
        "The server finds no GoGoCash member linked to this account now.",
      ),
    ).toBeTruthy();
    expect(within(card).queryByRole("link")).toBeNull();
    expect(within(card).queryByText("Opens the member profile.")).toBeNull();
    // The footer agrees with the card: the page opens the account alone.
    expect(within(panel).queryByRole("link", { name: "Open member" })).toBe(
      null,
    );
    expect(
      within(panel)
        .getByRole("link", { name: "Open account" })
        .getAttribute("href"),
    ).toBe(`/withdraw/${SOMSAK._id}?from=mycashback`);
  });

  it("shows a dash, never a made-up value, for an account with no email or registered date", async () => {
    const user = userEvent.setup();
    const bare: McbRow = {
      _id: "5f00000000000000000000aa",
      firstName: "Niran",
      hasLinkedGoGoCashUser: false,
      balance: [],
    };
    api.listMyCashbackUsers.mockReset().mockResolvedValue(listOf([bare]));
    renderPage();
    const list = await table();
    const cells = within(within(list).getAllByRole("row")[1]).getAllByRole(
      "cell",
    );
    // Email, Phone and Balance in the list.
    expect(cells.slice(1, 4).map((cell) => cell.textContent)).toEqual([
      "—",
      "—",
      "—",
    ]);
    await user.click(
      within(list).getByRole("button", {
        name: "View MyCashback account of Niran",
      }),
    );
    const panel = await screen.findByRole("dialog", { name: "Niran" });
    expect(valueOf(panel, "Email")).toBe("—");
    expect(valueOf(panel, "Registered")).toBe("—");
    expect(valueOf(panel, "Phone")).toBe("—");
    expect(valueOf(panel, "Balance")).toBe("—");
    // A dash is greyed, never read as a value.
    for (const label of ["Email", "Registered", "Phone", "Balance"]) {
      expect(valueClass(panel, label)).toContain("text-ggc-ink-muted");
    }
  });

  it("Copy MyCashback ID puts the ID on the clipboard and says so", async () => {
    const user = userEvent.setup();
    // After setup: user-event puts its own clipboard stub on the navigator.
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    renderPage();
    const list = await table();
    await user.click(
      within(list).getByRole("button", {
        name: "View MyCashback account of Somsak Thongdee",
      }),
    );
    const panel = await screen.findByRole("dialog", {
      name: "Somsak Thongdee",
    });
    fireEvent.click(
      within(panel).getByRole("button", { name: "Copy MyCashback ID" }),
    );
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(SOMSAK._id));
    const toast = (
      await screen.findByText("MyCashback ID copied")
    ).closest<HTMLElement>('[role="status"]');
    expect(toast).not.toBeNull();
    // The toast says which ID it copied.
    expect(within(toast as HTMLElement).getByText(SOMSAK._id)).toBeTruthy();
  });

  it("a copy the browser refuses says so and shows the ID to copy by hand", async () => {
    const user = userEvent.setup();
    const writeText = vi.fn().mockRejectedValue(new Error("Denied"));
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    renderPage();
    const list = await table();
    await user.click(
      within(list).getByRole("button", {
        name: "View MyCashback account of Somsak Thongdee",
      }),
    );
    const panel = await screen.findByRole("dialog", {
      name: "Somsak Thongdee",
    });
    fireEvent.click(
      within(panel).getByRole("button", { name: "Copy MyCashback ID" }),
    );
    expect(await screen.findByText("Could not copy")).toBeTruthy();
    expect(screen.getByText(`Copy it by hand: ${SOMSAK._id}`)).toBeTruthy();
    expect(screen.queryByText("MyCashback ID copied")).toBeNull();
  });

  it("two balance lines in one currency each get a row of their own", async () => {
    const user = userEvent.setup();
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      api.listMyCashbackUsers.mockReset().mockResolvedValue(
        listOf([
          {
            ...JIRAPA,
            // A blank currency is THB, as the server reads it.
            balance: [
              { amount: 10, currency: "THB", lastUpdated: "", _id: "b5" },
              { amount: 5, currency: "", lastUpdated: "", _id: "b6" },
            ],
          },
        ]),
      );
      renderPage();
      const list = await table();
      await user.click(
        within(list).getByRole("button", {
          name: "View MyCashback account of Jirapa Kaewmanee",
        }),
      );
      const panel = await screen.findByRole("dialog", {
        name: "Jirapa Kaewmanee",
      });
      expect(valueOf(panel, "THB")).toBe("10.00");
      expect(valueOf(panel, "THB (2)")).toBe("5.00");
      expect(
        errors.mock.calls.filter((call) =>
          call.some((part) => String(part).includes("same key")),
        ),
      ).toEqual([]);
    } finally {
      errors.mockRestore();
    }
  });

  it("opening another account while the panel is open moves focus into it again", async () => {
    const user = userEvent.setup();
    renderPage();
    const list = await table();
    await user.click(
      within(list).getByRole("button", {
        name: "View MyCashback account of Somsak Thongdee",
      }),
    );
    const first = await screen.findByRole("dialog", {
      name: "Somsak Thongdee",
    });
    expect(document.activeElement).toBe(first);
    expect(
      within(first).getByRole("button", { name: "Close MyCashback account" }),
    ).toBeTruthy();

    await user.click(
      within(list).getByRole("button", {
        name: "View MyCashback account of Jirapa Kaewmanee",
      }),
    );
    const second = await screen.findByRole("dialog", {
      name: "Jirapa Kaewmanee",
    });
    expect(document.activeElement).toBe(second);
  });

  it("Esc closes the panel and focus returns to View", async () => {
    const user = userEvent.setup();
    renderPage();
    const list = await table();
    const view = within(list).getByRole("button", {
      name: "View MyCashback account of Somsak Thongdee",
    });
    await user.click(view);
    await screen.findByRole("dialog", { name: "Somsak Thongdee" });
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Somsak Thongdee" })).toBe(
        null,
      ),
    );
    expect(document.activeElement).toBe(view);
  });

  it("a frame that leaves the open account out closes the panel for good", async () => {
    const user = userEvent.setup();
    api.listMyCashbackUsers
      .mockReset()
      .mockImplementation((query) =>
        Promise.resolve(
          (query as { status?: string }).status === "banned"
            ? listOf([CHANIDA])
            : listOf([JIRAPA, SOMSAK, CHANIDA]),
        ),
      );
    renderPage();
    const list = await table();
    await user.click(
      within(list).getByRole("button", {
        name: "View MyCashback account of Somsak Thongdee",
      }),
    );
    await screen.findByRole("dialog", { name: "Somsak Thongdee" });

    const banned = await screen.findByRole("button", { name: /Banned\s*118/ });
    await user.click(banned);
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Somsak Thongdee" })).toBe(
        null,
      ),
    );
    // Back to every account: the panel stays closed.
    await user.click(banned);
    await waitFor(() =>
      expect(
        within(screen.getByRole("table")).getAllByRole("row"),
      ).toHaveLength(4),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("a filter whose read fails closes the panel for good too", async () => {
    const user = userEvent.setup();
    api.listMyCashbackUsers
      .mockReset()
      .mockImplementation((query) =>
        (query as { status?: string }).status === "banned"
          ? Promise.reject(apiError(503, "Database is busy"))
          : Promise.resolve(listOf([JIRAPA, SOMSAK, CHANIDA])),
      );
    renderPage();
    const list = await table();
    await user.click(
      within(list).getByRole("button", {
        name: "View MyCashback account of Somsak Thongdee",
      }),
    );
    await screen.findByRole("dialog", { name: "Somsak Thongdee" });

    const banned = await screen.findByRole("button", { name: /Banned\s*118/ });
    await user.click(banned);
    expect(
      await screen.findByText("Could not load the MyCashback accounts."),
    ).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();

    // Back to every account: nobody asked for the panel, so it stays shut.
    await user.click(banned);
    await waitFor(() =>
      expect(
        within(screen.getByRole("table")).getAllByRole("row"),
      ).toHaveLength(4),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("a new filter starts at page 1", () => {
  /** Next, then wait for the list to ask for page 2. */
  async function toPage2(user: ReturnType<typeof userEvent.setup>) {
    await user.click(screen.getByRole("button", { name: "Next" }));
    await waitFor(() => expect(lastListQuery()).toMatchObject({ page: 2 }));
  }

  it("a frame, the sort, a search and the page size each go back to page 1", async () => {
    const user = userEvent.setup();
    renderPage();
    await table();

    await toPage2(user);
    await user.click(
      await screen.findByRole("button", { name: /Banned\s*118/ }),
    );
    await waitFor(() =>
      expect(lastListQuery()).toMatchObject({ status: "banned", page: 1 }),
    );

    await toPage2(user);
    fireEvent.change(screen.getByRole("combobox", { name: "Sort" }), {
      target: { value: "balance" },
    });
    await waitFor(() =>
      expect(lastListQuery()).toMatchObject({ sort: "balance", page: 1 }),
    );

    await toPage2(user);
    await user.type(
      screen.getByRole("searchbox", { name: "Search MyCashback accounts" }),
      "aom",
    );
    await waitFor(() =>
      expect(lastListQuery()).toMatchObject({ search: "aom", page: 1 }),
    );

    await toPage2(user);
    fireEvent.change(screen.getByRole("combobox", { name: "Show" }), {
      target: { value: "50" },
    });
    await waitFor(() =>
      expect(lastListQuery()).toMatchObject({ limit: 50, page: 1 }),
    );
  });

  it("Show on page 1, where the list opens, reads page 1 again at the size picked (#5707)", async () => {
    renderPage();
    await table();
    expect(lastListQuery()).toMatchObject({ limit: 25, page: 1 });
    fireEvent.change(screen.getByRole("combobox", { name: "Show" }), {
      target: { value: "10" },
    });
    await waitFor(() =>
      expect(lastListQuery()).toMatchObject({ limit: 10, page: 1 }),
    );
  });

  it("a new search link while the page is open takes its search from page 1", async () => {
    const user = userEvent.setup();
    const { rerenderPage } = renderPage();
    await table();
    await toPage2(user);

    act(() => {
      window.history.pushState(
        null,
        "",
        `${LIST_PATH}?search=aom.chanida%40example.com`,
      );
    });
    rerenderPage();
    await waitFor(() =>
      expect(lastListQuery()).toMatchObject({
        search: "aom.chanida@example.com",
        page: 1,
      }),
    );
    expect(
      (
        screen.getByRole("searchbox", {
          name: "Search MyCashback accounts",
        }) as HTMLInputElement
      ).value,
    ).toBe("aom.chanida@example.com");
  });
});

describe("1C No match", () => {
  it("a search that matches nothing names it, and Clear search shows every account", async () => {
    const user = userEvent.setup();
    at({ search: "somchai.j@" });
    api.listMyCashbackUsers
      .mockReset()
      .mockImplementation((query) =>
        Promise.resolve(
          (query as { search: string }).search ? listOf([]) : listOf([SOMSAK]),
        ),
      );
    renderPage();
    expect(
      await screen.findByText("No MyCashback account matches"),
    ).toBeTruthy();
    expect(
      screen.getByText(
        'Nothing for "somchai.j@" in name, email, phone or MyCashback ID.',
      ),
    ).toBeTruthy();
    // Board 1C's words.
    expect(screen.queryByRole("button", { name: "Clear filters" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Clear search" }));
    await table();
    expect(lastListQuery()).toMatchObject({ search: "" });
    expect(
      (
        screen.getByRole("searchbox", {
          name: "Search MyCashback accounts",
        }) as HTMLInputElement
      ).value,
    ).toBe("");
  });

  it("Clear search keeps a pressed frame, which stays pressed on screen", async () => {
    const user = userEvent.setup();
    api.listMyCashbackUsers.mockReset().mockImplementation((query) => {
      const { search, status } = query as { search: string; status?: string };
      if (search) return Promise.resolve(listOf([]));
      return Promise.resolve(
        status === "banned"
          ? listOf([CHANIDA])
          : listOf([JIRAPA, SOMSAK, CHANIDA]),
      );
    });
    renderPage();
    await table();
    const banned = await screen.findByRole("button", { name: /Banned\s*118/ });
    await user.click(banned);
    await user.type(
      screen.getByRole("searchbox", { name: "Search MyCashback accounts" }),
      "nobody",
    );
    await user.click(
      await screen.findByRole("button", { name: "Clear search" }),
    );
    // The banned list again (read a moment ago, so the app's client reads
    // nothing), not every account.
    const list = await table();
    expect(within(list).getAllByRole("row")).toHaveLength(2);
    expect(within(list).getByText("Chanida Aom")).toBeTruthy();
    expect(banned.getAttribute("aria-pressed")).toBe("true");
    expect(searchBox().value).toBe("");
  });

  it("a search that matches only outside the pressed frame names both, and Show every status keeps the search", async () => {
    const user = userEvent.setup();
    // Support pressed Linked, then searched for an account that is not linked.
    api.listMyCashbackUsers.mockReset().mockImplementation((query) => {
      const { search, status } = query as { search: string; status?: string };
      if (search !== "gmail") {
        return Promise.resolve(listOf([JIRAPA, SOMSAK, CHANIDA]));
      }
      return Promise.resolve(status ? listOf([]) : listOf([JIRAPA]));
    });
    renderPage();
    await table();
    const linked = await screen.findByRole("button", {
      name: /^Linked to a GoGoCash member/,
    });
    await user.click(linked);
    await user.type(searchBox(), "gmail");
    expect(
      await screen.findByText(
        'Nothing for "gmail" among linked accounts. Show every status to search every account.',
      ),
    ).toBeTruthy();
    // Never "nothing for gmail" at all: the search did match, elsewhere.
    expect(
      screen.queryByText(/in name, email, phone or MyCashback ID/),
    ).toBeNull();
    expect(screen.getByRole("button", { name: "Clear search" })).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Show every status" }));
    const list = await table();
    expect(within(list).getByText("Jirapa Kaewmanee")).toBeTruthy();
    expect(lastListQuery()).toEqual({
      page: 1,
      limit: 25,
      search: "gmail",
      sort: "newest",
    });
    expect(linked.getAttribute("aria-pressed")).toBe("false");
    expect(searchBox().value).toBe("gmail");
  });

  it("while the read for every status runs, the last read's empty words do not speak for it", async () => {
    const user = userEvent.setup();
    let answer: (value: unknown) => void = () => {};
    api.listMyCashbackUsers.mockReset().mockImplementation((query) => {
      const { search, status } = query as { search: string; status?: string };
      if (search !== "gmail") {
        return Promise.resolve(listOf([JIRAPA, SOMSAK, CHANIDA]));
      }
      if (status) return Promise.resolve(listOf([]));
      return new Promise((resolve) => {
        answer = resolve;
      });
    });
    renderPage();
    await table();
    await user.click(
      await screen.findByRole("button", {
        name: /^Linked to a GoGoCash member/,
      }),
    );
    await user.type(searchBox(), "gmail");
    await user.click(
      await screen.findByRole("button", { name: "Show every status" }),
    );
    await waitFor(() =>
      expect(lastListQuery()).toEqual({
        page: 1,
        limit: 25,
        search: "gmail",
        sort: "newest",
      }),
    );
    // No "Nothing for gmail" before the read for every status answers.
    expect(screen.queryByText(/Nothing for "gmail"/)).toBeNull();
    expect(screen.getByText("Loading MyCashback accounts")).toBeTruthy();

    act(() => answer(listOf([JIRAPA])));
    expect(within(await table()).getByText("Jirapa Kaewmanee")).toBeTruthy();
  });

  it("a frame with no accounts offers Clear filters, which lets go of the frame", async () => {
    const user = userEvent.setup();
    api.listMyCashbackUsers
      .mockReset()
      .mockImplementation((query) =>
        Promise.resolve(
          (query as { status?: string }).status === "banned"
            ? listOf([])
            : listOf([JIRAPA, SOMSAK]),
        ),
      );
    renderPage();
    await table();
    const banned = await screen.findByRole("button", { name: /Banned\s*118/ });
    await user.click(banned);
    expect(
      await screen.findByText(
        "No account is banned. Clear the filters to see every account.",
      ),
    ).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Clear filters" }));
    // Every account again, from the read made a moment ago.
    const list = await table();
    expect(within(list).getAllByRole("row")).toHaveLength(3);
    expect(banned.getAttribute("aria-pressed")).toBe("false");
  });

  it("no accounts at all is not a no-match", async () => {
    api.listMyCashbackUsers.mockReset().mockResolvedValue(listOf([]));
    renderPage();
    expect(await screen.findByText("No MyCashback accounts yet")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Clear filters" })).toBeNull();
  });
});

describe("1D Loading", () => {
  it("draws grey frames and rows while both reads run", async () => {
    api.listMyCashbackUsers.mockReset().mockReturnValue(new Promise(() => {}));
    api.getMyCashbackUsersSummary
      .mockReset()
      .mockReturnValue(new Promise(() => {}));
    renderPage();
    expect(await screen.findByText("Loading the account counts")).toBeTruthy();
    expect(screen.getByText("Loading MyCashback accounts")).toBeTruthy();
    expect(
      screen
        .getByRole("region", { name: "MyCashback accounts" })
        .getAttribute("aria-busy"),
    ).toBe("true");
    expect(screen.queryByRole("table")).toBeNull();
  });
});

describe("1E Could not load", () => {
  it("says what did not load with the server's words, and Try again reads again", async () => {
    api.listMyCashbackUsers
      .mockReset()
      .mockRejectedValueOnce(apiError(503, "Database is busy"))
      .mockResolvedValue(listOf([SOMSAK]));
    renderPage();
    expect(
      await screen.findByText("Could not load the MyCashback accounts."),
    ).toBeTruthy();
    expect(screen.getByText("Database is busy")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await table();
    expect(api.listMyCashbackUsers).toHaveBeenCalledTimes(2);
  });

  it("with no reason from the server, it says no answer came back", async () => {
    api.listMyCashbackUsers.mockReset().mockRejectedValue(new Error(""));
    renderPage();
    expect(
      await screen.findByText("Could not load. No answer came back."),
    ).toBeTruthy();
    expect(
      screen.queryByText("The server did not answer. Try again in a moment."),
    ).toBeNull();
  });
});

describe("MyCashback users error kit (#5710 E5)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  async function listAlert() {
    renderPage();
    const section = await screen.findByRole("region", {
      name: "MyCashback accounts",
    });
    return within(section).findByRole("alert");
  }

  it.each([
    [
      "403",
      403,
      "You cannot read these accounts.",
      "You cannot read these accounts.",
    ],
    ["401", 401, "jwt expired", "Your session ended."],
    ["404", 404, "Missing", "It was moved or removed."],
    ["409", 409, "The list changed", "Someone changed it since you opened it."],
    [
      "422",
      422,
      "search must be shorter",
      "Could not load. The server did not accept the request.",
    ],
  ] as const)(
    "a %s on the list is drawn by the kit",
    async (_name, status, server, shown) => {
      api.listMyCashbackUsers
        .mockReset()
        .mockRejectedValue(apiError(status, server));
      const alert = await listAlert();
      expect(alert).toHaveTextContent(shown);
      if (status === 403) {
        expect(alert.className).toContain("text-ggc-ink-muted");
        expect(alert).toHaveTextContent(server);
      }
      if (status === 401) {
        expect(alert).toHaveTextContent("Sign in again.");
        expect(alert.textContent).not.toContain("jwt expired");
        expect(
          screen.getByRole("link", { name: /Sign in/ }).getAttribute("href"),
        ).toBeTruthy();
      }
      expect(document.activeElement).not.toBe(document.body);
      if (status === 404) {
        const line = alert.parentElement?.parentElement as HTMLElement;
        expect(
          within(line)
            .getByRole("link", { name: "Back to the list" })
            .getAttribute("href"),
        ).toBe(LIST_HREF);
      }
      if (status === 409) {
        fireEvent.click(screen.getByRole("button", { name: "Reload" }));
        await waitFor(() =>
          expect(api.listMyCashbackUsers).toHaveBeenCalledTimes(2),
        );
      }
      const offersRetry = status === 401;
      expect(screen.queryByRole("button", { name: "Try again" }) !== null).toBe(
        offersRetry,
      );
    },
  );

  it("a 5xx on the list shows the server problem and the Ref outside the alert", async () => {
    api.listMyCashbackUsers
      .mockReset()
      .mockRejectedValue(
        apiError(500, "Database is busy", { "x-request-id": REF_ID }),
      );
    const alert = await listAlert();
    expect(alert).toHaveTextContent(
      "Could not load. The server had a problem.",
    );
    expect(alert).toHaveTextContent("Database is busy");
    expect(alert.textContent).not.toContain(REF_ID);
    expect(screen.getByText(`Ref: ${REF_ID}`)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    expect(document.activeElement).not.toBe(document.body);
  });

  it("offline on the list says you are offline and is not an alert", async () => {
    vi.stubGlobal("navigator", { ...navigator, onLine: false });
    api.listMyCashbackUsers.mockReset().mockRejectedValue(new Error("offline"));
    renderPage();
    expect(await screen.findByText("You are offline.")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(document.activeElement).not.toBe(document.body);
  });

  it("a 429 on the list stays in the status region that was already there", async () => {
    let rejectRead: ((error: unknown) => void) | undefined;
    api.listMyCashbackUsers.mockReset().mockReturnValue(
      new Promise((_resolve, reject) => {
        rejectRead = reject;
      }),
    );
    renderPage();
    await screen.findByText("Loading MyCashback accounts");
    const section = screen.getByRole("region", { name: "MyCashback accounts" });
    // The kit lines' status regions are empty until a wait arrives. The counts
    // line has one of its own, so take them all: the wait must land in one
    // that was already there. (The loading block's status goes, as it should.)
    const before = within(section)
      .getAllByRole("status")
      .filter((node) => node.textContent?.trim() === "");
    expect(before.length).toBeGreaterThan(0);
    const search = screen.getByRole("searchbox", {
      name: "Search MyCashback accounts",
    });
    search.focus();
    await act(async () => {
      rejectRead?.(apiError(429, "Slow down", { "retry-after": "3" }));
    });
    // The reject is deferred: React Query may settle after act. waitFor
    // until the wait lands in a status region that was already mounted —
    // that is the kit contract, not a remount. Same shape as ProductAccess /
    // Membership / MemberWallet rate-limit waits.
    await waitFor(() =>
      expect(
        before.some((node) =>
          node.textContent?.includes("Too many requests right now."),
        ),
      ).toBe(true),
    );
    expect(before.every((node) => node.isConnected)).toBe(true);
    expect(document.activeElement).toBe(search);
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("counts that are refused leave the list up and offer no Try again", async () => {
    api.getMyCashbackUsersSummary
      .mockReset()
      .mockRejectedValue(apiError(403, "Counts are closed to you."));
    renderPage();
    await table();
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Counts are closed to you.");
    expect(alert.className).toContain("text-ggc-ink-muted");
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(document.activeElement).not.toBe(document.body);
  });

  it("a linked member 404 offers Back to the list and keeps the account panel", async () => {
    const user = userEvent.setup();
    api.fetcherPost
      .mockReset()
      .mockRejectedValue(apiError(404, "Member is gone"));
    renderPage();
    const list = await table();
    await user.click(
      within(list).getByRole("button", {
        name: "View MyCashback account of Somsak Thongdee",
      }),
    );
    const panel = await screen.findByRole("dialog", {
      name: "Somsak Thongdee",
    });
    const card = within(panel).getByRole("group", { name: "Linked member" });
    const alert = await within(card).findByRole("alert");
    expect(alert).toHaveTextContent("It was moved or removed.");
    expect(
      within(card)
        .getByRole("link", { name: "Back to the list" })
        .getAttribute("href"),
    ).toBe(LIST_HREF);
    expect(
      within(card).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
    expect(
      within(panel).getByRole("link", { name: "Open member" }),
    ).toBeTruthy();
  });
});

describe("permissions", () => {
  it("a viewer (analyst) reads the page and sees no edit or decision control", async () => {
    perms.role = "viewer";
    perms.apiRole = "viewer";
    const user = userEvent.setup();
    renderPage();
    const list = await table();
    expect(within(list).getAllByRole("row")).toHaveLength(4);

    await user.click(
      within(list).getByRole("button", {
        name: "View MyCashback account of Somsak Thongdee",
      }),
    );
    await screen.findByRole("dialog", { name: "Somsak Thongdee" });
    // The frames are filters, not decisions: they are left out.
    const names = screen
      .getAllByRole("button")
      .filter((button) => !button.hasAttribute("aria-pressed"))
      .map((button) => button.getAttribute("aria-label") ?? button.textContent)
      .filter((name): name is string => Boolean(name));
    expect(names.filter((name) => EDIT_CONTROL.test(name))).toEqual([]);
  });

  it("a refused read shows the server's words", async () => {
    perms.role = "viewer";
    perms.apiRole = "viewer";
    api.listMyCashbackUsers
      .mockReset()
      .mockRejectedValue(
        apiError(403, "You do not have permission to view MyCashback users"),
      );
    renderPage();
    expect(
      await screen.findByText(
        "You do not have permission to view MyCashback users",
      ),
    ).toBeTruthy();
  });

  it("an admin outside head office is told why, and nothing is read", async () => {
    perms.countrySet = ["TH"];
    renderPage();
    expect(
      await screen.findByText("MyCashback accounts are for head office"),
    ).toBeTruthy();
    expect(
      screen.getByText(
        "Accounts from the old MyCashback app have no country, so only a head office admin sees them.",
      ),
    ).toBeTruthy();
    expect(api.listMyCashbackUsers).not.toHaveBeenCalled();
    expect(api.getMyCashbackUsersSummary).not.toHaveBeenCalled();
    // No control that reads nothing: no frames, no grey frames that never
    // finish, no Search, no Sort, no sort caption.
    expect(screen.queryByRole("button", { name: /Banned/ })).toBeNull();
    expect(screen.queryByText("Loading the account counts")).toBeNull();
    expect(screen.queryByRole("search")).toBeNull();
    expect(screen.queryByRole("searchbox")).toBeNull();
    expect(screen.queryByRole("combobox", { name: "Sort" })).toBeNull();
    expect(screen.queryByText("Newest first.")).toBeNull();
  });
});

describe("MyCashback users: stacked cards below 768px (#5707 S12)", () => {
  afterEach(unstubPhoneWidth);

  it("at 390px > each account is a card headed by its name and MyCashback ID, with its status beside the heading, email, phone and balance as its facts, and View in its action group, and no table", async () => {
    stubPhoneWidth(390);
    const { container } = renderPage();
    await screen.findByRole("list", { name: "MyCashback users" });
    expect(screen.queryByRole("table")).toBeNull();
    const headings = cardHeadings(container, "MyCashback users");
    expect(headings).toContain(
      `MyCashback account of Somsak Thongdee, ${SOMSAK._id}`,
    );
    const card = cardParts(
      cardNamed(
        container,
        "MyCashback users",
        `MyCashback account of Somsak Thongdee, ${SOMSAK._id}`,
      ),
    );
    // Under the list's h2 title.
    expect(card.level).toBe(3);
    expect(card.status?.textContent).toMatch(/\S/);
    expect(card.facts).toEqual(["Email", "Phone", "Balance"]);
    // The Member column (name and ID with Copy) sits under More details.
    expect(card.more).toEqual(["Member"]);
    expect(
      card.action("View MyCashback account of Somsak Thongdee"),
    ).toBeTruthy();
  });

  it("at 1280px > the table, not cards", async () => {
    stubPhoneWidth(1280);
    renderPage();
    expect(await table()).toBeTruthy();
    expect(screen.queryByRole("list", { name: "MyCashback users" })).toBeNull();
  });
});

describe("MyCashback users keeps its view in the address (#5707 S13)", () => {
  const SOMSAK_VIEW = "View MyCashback account of Somsak Thongdee";
  const manyAccounts = () =>
    api.listMyCashbackUsers
      .mockReset()
      .mockResolvedValue(listOf([JIRAPA, SOMSAK, CHANIDA], 48310));

  it("a deep link restores the frame, the sort, the page and the size", async () => {
    at({ status: "banned", sort: "balance", page: "2", size: "10" });
    renderPage();
    await table();
    await waitFor(() =>
      expect(lastListQuery()).toMatchObject({
        status: "banned",
        sort: "balance",
        page: 2,
        limit: 10,
      }),
    );
    expect(screen.getByRole("combobox", { name: "Sort" })).toHaveValue(
      "balance",
    );
    expect(address()).toBe(
      `${LIST_PATH}?status=banned&sort=balance&page=2&size=10`,
    );
  });

  it("a frame, Sort, Next and Show rewrite this entry; newest first and Show 25 are never written", async () => {
    manyAccounts();
    const user = userEvent.setup();
    renderPage();
    await table();
    const before = window.history.length;
    await user.click(screen.getByRole("button", { name: "Next" }));
    await waitFor(() => expect(address()).toBe(`${LIST_PATH}?page=2`));
    await user.click(
      await screen.findByRole("button", { name: /Banned\s*118/ }),
    );
    await waitFor(() => expect(address()).toBe(`${LIST_PATH}?status=banned`));
    await user.selectOptions(
      screen.getByRole("combobox", { name: "Sort" }),
      "balance",
    );
    await waitFor(() =>
      expect(address()).toBe(`${LIST_PATH}?status=banned&sort=balance`),
    );
    await user.selectOptions(screen.getByLabelText("Show"), "50");
    await waitFor(() =>
      expect(address()).toBe(`${LIST_PATH}?status=banned&sort=balance&size=50`),
    );
    await user.selectOptions(screen.getByLabelText("Show"), "25");
    await user.selectOptions(
      screen.getByRole("combobox", { name: "Sort" }),
      "newest",
    );
    await user.click(screen.getByRole("button", { name: /Banned\s*118/ }));
    await waitFor(() => expect(address()).toBe(LIST_PATH));
    expect(window.history.length).toBe(before);
  });

  it("typed search words are never written, and the handed-over search=<id> and ref= stay through every change", async () => {
    manyAccounts();
    const handed = `${SOMSAK._id}`;
    at({ search: handed, ref: "abcdef0123456789", kept: "1" });
    const user = userEvent.setup();
    renderPage();
    await table();
    await user.type(
      screen.getByRole("searchbox", { name: "Search MyCashback accounts" }),
      "jirapa",
    );
    await waitFor(() =>
      expect(lastListQuery()).toMatchObject({ search: `${handed}jirapa` }),
    );
    await user.click(
      await screen.findByRole("button", { name: /Banned\s*118/ }),
    );
    await user.selectOptions(
      screen.getByRole("combobox", { name: "Sort" }),
      "balance",
    );
    await waitFor(() =>
      expect(address()).toBe(
        `${LIST_PATH}?search=${handed}&ref=abcdef0123456789&kept=1&status=banned&sort=balance`,
      ),
    );
    expect(address()).not.toContain("jirapa");
  });

  it("View puts the open account id in the address as a new entry, and Escape closes it", async () => {
    at({ status: "linked" });
    const user = userEvent.setup();
    renderPage();
    const list = await table();
    const before = window.history.length;
    await user.click(within(list).getByRole("button", { name: SOMSAK_VIEW }));
    await screen.findByRole("dialog", { name: "Somsak Thongdee" });
    expect(address()).toBe(`${LIST_PATH}?status=linked&open=${SOMSAK._id}`);
    expect(window.history.length).toBe(before + 1);
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(address()).toBe(`${LIST_PATH}?status=linked`));
  });

  it("a deep link opens the account from the rows on screen", async () => {
    at({ open: SOMSAK._id });
    renderPage();
    expect(
      await screen.findByRole("dialog", { name: "Somsak Thongdee" }),
    ).toBeTruthy();
    expect(address()).toBe(`${LIST_PATH}?open=${SOMSAK._id}`);
  });

  it("drops an open id that is not in the rows, and a malformed one, and reads no account for it", async () => {
    at({ open: "5f7c0e93a1d4b28f6c3effff", kept: "1" });
    renderPage();
    await table();
    await waitFor(() => expect(address()).toBe(`${LIST_PATH}?kept=1`));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(api.fetcherPost).not.toHaveBeenCalled();
    cleanup();
    at({ open: "somsak.t@example.com" });
    renderPage();
    await table();
    await waitFor(() => expect(address()).toBe(LIST_PATH));
  });

  it("an open account that a new frame no longer lists closes, and leaves the address", async () => {
    at({ open: SOMSAK._id });
    api.listMyCashbackUsers
      .mockReset()
      .mockImplementation((query) =>
        Promise.resolve(
          (query as { status?: string }).status === "banned"
            ? listOf([CHANIDA])
            : listOf([JIRAPA, SOMSAK, CHANIDA]),
        ),
      );
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole("dialog", { name: "Somsak Thongdee" });
    await user.click(
      await screen.findByRole("button", { name: /Banned\s*118/ }),
    );
    await waitFor(() => expect(address()).toBe(`${LIST_PATH}?status=banned`));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("a search typed on page 2 reads page 1 on its first read", async () => {
    manyAccounts();
    at({ page: "2" });
    renderPage();
    await table();
    await waitFor(() => expect(lastListQuery()).toMatchObject({ page: 2 }));
    lagAddress();
    api.listMyCashbackUsers.mockClear();
    fireEvent.change(
      screen.getByRole("searchbox", { name: "Search MyCashback accounts" }),
      { target: { value: "jirapa" } },
    );
    await waitFor(() =>
      expect(lastListQuery()).toMatchObject({ search: "jirapa" }),
    );
    for (const [query] of api.listMyCashbackUsers.mock.calls) {
      expect(query).toMatchObject({ page: 1 });
    }
    await act(() => pause(10));
    expect(address()).toBe(LIST_PATH);
  });

  it("strips a bad frame, sort and size, keeps the handoff and other keys", async () => {
    at({
      status: "somsak",
      sort: "name",
      size: "15",
      page: "1",
      search: "abc",
      kept: "1",
    });
    renderPage();
    await table();
    await waitFor(() =>
      expect(address()).toBe(`${LIST_PATH}?search=abc&kept=1`),
    );
  });

  it("a deep link past the last page steps back to page 1", async () => {
    api.listMyCashbackUsers
      .mockReset()
      .mockImplementation((query) =>
        Promise.resolve(
          (query as { page: number }).page > 1
            ? listOf([], 3)
            : listOf([JIRAPA, SOMSAK, CHANIDA]),
        ),
      );
    at({ page: "5", kept: "1" });
    renderPage();
    await waitFor(() => expect(address()).toBe(`${LIST_PATH}?kept=1`));
    await table();
  });

  it("Clear filters drops the frame, keeps the handoff", async () => {
    at({ status: "banned", search: "zzz", kept: "1" });
    api.listMyCashbackUsers.mockReset().mockResolvedValue(listOf([]));
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole("button", { name: "Show every status" }),
    );
    await waitFor(() =>
      expect(address()).toBe(`${LIST_PATH}?search=zzz&kept=1`),
    );
  });
});
