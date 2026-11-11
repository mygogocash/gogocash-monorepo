// @vitest-environment happy-dom
import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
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

import { makeQueryClient } from "@/lib/query/queryClient";
import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";
import {
  PHONE_WIDTH,
  stubViewportWidth,
} from "@/redesign/testing/narrowViewport";
import { stackedCard } from "@/redesign/testing/stackedCards";

import { formatDateTimeParts } from "../format";

import MemberLoginPage from "./MemberLoginPage";
import { memberLinks } from "./memberLinks";

const h = vi.hoisted(() => ({
  getTrackingLinks: vi.fn(),
  getMemberSignIns: vi.fn(),
}));

vi.mock("@/lib/api/adminModulesApi", () => ({
  getTrackingLinks: h.getTrackingLinks,
}));

vi.mock("@/lib/api/adminV2MembersQuestApi", () => ({
  getMemberSignIns: h.getMemberSignIns,
}));

// The first rows of the mock API's u1 (`mockAdminV2MembersQuest.ts`), as the
// sign-in read sends them: UTC instants, newest first.
const ROWS = [
  {
    at: "2026-10-28T02:15:00.000Z",
    action: "sign_in",
    authMethod: "line",
    ip: "203.0.113.24",
    ipTrusted: true,
    platform: "ios",
    appVersion: "3.12.0",
  },
  {
    at: "2026-10-27T17:05:00.000Z",
    action: "sign_in",
    authMethod: "firebase",
    ip: "198.51.100.7",
    ipTrusted: false,
    platform: "web",
    appVersion: null,
  },
  {
    at: "2026-10-12T08:00:00.000Z",
    action: "sign_in",
    authMethod: "telegram_miniapp",
    ip: "2001:db8::1",
    ipTrusted: true,
    platform: null,
    appVersion: null,
  },
];

/** Page 1 of 3: the read answers 20 a page by default. */
const PAGE_ONE = {
  data: ROWS,
  meta: { total: 45, page: 1, limit: 25, totalPages: 2 },
};
const EMPTY = {
  data: [],
  meta: { total: 0, page: 1, limit: 25, totalPages: 0 },
};

/** The admin client rejects with the response itself (`lib/axios/client.ts`). */
function apiError(status: number, message: string) {
  return {
    status,
    data: {
      statusCode: status,
      message,
      timestamp: "2026-10-28T03:00:00.000Z",
      path: "/admin/members/u1/sign-ins",
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  // 28/10/2026 at 10:00 in Bangkok: the last 30 Bangkok days start 29/09.
  vi.setSystemTime(new Date("2026-10-28T03:00:00.000Z"));
  h.getMemberSignIns.mockResolvedValue(PAGE_ONE);
  h.getTrackingLinks.mockResolvedValue({
    data: [
      {
        id: "t1",
        userId: "u1",
        email: "s@example.com",
        source: "involve_xtra_click",
        offerId: 7,
        offerName: "Lazada",
        deeplink: "https://invl.me/cl000002",
        clicks: 2,
        lastClickAt: "2026-10-09T12:44:00.000Z",
        createDate: "2026-10-09T12:40:00.000Z",
        updateDate: "2026-10-09T12:44:00.000Z",
      },
    ],
    page: 1,
    limit: 5,
    total: 1,
    totalPages: 1,
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

function renderPage(client: QueryClient = makeQueryClient()) {
  // Retries come at once here, so a retry the page allowed would show in the call count.
  client.setDefaultOptions({
    queries: { ...client.getDefaultOptions().queries, retryDelay: 0 },
  });
  return render(
    <QueryClientProvider client={client}>
      <MemberLoginPage
        userId="u1"
        heading="Somchai Jaidee"
        chip={{ initials: "SJ", text: "Somchai Jaidee · somchai.p" }}
        links={memberLinks("u1", null, true)}
      />
    </QueryClientProvider>,
  );
}

const lastQuery = () => h.getMemberSignIns.mock.calls.at(-1)?.[1];
/** The page the sign-in pager marks as current. */
const currentPage = () =>
  within(logPager()).getByText(
    (_, element) => element?.getAttribute("aria-current") === "page",
  ).textContent;
const logPager = () =>
  screen.getByRole("navigation", { name: "User log pages" });

describe("MemberLoginPage as board 7A draws it (owner, 25 Oct 2026)", () => {
  it("user log > the last 30 Bangkok days from the sign-in log, newest first, in Bangkok time (#3478)", async () => {
    renderPage();
    expect(
      screen.getByRole("heading", {
        level: 1,
        name: "Login and tracking history",
      }),
    ).toBeTruthy();
    const table = await screen.findByRole("table", { name: "User log" });
    expect(h.getMemberSignIns).toHaveBeenCalledWith("u1", {
      from: "2026-09-29",
      page: 1,
      limit: 25,
    });
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((cell) => cell.textContent),
    ).toEqual(["Date and time (Bangkok)", "Action", "IP", "App"]);
    expect(
      within(table)
        .getAllByRole("row")
        .slice(1)
        .map((row) =>
          within(row)
            .getAllByRole("cell")
            .map((cell) => cell.textContent),
        ),
    ).toEqual([
      ["28/10/202609:15", "Sign in · LINE", "203.0.113.24", "iOS · 3.12.0"],
      [
        "28/10/202600:05",
        "Sign in · Firebase",
        "198.51.100.7Unverified",
        "Web",
      ],
      [
        "12/10/202615:00",
        "Sign in · Telegram mini app",
        "2001:db8::1",
        "Not reported",
      ],
    ]);
    expect(screen.getByText("45 sign-ins, newest first")).toBeTruthy();
    expect(
      screen.getByText(
        "Times are Bangkok time. Firebase is the app's own sign-in: Google, Apple, Facebook, phone or email. Each sign-in is kept for 90 days.",
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "More filters" })).toBeNull();
  });

  it("pages > Next asks for page 2; a new date starts again at page 1, and All time sends no start day (#3478)", async () => {
    renderPage();
    await screen.findByRole("table", { name: "User log" });
    fireEvent.click(within(logPager()).getByRole("button", { name: "Next" }));
    await waitFor(() =>
      expect(lastQuery()).toEqual({ from: "2026-09-29", page: 2, limit: 25 }),
    );
    fireEvent.change(screen.getByRole("combobox", { name: "Date" }), {
      target: { value: "All time" },
    });
    await waitFor(() => expect(lastQuery()).toEqual({ page: 1, limit: 25 }));
  });

  it("pages > a round trip back to an earlier date starts again at page 1, read again (#3478)", async () => {
    renderPage();
    await screen.findByRole("table", { name: "User log" });
    fireEvent.click(within(logPager()).getByRole("button", { name: "Next" }));
    await waitFor(() => expect(lastQuery()?.page).toBe(2));
    await screen.findByRole("table", { name: "User log" });
    fireEvent.change(screen.getByRole("combobox", { name: "Date" }), {
      target: { value: "All time" },
    });
    await waitFor(() => expect(lastQuery()).toEqual({ page: 1, limit: 25 }));
    await screen.findByRole("table", { name: "User log" });
    fireEvent.change(screen.getByRole("combobox", { name: "Date" }), {
      target: { value: "Last 30 days" },
    });
    await waitFor(() =>
      expect(lastQuery()).toEqual({ from: "2026-09-29", page: 1, limit: 25 }),
    );
    await screen.findByRole("table", { name: "User log" });
    expect(currentPage()).toBe("1");
  });

  it("pages > a new page size starts again at page 1 (#3478)", async () => {
    renderPage();
    await screen.findByRole("table", { name: "User log" });
    fireEvent.click(within(logPager()).getByRole("button", { name: "Next" }));
    await waitFor(() => expect(lastQuery()?.page).toBe(2));
    await screen.findByRole("table", { name: "User log" });
    fireEvent.change(within(logPager()).getByRole("combobox"), {
      target: { value: "50" },
    });
    await waitFor(() =>
      expect(lastQuery()).toEqual({ from: "2026-09-29", page: 1, limit: 50 }),
    );
  });

  it("search > an IP or its start goes to the API trimmed once typing pauses, from page 1 (#3478)", async () => {
    renderPage();
    await screen.findByRole("table", { name: "User log" });
    fireEvent.click(within(logPager()).getByRole("button", { name: "Next" }));
    await waitFor(() => expect(lastQuery()?.page).toBe(2));
    fireEvent.change(
      screen.getByRole("searchbox", { name: "Search user log" }),
      { target: { value: " 203.0.113. " } },
    );
    await waitFor(() =>
      expect(lastQuery()).toEqual({
        from: "2026-09-29",
        ip: "203.0.113.",
        page: 1,
        limit: 25,
      }),
    );
  });

  it("search > clearing a search starts again at page 1, not at the page picked before it (#3478)", async () => {
    renderPage();
    await screen.findByRole("table", { name: "User log" });
    fireEvent.click(within(logPager()).getByRole("button", { name: "Next" }));
    await waitFor(() => expect(lastQuery()?.page).toBe(2));
    const box = screen.getByRole("searchbox", { name: "Search user log" });
    fireEvent.change(box, { target: { value: "203." } });
    await waitFor(() =>
      expect(lastQuery()).toEqual({
        from: "2026-09-29",
        ip: "203.",
        page: 1,
        limit: 25,
      }),
    );
    fireEvent.change(box, { target: { value: "" } });
    await waitFor(() =>
      expect(lastQuery()).toEqual({ from: "2026-09-29", page: 1, limit: 25 }),
    );
    await screen.findByRole("table", { name: "User log" });
    expect(currentPage()).toBe("1");
  });

  it("search > keystrokes inside the pause make one read, for the whole text (#3478)", async () => {
    renderPage();
    await screen.findByRole("table", { name: "User log" });
    const box = screen.getByRole("searchbox", { name: "Search user log" });
    for (const value of ["2", "20", "203", "203."]) {
      fireEvent.change(box, { target: { value } });
    }
    await waitFor(() => expect(lastQuery()?.ip).toBe("203."));
    expect(h.getMemberSignIns.mock.calls.map((call) => call[1]?.ip)).toEqual([
      undefined,
      "203.",
    ]);
  });

  it("none > with a filter, says nothing matches; with All time and no search, the board's empty box, the filters still there (#3478)", async () => {
    h.getMemberSignIns.mockResolvedValue(EMPTY);
    renderPage();
    expect(
      await screen.findByText("No sign-ins match these filters."),
    ).toBeTruthy();
    fireEvent.change(screen.getByRole("combobox", { name: "Date" }), {
      target: { value: "All time" },
    });
    expect(await screen.findByText("No login history yet")).toBeTruthy();
    expect(screen.queryByText("No sign-ins match these filters.")).toBeNull();
    expect(
      screen.getByRole("searchbox", { name: "Search user log" }),
    ).toBeTruthy();
    expect(screen.queryByRole("table", { name: "User log" })).toBeNull();
  });

  it("refused > the API's own words, and no Try again: a 403 does not change on a retry (#3478)", async () => {
    h.getMemberSignIns.mockRejectedValue(
      apiError(403, "This record is outside your assigned markets."),
    );
    renderPage();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain(
      "This record is outside your assigned markets.",
    );
    expect(alert.textContent?.startsWith("Could not load the sign-ins.")).toBe(
      true,
    );
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(screen.getByText("HTTP 403")).toBeTruthy();
    expect(document.activeElement).not.toBe(document.body);
    expect(h.getMemberSignIns).toHaveBeenCalledTimes(1);
  });

  it("refused search > the API's 400 words in place of the list (#3478)", async () => {
    h.getMemberSignIns.mockImplementation(
      async (_userId: string, query: { ip?: string }) => {
        if (query.ip) {
          throw apiError(
            400,
            "Search by an IP address or its start, for example 203.0.113.",
          );
        }
        return PAGE_ONE;
      },
    );
    renderPage();
    await screen.findByRole("table", { name: "User log" });
    fireEvent.change(
      screen.getByRole("searchbox", { name: "Search user log" }),
      { target: { value: "203.0.113.x" } },
    );
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(
      "Could not load. The server did not accept the request.",
    );
    expect(alert).toHaveTextContent(
      "Search by an IP address or its start, for example 203.0.113.",
    );
    expect(alert.textContent?.startsWith("Could not load the sign-ins.")).toBe(
      true,
    );
    expect(screen.queryByRole("table", { name: "User log" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("error > says it could not load, and Try again reads again (#3478)", async () => {
    h.getMemberSignIns.mockRejectedValue(
      apiError(500, "Internal server error"),
    );
    renderPage();
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(
      "Could not load. The server had a problem.",
    );
    expect(alert.textContent?.startsWith("Could not load the sign-ins.")).toBe(
      true,
    );
    expect(screen.queryByText("Internal server error")).toBeNull();
    // Never retried behind the admin's back: one read until Try again.
    expect(h.getMemberSignIns).toHaveBeenCalledTimes(1);
    h.getMemberSignIns.mockResolvedValue(PAGE_ONE);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await screen.findByRole("table", { name: "User log" });
    expect(h.getMemberSignIns).toHaveBeenCalledTimes(2);
  });

  it("every visit > a visit that starts while the last one's page is still cached reads again (#3478)", async () => {
    const client = makeQueryClient();
    const first = renderPage(client);
    await screen.findByRole("table", { name: "User log" });
    first.unmount();
    renderPage(client);
    await waitFor(() => expect(h.getMemberSignIns).toHaveBeenCalledTimes(2));
  });

  it("every visit > a later visit shows no row and no count from the last one before its own answer (#3478)", async () => {
    const client = makeQueryClient();
    const first = renderPage(client);
    await screen.findByRole("table", { name: "User log" });
    first.unmount();
    // The admin comes back later: the last visit's page has let go by then.
    await new Promise((resolve) => setTimeout(resolve, 0));
    let answer: (value: typeof PAGE_ONE) => void = () => {};
    h.getMemberSignIns.mockImplementation(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    );
    renderPage(client);
    await waitFor(() => expect(h.getMemberSignIns).toHaveBeenCalledTimes(2));
    expect(screen.getByText("Loading…")).toBeTruthy();
    expect(screen.queryByRole("table", { name: "User log" })).toBeNull();
    expect(screen.queryByText("45 sign-ins, newest first")).toBeNull();
    await act(async () => {
      answer(PAGE_ONE);
    });
    expect(await screen.findByRole("table", { name: "User log" })).toBeTruthy();
  });

  it("every visit > a refused visit shows the refusal alone, with no count from the last read (#3478)", async () => {
    const client = makeQueryClient();
    const first = renderPage(client);
    await screen.findByRole("table", { name: "User log" });
    first.unmount();
    h.getMemberSignIns.mockRejectedValue(
      apiError(403, "This record is outside your assigned markets."),
    );
    renderPage(client);
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain(
      "This record is outside your assigned markets.",
    );
    expect(alert.textContent?.startsWith("Could not load the sign-ins.")).toBe(
      true,
    );
    expect(screen.queryByText("45 sign-ins, newest first")).toBeNull();
    expect(screen.queryByRole("table", { name: "User log" })).toBeNull();
  });

  it("tracking > the links this member opened, 25 to a page", async () => {
    renderPage();
    const table = await screen.findByRole("table", {
      name: "Tracking links from offers, shops & brands",
    });
    expect(within(table).getByText("Involve Xtra (tap)")).toBeTruthy();
    expect(within(table).getByText("Lazada")).toBeTruthy();
    expect(h.getTrackingLinks).toHaveBeenCalledWith({
      userId: "u1",
      page: 1,
      limit: 25,
    });
  });

  it("tracking refused > the server's words in one announced line, and no Try again, while the user log still loads (#5363)", async () => {
    h.getTrackingLinks.mockRejectedValue(
      apiError(403, "This record is outside your assigned markets."),
    );
    renderPage();
    await screen.findByRole("table", { name: "User log" });
    const block = screen
      .getByRole("heading", {
        name: "Tracking links from offers, shops & brands",
      })
      .closest("section") as HTMLElement;
    const alert = await within(block).findByRole("alert");
    expect(alert.textContent).toContain(
      "This record is outside your assigned markets.",
    );
    expect(
      alert.textContent?.startsWith("Could not load the tracking links."),
    ).toBe(true);
    expect(
      within(block).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
    expect(within(block).getByText("HTTP 403")).toBeTruthy();
  });

  it("tracking refused after Try again > focus moves from the gone Try again to the server's words, never the page body (#5363)", async () => {
    h.getTrackingLinks
      .mockRejectedValueOnce(apiError(500, "Internal server error"))
      .mockRejectedValueOnce(
        apiError(403, "This record is outside your assigned markets."),
      );
    const user = userEvent.setup();
    // The test client, so the 500 is not retried behind the admin's back.
    renderPage(makeTestQueryClient());
    const block = (
      await screen.findByRole("heading", {
        name: "Tracking links from offers, shops & brands",
      })
    ).closest("section") as HTMLElement;
    await user.click(
      await within(block).findByRole("button", { name: "Try again" }),
    );
    const alert = await within(block).findByRole("alert");
    expect(alert.textContent).toContain(
      "This record is outside your assigned markets.",
    );
    expect(
      alert.textContent?.startsWith("Could not load the tracking links."),
    ).toBe(true);
    expect(alert).toHaveAttribute("tabindex", "-1");
    expect(document.activeElement).toBe(alert);
  });
});

describe("MemberLoginPage below 768px (#5707 S12)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const LINK = {
    id: "t1",
    userId: "u1",
    email: "s@example.com",
    source: "involve_xtra_click",
    offerId: 7,
    offerName: "Lazada",
    deeplink: "https://invl.me/cl000002",
    clicks: 2,
    lastClickAt: "2026-10-09T12:44:00.000Z",
    createDate: "2026-10-09T12:40:00.000Z",
    updateDate: "2026-10-09T12:44:00.000Z",
  };

  /** "Tracking link <source> [shop] <date> <time>", in the viewer's zone. */
  const linkTitle = (shop: string, createDate: string) => {
    const when = formatDateTimeParts(createDate);
    return ["Tracking link Involve Xtra (tap)", shop, when.date, when.time]
      .filter(Boolean)
      .join(" ");
  };

  it("user log > a card per sign-in headed by what, when (Bangkok) and from where, with the IP and app", async () => {
    stubViewportWidth(PHONE_WIDTH);
    renderPage();
    const list = await screen.findByRole("list", { name: "User log" });
    expect(screen.queryByRole("table", { name: "User log" })).toBeNull();
    expect(within(list).getAllByRole("listitem")).toHaveLength(3);
    const line = stackedCard(
      list,
      "Sign in · LINE at 28/10/2026 09:15 from 203.0.113.24",
    );
    expect(line.fact("ip").textContent).toBe("203.0.113.24");
    expect(line.fact("app").textContent).toBe("iOS · 3.12.0");
    const web = stackedCard(
      list,
      "Sign in · Firebase at 28/10/2026 00:05 from 198.51.100.7",
    );
    expect(within(web.fact("ip")).getByText("Unverified")).toBeTruthy();
  });

  it("tracking > two links for one shop on one day and a link with no shop each get their own title", async () => {
    stubViewportWidth(PHONE_WIDTH);
    h.getTrackingLinks.mockResolvedValue({
      data: [
        LINK,
        { ...LINK, id: "t2", createDate: "2026-10-09T12:52:00.000Z" },
        {
          ...LINK,
          id: "t3",
          offerName: "  ",
          createDate: "2026-10-09T13:05:00.000Z",
        },
      ],
      page: 1,
      limit: 5,
      total: 3,
      totalPages: 1,
    });
    renderPage();
    const list = await screen.findByRole("list", {
      name: "Tracking links from offers, shops & brands",
    });
    expect(
      screen.queryByRole("table", {
        name: "Tracking links from offers, shops & brands",
      }),
    ).toBeNull();
    const first = stackedCard(list, linkTitle("Lazada", LINK.createDate));
    const second = stackedCard(
      list,
      linkTitle("Lazada", "2026-10-09T12:52:00.000Z"),
    );
    expect(first.card).not.toBe(second.card);
    expect(
      stackedCard(list, linkTitle("", "2026-10-09T13:05:00.000Z")).heading
        .textContent,
    ).not.toContain("  ");
    expect(first.fact("source").textContent).toContain("Involve Xtra (tap)");
  });

  it("tracking > the card's link wraps to show all of it, as a phone has no hover for its title", async () => {
    stubViewportWidth(PHONE_WIDTH);
    renderPage();
    const list = await screen.findByRole("list", {
      name: "Tracking links from offers, shops & brands",
    });
    const link = stackedCard(list, linkTitle("Lazada", LINK.createDate))
      .fact("link")
      .querySelector("span") as HTMLElement;
    expect(link.textContent).toBe("https://invl.me/cl000002");
    expect(link.className.split(" ")).toEqual(
      expect.arrayContaining([
        "max-md:whitespace-normal",
        "max-md:[overflow-wrap:anywhere]",
      ]),
    );
  });

  it("keeps the tables from 768px", async () => {
    stubViewportWidth(768);
    renderPage();
    expect(await screen.findByRole("table", { name: "User log" })).toBeTruthy();
    expect(screen.queryByRole("list", { name: "User log" })).toBeNull();
  });
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe("MemberLoginPage: a page or size change never drops focus to the page body (#5812 review r2, L2)", () => {
  // Each read swaps its table, pager too, for "Loading…" (the user log is
  // read once per page and never kept), so focus goes to the block's heading.
  it("user log > Next and Show move focus to the User log heading, which keeps it after the read lands", async () => {
    renderPage();
    await screen.findByRole("table", { name: "User log" });
    const heading = screen.getByRole("heading", { name: "User log" });
    const later = deferred<typeof PAGE_ONE>();
    h.getMemberSignIns.mockReturnValueOnce(later.promise);
    const next = within(logPager()).getByRole("button", { name: "Next" });
    next.focus();
    fireEvent.click(next);
    await waitFor(() => expect(lastQuery()?.page).toBe(2));
    expect(document.activeElement).toBe(heading);
    await act(async () => later.resolve(PAGE_ONE));
    await screen.findByRole("table", { name: "User log" });
    expect(document.activeElement).toBe(heading);

    const show = within(logPager()).getByLabelText("Show");
    show.focus();
    fireEvent.change(show, { target: { value: "50" } });
    await waitFor(() => expect(lastQuery()?.limit).toBe(50));
    expect(document.activeElement).toBe(heading);
  });

  it("tracking > Show and Next move focus to the block's heading", async () => {
    const links = (await h.getTrackingLinks()) as { data: unknown[] };
    h.getTrackingLinks.mockResolvedValue({
      ...links,
      page: 1,
      limit: 25,
      total: 80,
      totalPages: 4,
    });
    renderPage();
    await screen.findByRole("table", {
      name: "Tracking links from offers, shops & brands",
    });
    const heading = screen.getByRole("heading", {
      name: "Tracking links from offers, shops & brands",
    });
    const pager = screen.getByRole("navigation", {
      name: "Tracking links from offers, shops & brands pages",
    });
    const show = within(pager).getByLabelText("Show");
    show.focus();
    fireEvent.change(show, { target: { value: "50" } });
    await waitFor(() =>
      expect(h.getTrackingLinks).toHaveBeenLastCalledWith({
        userId: "u1",
        page: 1,
        limit: 50,
      }),
    );
    expect(document.activeElement).toBe(heading);
    const again = await screen.findByRole("navigation", {
      name: "Tracking links from offers, shops & brands pages",
    });
    const next = within(again).getByRole("button", { name: "Next" });
    next.focus();
    fireEvent.click(next);
    await waitFor(() =>
      expect(h.getTrackingLinks).toHaveBeenLastCalledWith({
        userId: "u1",
        page: 2,
        limit: 50,
      }),
    );
    expect(document.activeElement).toBe(heading);
  });
});

const REF_ID = "11111111-1111-4111-8111-111111111111";

describe("MemberLoginPage: the kit's read cases (#5710)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function hangSignIns() {
    let fail: (error: unknown) => void = () => {};
    h.getMemberSignIns.mockReturnValue(
      new Promise((_, reject) => {
        fail = reject;
      }),
    );
    return (error: unknown) => fail(error);
  }

  function hangTracking() {
    let fail: (error: unknown) => void = () => {};
    h.getTrackingLinks.mockReturnValue(
      new Promise((_, reject) => {
        fail = reject;
      }),
    );
    return (error: unknown) => fail(error);
  }

  function logSection() {
    return screen
      .getByRole("heading", { name: "User log" })
      .closest("section") as HTMLElement;
  }

  function trackingSection() {
    return screen
      .getByRole("heading", {
        name: "Tracking links from offers, shops & brands",
      })
      .closest("section") as HTMLElement;
  }

  it("sign-ins offline > You are offline, in the status region that was already there", async () => {
    vi.stubGlobal("navigator", { ...navigator, onLine: false });
    const fail = hangSignIns();
    renderPage(makeTestQueryClient());
    await screen.findByRole("heading", { name: "User log" });
    const region = within(logSection()).getAllByRole("status").at(-1)!;
    screen.getByRole("searchbox", { name: "Search user log" }).focus();
    fail(new Error("Network Error"));
    await waitFor(() => expect(region).toHaveTextContent("You are offline."));
    expect(region.isConnected).toBe(true);
    expect(region.textContent?.startsWith("Could not load the sign-ins.")).toBe(
      true,
    );
    expect(within(logSection()).queryByRole("alert")).toBeNull();
  });

  it("sign-ins 401 > the session ended, with Sign in", async () => {
    h.getMemberSignIns.mockRejectedValue(
      apiError(401, "Sign in again to continue."),
    );
    renderPage(makeTestQueryClient());
    const alert = await within(logSection()).findByRole("alert");
    expect(alert).toHaveTextContent("Your session ended.");
    expect(alert).toHaveTextContent("Sign in again.");
    expect(screen.getByRole("link", { name: /Sign in/ })).toBeTruthy();
    expect(document.activeElement).not.toBe(document.body);
  });

  it("sign-ins 404 > moved or removed, and Back to the list, with no Try again", async () => {
    h.getMemberSignIns.mockRejectedValue(apiError(404, "No such member."));
    renderPage(makeTestQueryClient());
    const alert = await within(logSection()).findByRole("alert");
    expect(alert).toHaveTextContent("It was moved or removed.");
    expect(alert).toHaveTextContent("No such member.");
    expect(
      within(logSection()).getByRole("link", { name: "Back to the list" }),
    ).toBeTruthy();
    expect(
      within(logSection()).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
  });

  it("sign-ins 409 > someone changed it, and Reload, with no Try again", async () => {
    h.getMemberSignIns.mockRejectedValue(
      apiError(409, "The sign-in log changed."),
    );
    renderPage(makeTestQueryClient());
    const alert = await within(logSection()).findByRole("alert");
    expect(alert).toHaveTextContent("Someone changed it since you opened it.");
    expect(alert).toHaveTextContent("The sign-in log changed.");
    expect(
      within(logSection()).getByRole("button", { name: "Reload" }),
    ).toBeTruthy();
    expect(
      within(logSection()).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
  });

  it("sign-ins 422 > the server did not accept the request, with no Try again", async () => {
    h.getMemberSignIns.mockRejectedValue(
      apiError(422, "The date range is not valid."),
    );
    renderPage(makeTestQueryClient());
    const alert = await within(logSection()).findByRole("alert");
    expect(alert).toHaveTextContent(
      "Could not load. The server did not accept the request.",
    );
    expect(alert).toHaveTextContent("The date range is not valid.");
    expect(
      within(logSection()).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
  });

  it("sign-ins 429 > too many requests, in the status region, with no alert", async () => {
    const fail = hangSignIns();
    renderPage(makeTestQueryClient());
    await screen.findByRole("heading", { name: "User log" });
    const region = within(logSection()).getAllByRole("status").at(-1)!;
    screen.getByRole("searchbox", { name: "Search user log" }).focus();
    fail({
      ...apiError(429, "Slow down."),
      headers: { "retry-after": "3" },
    });
    await waitFor(() =>
      expect(region).toHaveTextContent("Too many requests right now."),
    );
    expect(region.isConnected).toBe(true);
    expect(region.textContent?.startsWith("Could not load the sign-ins.")).toBe(
      true,
    );
    expect(within(logSection()).queryByRole("alert")).toBeNull();
  });

  it("sign-ins 5xx > the server had a problem, and the Ref sits outside the alert", async () => {
    h.getMemberSignIns.mockRejectedValue({
      ...apiError(503, "Counting timed out"),
      headers: { "x-request-id": REF_ID },
    });
    renderPage(makeTestQueryClient());
    const alert = await within(logSection()).findByRole("alert");
    expect(alert).toHaveTextContent(
      "Could not load. The server had a problem.",
    );
    expect(alert).toHaveTextContent("Counting timed out");
    expect(screen.getByText(`Ref: ${REF_ID}`)).toBeTruthy();
    expect(alert.textContent).not.toContain(REF_ID);
  });

  it("tracking 404 > the user log stays, and this block has Back to the list", async () => {
    h.getTrackingLinks.mockRejectedValue(apiError(404, "No such member."));
    renderPage(makeTestQueryClient());
    expect(await screen.findByRole("table", { name: "User log" })).toBeTruthy();
    const block = trackingSection();
    const alert = await within(block).findByRole("alert");
    expect(alert).toHaveTextContent("It was moved or removed.");
    expect(
      alert.textContent?.startsWith("Could not load the tracking links."),
    ).toBe(true);
    expect(
      within(block).getByRole("link", { name: "Back to the list" }),
    ).toBeTruthy();
    expect(
      within(block).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
  });

  it("tracking 5xx > one error in this block, the user log stays, and the Ref is outside the alert", async () => {
    h.getTrackingLinks.mockRejectedValue({
      ...apiError(503, "Counting timed out"),
      headers: { "x-request-id": REF_ID },
    });
    renderPage(makeTestQueryClient());
    expect(await screen.findByRole("table", { name: "User log" })).toBeTruthy();
    const block = trackingSection();
    const alert = await within(block).findByRole("alert");
    expect(alert).toHaveTextContent(
      "Could not load. The server had a problem.",
    );
    expect(alert).toHaveTextContent("Counting timed out");
    expect(within(block).getByText(`Ref: ${REF_ID}`)).toBeTruthy();
    expect(alert.textContent).not.toContain(REF_ID);
  });

  it("tracking 429 > too many requests in this block's status region, and the user log stays", async () => {
    const fail = hangTracking();
    renderPage(makeTestQueryClient());
    await screen.findByRole("table", { name: "User log" });
    const region = within(trackingSection()).getAllByRole("status").at(-1)!;
    screen.getByRole("searchbox", { name: "Search user log" }).focus();
    fail({
      ...apiError(429, "Slow down."),
      headers: { "retry-after": "3" },
    });
    await waitFor(() =>
      expect(region).toHaveTextContent("Too many requests right now."),
    );
    expect(region.isConnected).toBe(true);
    expect(
      region.textContent?.startsWith("Could not load the tracking links."),
    ).toBe(true);
    expect(within(trackingSection()).queryByRole("alert")).toBeNull();
    expect(screen.getByRole("table", { name: "User log" })).toBeTruthy();
  });
});
