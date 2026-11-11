// @vitest-environment happy-dom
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
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";

import { personalValuesOnPage } from "@/lib/diagnostics/redact";
import type { Permission } from "@/lib/rbac";
import { ROLE_PERMISSIONS } from "@/lib/rbac/permissions";
import type { ResponseWithdraws } from "@/types/api";

const h = vi.hoisted(() => ({
  getWithdraws: vi.fn(),
  getWithdrawSummary: vi.fn(),
  markWithdrawPaid: vi.fn(),
  patch: vi.fn(),
  perms: {
    apiRole: "approver" as string | undefined,
    role: "admin" as string,
    countrySet: "all" as unknown,
  },
}));

// The page keeps its view in the address (#5707 S13): history writes and
// Back re-render it, as Next's router does in the app.
vi.mock(
  "next/navigation",
  async () => (await import("../testing/addressHistory")).addressNavigationMock,
);
vi.mock("@/lib/api", () => ({
  apiClient: {
    getWithdraws: h.getWithdraws,
    getWithdrawSummary: h.getWithdrawSummary,
    markWithdrawPaid: h.markWithdrawPaid,
  },
}));
vi.mock("@/lib/axios/client", () => ({ default: { patch: h.patch } }));
vi.mock("@/hooks/useLiveMarketFilterOptions", () => ({
  useLiveMarketFilterOptions: () => ({
    options: [
      { value: "", label: "All markets" },
      { value: "TH", label: "TH — Thailand" },
    ],
  }),
}));
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    apiRole: h.perms.apiRole,
    countrySet: h.perms.countrySet,
    can: (permission: Permission) =>
      (
        ROLE_PERMISSIONS[h.perms.role as keyof typeof ROLE_PERMISSIONS] ?? []
      ).includes(permission),
  }),
}));

// A viewer in Manila (review M1 on #5806): Withdraw's times are on the
// viewer's clock, so its note must name Manila, never Bangkok time.
vi.mock("../viewerClock", () => ({
  readViewerClock: () => ({ zone: "Asia/Manila", offsetMinutes: -480 }),
}));

import { makeQueryClient } from "@/lib/query/queryClient";
import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";

import { BANGKOK_TIME_NOTE, formatDateTimeLine } from "../format";
import { address, lagAddress, startAt } from "../testing/addressHistory";
import { stubPhoneWidth, unstubPhoneWidth } from "../testing/narrowViewport";
import { cardHeadings, cardNamed, cardParts } from "../testing/stackedCards";
import { expectTableFit } from "../testing/tableFit";
import { MANILA_NOTE } from "../testing/viewerZone";
import WithdrawPage from "./WithdrawPage";
import {
  approvedBank,
  awaitingBank,
  expiredBank,
  manualCrypto,
  pendingBank,
  summary,
} from "./withdrawFixtures";

function page(
  data: ResponseWithdraws["data"],
  total = data.length,
): ResponseWithdraws {
  return {
    data,
    pagination: { page: 1, limit: 25, total, totalPages: 1 },
  };
}

function renderPage() {
  const client = makeQueryClient();
  client.setDefaultOptions({
    queries: { ...client.getDefaultOptions().queries, retryDelay: 0 },
  });
  const view = render(
    <QueryClientProvider client={client}>
      <WithdrawPage />
    </QueryClientProvider>,
  );
  return { ...view, client };
}

beforeEach(() => {
  startAt("/withdraw");
  h.perms.apiRole = "approver";
  h.perms.role = "admin";
  h.perms.countrySet = "all";
  h.getWithdraws.mockResolvedValue(
    page([pendingBank, awaitingBank, approvedBank], 38),
  );
  h.getWithdrawSummary.mockResolvedValue(summary);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("WithdrawPage: overview", () => {
  it("loading > the frames and the count badge show dashes, and the list is skeleton rows (#5710 UX 17)", () => {
    h.getWithdraws.mockReturnValue(new Promise(() => {}));
    h.getWithdrawSummary.mockReturnValue(new Promise(() => {}));
    const { container } = renderPage();
    expect(screen.getByRole("heading", { name: "Withdraw requests" }));
    expect(document.title).toBe("Withdraw requests | GoGoCash Admin");
    expect(screen.getAllByText(MANILA_NOTE)).toHaveLength(1);
    expect(screen.queryByText(BANGKOK_TIME_NOTE)).toBeNull();
    expect(screen.getByText("Loading withdrawal requests")).toBeTruthy();
    expect(container.querySelectorAll('[data-block="row"]').length).toBe(5);
    expect(screen.queryByText("Loading requests…")).toBeNull();
    expect(screen.getAllByText("—").length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText("— total")).toBeTruthy();
    expect(screen.queryByText("0 total")).toBeNull();
  });

  describe("#5710 UX 17: a failed read shows a dash and one error block per area", () => {
    const down = {
      status: 503,
      data: { message: "Withdraw service is down." },
      headers: {},
    };

    it("both reads fail > the badge says '— total' and exactly one error block is drawn", async () => {
      h.getWithdraws.mockRejectedValue(down);
      h.getWithdrawSummary.mockRejectedValue(down);
      renderPage();
      await screen.findByRole("alert");
      expect(screen.getAllByRole("alert").length).toBe(1);
      expect(screen.getByText("— total")).toBeTruthy();
      expect(screen.queryByText("0 total")).toBeNull();
      expect(screen.queryByText("Loading requests…")).toBeNull();
    });

    it("only the list fails > one error block, a dash in the badge, the frames keep their numbers", async () => {
      h.getWithdraws.mockRejectedValue(down);
      renderPage();
      await screen.findByRole("alert");
      expect(screen.getAllByRole("alert").length).toBe(1);
      expect(screen.getByText("— total")).toBeTruthy();
      expect(
        screen.getByRole("button", { name: /^Pending: 3 requests/ }),
      ).toBeTruthy();
    });

    it("only the totals fail > one error block, and the list shows its real count", async () => {
      h.getWithdrawSummary.mockRejectedValue(down);
      renderPage();
      await screen.findByRole("alert");
      expect(screen.getAllByRole("alert").length).toBe(1);
      expect(await screen.findByText("38 total")).toBeTruthy();
    });

    it("a re-read fails while the old page is still held > the badge drops the old count for a dash", async () => {
      const client = makeTestQueryClient();
      render(
        <QueryClientProvider client={client}>
          <WithdrawPage />
        </QueryClientProvider>,
      );
      expect(await screen.findByText("38 total")).toBeTruthy();
      h.getWithdraws.mockRejectedValue(down);
      await act(async () => {
        await client.invalidateQueries();
      });
      await screen.findByRole("alert");
      expect(screen.getByText("— total")).toBeTruthy();
      expect(screen.queryByText("38 total")).toBeNull();
    });

    it("Try again after both failed > asks both reads again", async () => {
      h.getWithdraws.mockRejectedValue(down);
      h.getWithdrawSummary.mockRejectedValue(down);
      renderPage();
      await screen.findByRole("alert");
      const lists = h.getWithdraws.mock.calls.length;
      const totals = h.getWithdrawSummary.mock.calls.length;
      h.getWithdraws.mockResolvedValue(page([pendingBank], 1));
      h.getWithdrawSummary.mockResolvedValue(summary);
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
      expect(await screen.findByText("1 total")).toBeTruthy();
      expect(h.getWithdraws.mock.calls.length).toBeGreaterThan(lists);
      expect(h.getWithdrawSummary.mock.calls.length).toBeGreaterThan(totals);
    });

    it("a sub-page's chip and tab counts are dashes while the totals load or failed, never 0", async () => {
      startAt("/withdraw?view=pending&tab=review");
      h.getWithdrawSummary.mockRejectedValue(down);
      renderPage();
      await waitFor(() => expect(h.getWithdrawSummary).toHaveBeenCalled());
      await act(async () => {});
      const nav = screen.getByRole("navigation", { name: "Pending views" });
      expect(
        within(nav).getByRole("link", { name: /To review/ }),
      ).toHaveTextContent("To review —");
      expect(screen.getByText("— to review")).toBeTruthy();
      expect(screen.queryByText(/^0 to review$/)).toBeNull();
    });

    it("review L1: the Transferred sub-page's chip and every tab count are dashes while the totals failed, never 0 or blank", async () => {
      startAt("/withdraw?view=transferred&tab=all");
      h.getWithdrawSummary.mockRejectedValue(down);
      renderPage();
      await screen.findByRole("alert");
      const nav = screen.getByRole("navigation", { name: "Transferred views" });
      for (const label of [
        "All methods",
        "Bank transfer",
        "PromptPay",
        "Crypto",
      ]) {
        expect(
          within(nav).getByRole("link", { name: new RegExp(`^${label}`) }),
        ).toHaveTextContent(`${label} —`);
      }
      const heading = screen.getByRole("heading", {
        level: 1,
        name: /Transferred/,
      });
      expect(within(heading.parentElement!).getByText("—")).toBeTruthy();
      expect(screen.queryByText(/^0 requests?$/)).toBeNull();
    });

    it("review L1: the totals failed on the overview > no frame is drawn, so none reads '0 requests' for a number the server did not give", async () => {
      h.getWithdrawSummary.mockRejectedValue(down);
      renderPage();
      expect(await screen.findByText("38 total")).toBeTruthy();
      await screen.findByRole("alert");
      expect(screen.queryByRole("button", { name: /^Pending/ })).toBeNull();
      expect(screen.queryByRole("button", { name: /^Transferred/ })).toBeNull();
      expect(screen.queryByText(/^0$/)).toBeNull();
    });

    it("review L3: the totals' line and the requests' line each say what failed, inside the alert", async () => {
      h.getWithdrawSummary.mockRejectedValue(down);
      const first = renderPage();
      const totals = await screen.findByRole("alert");
      expect(totals).toHaveTextContent(
        /^Could not load the withdrawal totals\./,
      );
      first.unmount();
      h.getWithdrawSummary.mockResolvedValue(summary);
      h.getWithdraws.mockRejectedValue(down);
      renderPage();
      const requests = await screen.findByRole("alert");
      expect(requests).toHaveTextContent(
        /^Could not load the withdrawal requests\./,
      );
    });

    it("review L4: the totals failed on a sub-page > one line under the tabs says so and offers Try again, which reads them again", async () => {
      startAt("/withdraw?view=pending&tab=review");
      h.getWithdrawSummary.mockRejectedValue(down);
      renderPage();
      const alert = await screen.findByRole("alert");
      expect(alert).toHaveTextContent(
        /^Could not load the withdrawal totals\./,
      );
      const reads = h.getWithdrawSummary.mock.calls.length;
      h.getWithdrawSummary.mockResolvedValue(summary);
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
      expect(await screen.findByText("3 to review")).toBeTruthy();
      expect(h.getWithdrawSummary.mock.calls.length).toBeGreaterThan(reads);
      expect(screen.queryByRole("alert")).toBeNull();
    });

    it("review L4: the Awaiting member details count failed on the Pending sub-page > the totals' line says so and Try again reads it again", async () => {
      startAt("/withdraw?view=pending&tab=review");
      h.getWithdraws.mockImplementation(async (query: { status?: string }) => {
        if (query.status === "awaiting_payout_details") throw down;
        return page([pendingBank], 1);
      });
      renderPage();
      const alert = await screen.findByRole("alert");
      expect(alert).toHaveTextContent(
        /^Could not load the withdrawal totals\./,
      );
      h.getWithdraws.mockResolvedValue(page([awaitingBank], 4));
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
      const nav = screen.getByRole("navigation", { name: "Pending views" });
      await waitFor(() => {
        expect(
          within(nav).getByRole("link", { name: /Awaiting member details/ }),
        ).toHaveTextContent("Awaiting member details 4");
      });
    });

    it("review L5: a search is loading while the previous page is held > the badge shows a dash, not the previous list's count", async () => {
      renderPage();
      expect(await screen.findByText("38 total")).toBeTruthy();
      h.getWithdraws.mockReturnValue(new Promise(() => {}));
      fireEvent.change(screen.getByRole("searchbox"), {
        target: { value: "somchai" },
      });
      await waitFor(() => {
        expect(h.getWithdraws).toHaveBeenCalledWith(
          expect.objectContaining({ search: "somchai" }),
        );
      });
      expect(await screen.findByText("— total")).toBeTruthy();
      expect(screen.queryByText("38 total")).toBeNull();
    });
  });

  it("data > Pending and Transferred frames carry the one THB line, the oldest wait and the method shares", async () => {
    renderPage();
    const pending = await screen.findByRole("button", {
      name: "Pending: 3 requests, ≈ 7,095.00 THB to transfer. Opens the pending requests.",
    });
    expect(pending.textContent).toContain(
      `Oldest waiting since ${formatDateTimeLine(summary.pending.oldestAt)}`,
    );
    expect(
      screen.getByRole("button", {
        name: "Transferred: 28 requests, ≈ 54,920.00 THB. Opens transferred requests.",
      }),
    );
    const promptPay = screen.getByRole("button", {
      name: "PromptPay: 8 requests, 16,520.00 THB, 29% of transferred. Opens PromptPay transfers.",
    });
    expect(promptPay.getAttribute("aria-pressed")).toBeNull();
    expect(
      screen.getByRole("img", {
        name: "Bank transfer 18, PromptPay 8, Crypto 2",
      }),
    );
    expect(h.getWithdrawSummary).toHaveBeenCalledWith(undefined);
  });

  it("data > a request the expiry job ended reads Expired in the list, not Rejected (#3473, #4356)", async () => {
    h.getWithdraws.mockResolvedValue(page([expiredBank], 1));
    renderPage();
    const table = await screen.findByRole("table", { name: "All requests" });
    const row = within(table).getAllByRole("row")[1];
    expect(within(row).getByText("Expired")).toBeTruthy();
    expect(within(row).queryByText("Rejected")).toBeNull();
  });

  describe("data > an awaiting request's Status cell counts down to the stored deadline (#3473, #4356)", () => {
    // The job stamps an ask at 20:10 on 13/10 at its 06:10 run on 14/10:
    // last day 29/10, stored as midnight starting 30/10 in Bangkok (17:00Z).
    const stamped = {
      ...awaitingBank,
      payout_correction_requested_at: "2026-10-13T13:10:00.000Z",
      payout_correction_expires_at: "2026-10-29T17:00:00.000Z",
    };
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2026-10-14T10:00:00+07:00"));
    });
    afterEach(() => vi.useRealTimers());

    const statusCell = async () => {
      const table = await screen.findByRole("table", { name: "All requests" });
      const row = within(table).getAllByRole("row")[1];
      return within(row)
        .getByText("Awaiting details")
        .closest("span.flex-col") as HTMLElement | null;
    };

    it("with a stored deadline > the countdown in Bangkok days, then the day the member was asked", async () => {
      h.getWithdraws.mockResolvedValue(page([stamped], 1));
      renderPage();
      const cell = await statusCell();
      expect(cell?.textContent).toBe(
        "Awaiting detailsExpires in 15 daysAsked 13/10/2026",
      );
    });

    it("with no stored deadline > the ask day alone, never a countdown from the ask", async () => {
      h.getWithdraws.mockResolvedValue(
        page([{ ...stamped, payout_correction_expires_at: null }], 1),
      );
      renderPage();
      const cell = await statusCell();
      expect(cell?.textContent).toBe("Awaiting detailsAsked 13/10/2026");
    });

    it("a request the member fixed keeps both dates on the row, and its cell shows neither", async () => {
      h.getWithdraws.mockResolvedValue(
        page([{ ...stamped, status: "pending" }], 1),
      );
      renderPage();
      const table = await screen.findByRole("table", { name: "All requests" });
      const row = within(table).getAllByRole("row")[1];
      expect(within(row).getByText("Pending")).toBeTruthy();
      expect(
        within(row).queryByText(/Expires|Deadline passed|Asked/),
      ).toBeNull();
    });
  });

  it("data > All requests: member, pay to, transfer with its legs, and the guide's pill", async () => {
    renderPage();
    const table = await screen.findByRole("table", { name: "All requests" });
    const row = within(table).getAllByRole("row")[1];
    expect(within(row).getByText("somchai.p")).toBeTruthy();
    expect(
      within(row).getByRole("button", {
        name: "Copy user ID of somchai.p",
      }),
    ).toBeTruthy();
    expect(within(row).getByText("Kasikorn Bank")).toBeTruthy();
    expect(within(row).getByText("1,980.00 THB")).toBeTruthy();
    expect(
      within(row).getByText("GGC 1,500.00 · MCB 500.00 · Fee 20.00"),
    ).toBeTruthy();
    expect(within(row).getByText("Pending")).toBeTruthy();
    expect(screen.getByText("38 total")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "View request from mali.t" }),
    ).toBeTruthy();
    expect(h.getWithdraws).toHaveBeenCalledWith({
      status: undefined,
      method: undefined,
      market: undefined,
      search: undefined,
      page: 1,
      limit: 25,
    });
  });

  it("a frame opens its view as a new history entry: Pending, then, Back on the overview, PromptPay on the Transferred page", async () => {
    renderPage();
    const before = window.history.length;
    fireEvent.click(
      await screen.findByRole("button", { name: /^Pending: 3 requests/ }),
    );
    expect(address()).toBe("/withdraw?view=pending&tab=review");
    expect(window.history.length).toBe(before + 1);
    expect(await screen.findByRole("heading", { level: 1, name: "Pending" }));
    act(() => window.history.back());
    fireEvent.click(
      await screen.findByRole("button", { name: /^PromptPay: 8/ }),
    );
    expect(address()).toBe("/withdraw?view=transferred&tab=promptpay");
  });

  it("the filter row rewrites the address in place, so the view is linkable and Back skips each pick", async () => {
    renderPage();
    await screen.findByRole("table", { name: "All requests" });
    const before = window.history.length;
    fireEvent.change(screen.getByLabelText("Status"), {
      target: { value: "returned" },
    });
    expect(address()).toBe("/withdraw?status=returned");
    fireEvent.change(screen.getByLabelText("Payout method"), {
      target: { value: "promptpay" },
    });
    expect(address()).toBe("/withdraw?status=returned&method=promptpay");
    expect(window.history.length).toBe(before);
    expect(h.getWithdraws).toHaveBeenLastCalledWith(
      expect.objectContaining({ status: "returned", method: "promptpay" }),
    );
  });

  it("filters from the URL reach the list and the frames", async () => {
    startAt("/withdraw?status=pending&method=crypto&market=TH");
    renderPage();
    await screen.findByRole("table", { name: "All requests" });
    expect(h.getWithdraws).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "pending",
        method: "crypto",
        market: "TH",
      }),
    );
    expect(h.getWithdrawSummary).toHaveBeenCalledWith("TH");
  });

  it("search waits for the admin to stop typing, then asks page 1", async () => {
    vi.useFakeTimers();
    try {
      renderPage();
      await act(async () => {});
      fireEvent.change(screen.getByRole("searchbox"), {
        target: { value: "somchai" },
      });
      expect(h.getWithdraws).not.toHaveBeenCalledWith(
        expect.objectContaining({ search: "somchai" }),
      );
      await act(async () => {
        vi.advanceTimersByTime(300);
      });
      expect(h.getWithdraws).toHaveBeenCalledWith(
        expect.objectContaining({ search: "somchai", page: 1 }),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("error > the API's reason, and Try again asks again", async () => {
    h.getWithdraws.mockRejectedValue({
      status: 503,
      data: { message: "Withdraw service is unavailable." },
      headers: {},
    });
    renderPage();
    const alert = await screen.findByText("Withdraw service is unavailable.");
    expect(alert.closest("[role=alert]")).toBeTruthy();
    const calls = h.getWithdraws.mock.calls.length;
    h.getWithdraws.mockResolvedValue(page([pendingBank]));
    fireEvent.click(screen.getAllByRole("button", { name: "Try again" })[0]);
    expect(await screen.findByRole("table", { name: "All requests" }));
    expect(h.getWithdraws.mock.calls.length).toBeGreaterThan(calls);
  });

  it("empty > an empty line, never an empty table", async () => {
    h.getWithdraws.mockResolvedValue(page([]));
    renderPage();
    expect(await screen.findByText("No withdrawal requests yet.")).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("empty with a filter > the words say it is the filter, and Clear filters clears Status, method and market in the address, in place", async () => {
    startAt("/withdraw?status=pending&method=crypto&market=TH");
    h.getWithdraws.mockResolvedValue(page([]));
    renderPage();
    expect(
      await screen.findByText("No requests match these filters."),
    ).toBeTruthy();
    const before = window.history.length;
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(address()).toBe("/withdraw");
    expect(window.history.length).toBe(before);
  });

  it("Clear filters, then the same search typed again > the search is read again, not skipped as already applied", async () => {
    h.getWithdraws.mockResolvedValue(page([]));
    renderPage();
    const box = (await screen.findByRole("searchbox")) as HTMLInputElement;
    const searchReads = () =>
      h.getWithdraws.mock.calls.filter(
        ([query]) => (query as { search?: string }).search === "nobody",
      ).length;
    fireEvent.change(box, { target: { value: "nobody" } });
    await waitFor(() => expect(searchReads()).toBe(1));
    fireEvent.click(
      await screen.findByRole("button", { name: "Clear filters" }),
    );
    expect(await screen.findByText("No withdrawal requests yet.")).toBeTruthy();
    fireEvent.change(box, { target: { value: "nobody" } });
    expect(
      await screen.findByText("No requests match these filters."),
    ).toBeTruthy();
    expect(h.getWithdraws).toHaveBeenLastCalledWith(
      expect.objectContaining({ search: "nobody" }),
    );
  });

  it("empty with a search > Clear filters empties the search box and the list reads with no search again (#5812 review r2, M1)", async () => {
    h.getWithdraws.mockResolvedValue(page([]));
    renderPage();
    const box = (await screen.findByRole("searchbox")) as HTMLInputElement;
    fireEvent.change(box, { target: { value: "nobody" } });
    await waitFor(() =>
      expect(h.getWithdraws).toHaveBeenLastCalledWith(
        expect.objectContaining({ search: "nobody" }),
      ),
    );
    const reads = h.getWithdraws.mock.calls.length;
    fireEvent.click(
      await screen.findByRole("button", { name: "Clear filters" }),
    );
    expect(box.value).toBe("");
    // The applied search goes too: the list is the unfiltered one again.
    expect(await screen.findByText("No withdrawal requests yet.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Clear filters" })).toBeNull();
    // The unsearched list is still fresh in the app's cache, so it is drawn
    // again with no read; a read that does go out carries no search.
    for (const [query] of h.getWithdraws.mock.calls.slice(reads)) {
      expect((query as { search?: string }).search).toBeUndefined();
    }
  });

  // One filter at a time: each one the view uses makes the list filtered, so
  // the words say so and Clear filters is offered (#5812 review r2, M1).
  it.each([
    [
      "Status on the overview",
      "status=returned",
      "No requests match these filters.",
    ],
    [
      "Payout method on the overview",
      "method=crypto",
      "No requests match these filters.",
    ],
    ["Market on the overview", "market=TH", "No requests match these filters."],
    [
      "Payout method on Pending",
      "view=pending&tab=review&method=crypto",
      "No requests match these filters.",
    ],
    [
      "Market on Pending",
      "view=pending&tab=review&market=TH",
      "No requests match these filters.",
    ],
    [
      "Market on Transferred",
      "view=transferred&tab=all&market=TH",
      "No transferred request matches these filters.",
    ],
  ])(
    "empty with only %s > the filtered words and Clear filters",
    async (_label, search, words) => {
      startAt(`/withdraw?${search}`);
      h.getWithdraws.mockResolvedValue(page([]));
      renderPage();
      expect(await screen.findByText(words)).toBeTruthy();
      expect(
        screen.getByRole("button", { name: "Clear filters" }),
      ).toBeTruthy();
    },
  );

  it("empty with only a search > the filtered words and Clear filters (#5812 review r2, M1)", async () => {
    h.getWithdraws.mockResolvedValue(page([]));
    renderPage();
    await screen.findByText("No withdrawal requests yet.");
    fireEvent.change(screen.getByRole("searchbox"), {
      target: { value: "nobody" },
    });
    expect(
      await screen.findByText("No requests match these filters."),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Clear filters" })).toBeTruthy();
  });

  it("empty with no filter > keeps its own words, not the filter's, and offers no Clear filters (#5812 review L3)", async () => {
    h.getWithdraws.mockResolvedValue(page([]));
    renderPage();
    await screen.findByText("No withdrawal requests yet.");
    expect(screen.queryByText("No requests match these filters.")).toBeNull();
    expect(screen.queryByRole("button", { name: "Clear filters" })).toBeNull();
  });

  it("empty on Pending > a Status typed into the address is not a filter there: its own words, no Clear filters (#5812 review L3)", async () => {
    startAt("/withdraw?view=pending&tab=review&status=pending");
    h.getWithdraws.mockResolvedValue(page([]));
    renderPage();
    expect(
      await screen.findByText(
        "Nothing to review. Every pending request has been handled.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText("No requests match these filters.")).toBeNull();
    expect(screen.queryByRole("button", { name: "Clear filters" })).toBeNull();
  });

  it("empty on Transferred > a Payout method typed into the address is not a filter there: its own words, no Clear filters (#5812 review L3)", async () => {
    startAt("/withdraw?view=transferred&tab=all&method=crypto");
    h.getWithdraws.mockResolvedValue(page([]));
    renderPage();
    expect(
      await screen.findByText("No transferred requests yet."),
    ).toBeTruthy();
    expect(
      screen.queryByText("No transferred request matches these filters."),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Clear filters" })).toBeNull();
  });

  it("an admin with no market in scope asks the API nothing, as the old page, and is told why the list is empty, never that the queue is (#5812 review r3, L1)", () => {
    h.perms.countrySet = [];
    renderPage();
    expect(h.getWithdraws).not.toHaveBeenCalled();
    expect(h.getWithdrawSummary).not.toHaveBeenCalled();
    expect(screen.getByText("No market to show")).toBeTruthy();
    expect(
      screen.getByText(
        "Your admin account has no market in its scope, so no withdrawal requests are read. Ask a super admin to add one.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText("No withdrawal requests yet.")).toBeNull();
    expect(screen.queryByText("Loading withdrawal requests")).toBeNull();
  });

  // The list keeps the last answer on screen while the next one loads. After
  // Clear filters that answer is the filtered one: its empty rows are not the
  // unfiltered list's, so the page waits instead of saying the queue is empty
  // (#5812 review r3, M1).
  it("opened filtered and empty > Clear filters says it is loading while the unfiltered read is out, never 'No withdrawal requests yet.' (#5812 review r3, M1)", async () => {
    startAt("/withdraw?status=returned&market=TH");
    let answer: (value: ResponseWithdraws) => void = () => {};
    h.getWithdraws.mockImplementation(
      (query: { status?: string; market?: string; limit?: number }) =>
        query.limit === 1 || query.status || query.market
          ? Promise.resolve(page([]))
          : new Promise<ResponseWithdraws>((resolve) => {
              answer = resolve;
            }),
    );
    renderPage();
    expect(
      await screen.findByText("No requests match these filters."),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(address()).toBe("/withdraw");
    await waitFor(() =>
      expect(h.getWithdraws).toHaveBeenLastCalledWith(
        expect.not.objectContaining({ status: "returned" }),
      ),
    );
    expect(screen.queryByText("No withdrawal requests yet.")).toBeNull();
    expect(screen.queryByText("No requests match these filters.")).toBeNull();
    // The skeleton's status, beside the error line's empty one (#5710).
    expect(
      screen.getAllByRole("status").map((status) => status.textContent),
    ).toContain("Loading withdrawal requests");
    expect(document.querySelectorAll('[data-block="row"]').length).toBe(5);
    expect(document.activeElement).not.toBe(document.body);
    await act(async () => answer(page([pendingBank], 1)));
    expect(
      await screen.findByRole("table", { name: "All requests" }),
    ).toBeTruthy();
  });

  it("typed into the search, then Clear filters before the typing pause ends > no read ever carries the typed search (#5812 review r3, L6)", async () => {
    startAt("/withdraw?status=returned");
    h.getWithdraws.mockResolvedValue(page([]));
    vi.useFakeTimers();
    try {
      renderPage();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10);
      });
      const clear = screen.getByRole("button", { name: "Clear filters" });
      fireEvent.change(screen.getByRole("searchbox"), {
        target: { value: "somchai" },
      });
      fireEvent.click(clear);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000);
      });
      expect(h.getWithdraws).not.toHaveBeenCalledWith(
        expect.objectContaining({ search: "somchai" }),
      );
      expect((screen.getByRole("searchbox") as HTMLInputElement).value).toBe(
        "",
      );
    } finally {
      vi.useRealTimers();
    }
  });
});

const classesOf = (el: Element | null | undefined) =>
  (el?.getAttribute("class") ?? "").split(/\s+/);

describe("WithdrawPage: overview as the Option2 board draws it (owner, 25 Oct 2026)", () => {
  it("header > the 44px wallet tile, the title, Sample data, and the subtitle under the title", async () => {
    renderPage();
    const title = screen.getByRole("heading", {
      level: 1,
      name: "Withdraw requests",
    });
    // The title and its chip share a box beside the tile (#5707: below
    // 768px a long title wraps there instead of under the tile).
    const row = title.parentElement?.parentElement;
    const tile = row?.firstElementChild;
    expect(classesOf(tile)).toEqual(
      expect.arrayContaining([
        "h-11",
        "w-11",
        "rounded-ggc-xl",
        "bg-ggc-accent-soft",
        "text-ggc-accent",
      ]),
    );
    expect(within(row as HTMLElement).getByText("Sample data")).toBeTruthy();
    const subtitle = screen.getByText(
      "Status and method narrow the list; search matches text in the rows below.",
    );
    // Indented past the tile from 768px; at the page edge below it (#5707).
    expect(classesOf(subtitle)).toContain("md:ml-14");
  });

  it("Pending frame > the THB line under the number, then the oldest wait in warning with a clock", async () => {
    renderPage();
    const pending = await screen.findByRole("button", { name: /^Pending: 3/ });
    const thb = within(pending).getByText("≈ 7,095.00 THB to transfer");
    expect(thb.parentElement).toBe(pending);
    const oldest = within(pending).getByText(/^Oldest waiting since/);
    expect(classesOf(oldest)).toContain("text-ggc-warning");
    expect(oldest.querySelector("svg")).toBeTruthy();
  });

  it("Transferred frame > the bar in the board's method colours", async () => {
    renderPage();
    const bar = await screen.findByRole("img", {
      name: "Bank transfer 18, PromptPay 8, Crypto 2",
    });
    const fills = [...bar.children].map((seg) => classesOf(seg));
    expect(fills[0]).toContain("bg-ggc-ink");
    expect(fills[1]).toContain("bg-ggc-info");
    expect(fills[2]).toContain("bg-[#00AA80]");
  });

  it("method frames > the 20px count, then the THB line under it", async () => {
    renderPage();
    const bank = await screen.findByRole("button", {
      name: /^Bank transfer: 18/,
    });
    expect(classesOf(within(bank).getByText("18"))).toContain("text-ggc-stat");
    const thb = within(bank).getByText("36,420.00 THB");
    expect(thb.closest("span.tabular-nums")).toBeNull();
  });

  it("table > the board's column widths at 1440, and on a narrower screen the text columns give way so Action is never cut off", async () => {
    renderPage();
    const table = await screen.findByRole("table", { name: "All requests" });
    const head = within(table).getAllByRole("row")[0];
    // Member, Transfer and Pay to share the room 210:160:180, so at the
    // board's 1440 they are exactly its 210, 160 and 180px, with Market…
    expect(head.style.getPropertyValue("--ggc-tracks-wide")).toBe(
      "minmax(192px, 210fr) minmax(128px, 160fr) minmax(140px, 180fr) 64px 100px 140px 108px",
    );
    // …and below 1440 Market (mostly a dash) is hidden (#5707 UX review).
    expect(head.style.gridTemplateColumns).toBe(
      "minmax(192px, 210fr) minmax(128px, 160fr) minmax(140px, 180fr) 100px 140px 108px",
    );
    // They shrink only to their least size (a full member ID and its copy
    // button is 192px). The table never gets narrower than its columns: 16px
    // sides, the 12px gaps and the tracks' least sizes, no forced 1008px. At
    // 1280 that fits the 908px frame, so Action is never cut off…
    expect(table.style.minWidth).toBe(`${32 + 5 * 12 + 808}px`);
    expect(table.style.getPropertyValue("--ggc-table-min-wide")).toBe(
      `${32 + 6 * 12 + 872}px`,
    );
    // …and narrower, Member and Action stay pinned while it scrolls.
    expectTableFit(table, {
      pinStart: "Member",
      pinEnd: "Action",
      money: ["Transfer"],
      low: ["Market"],
      fitsAt1280: true,
    });
  });

  it("rows > the pay-to name is capped at its cell, so a long account name breaks instead of running into Created (review round 1, M2)", async () => {
    h.getWithdraws.mockResolvedValue(page([approvedBank], 38));
    renderPage();
    const table = await screen.findByRole("table", { name: "All requests" });
    const row = within(table).getAllByRole("row")[1];
    const payTo = row.querySelector<HTMLElement>('[data-column-key="payTo"]');
    const name = within(payTo as HTMLElement).getByText("PromptPay (Phone)");
    expect(classesOf(name)).toEqual(
      expect.arrayContaining(["break-words", "max-w-full"]),
    );
    expect(classesOf(payTo)).toContain("[&>*]:max-w-full");
  });

  it("rows > the pay-to account number is marked personal for Copy for AI, the bank's name is not (#5862 P-L5)", async () => {
    h.getWithdraws.mockResolvedValue(page([approvedBank], 38));
    renderPage();
    const table = await screen.findByRole("table", { name: "All requests" });
    const row = within(table).getAllByRole("row")[1];
    const payTo = row.querySelector<HTMLElement>('[data-column-key="payTo"]');
    expect(
      within(payTo as HTMLElement).getByText("0812345678"),
    ).toHaveAttribute("data-personal");
    const marked = personalValuesOnPage(document);
    expect(marked).toContain("0812345678");
    expect(marked).not.toContain("PromptPay (Phone)");
  });

  it("list head > the 20px title and a bordered count chip", async () => {
    renderPage();
    await screen.findByRole("table", { name: "All requests" });
    const title = screen.getByRole("heading", {
      level: 2,
      name: "All requests",
    });
    expect(classesOf(title)).toContain("text-ggc-section-title");
    expect(classesOf(screen.getByText("38 total"))).toEqual(
      expect.arrayContaining(["border", "border-ggc-line"]),
    );
  });

  it("filter row > 36px selects at 170px and the board's search words", async () => {
    renderPage();
    await screen.findByRole("table", { name: "All requests" });
    expect(classesOf(screen.getByLabelText("Status"))).toEqual(
      expect.arrayContaining(["h-9", "min-w-[170px]"]),
    );
    expect(
      screen.getByPlaceholderText("Name, user ID, bank, account…"),
    ).toBeTruthy();
  });

  it("table > the board's column order, with Action shown at the right", async () => {
    renderPage();
    const table = await screen.findByRole("table", { name: "All requests" });
    const headers = within(table).getAllByRole("columnheader");
    expect(headers.map((h) => h.textContent)).toEqual([
      "Member",
      "Transfer",
      "Pay to",
      "Market",
      "Created",
      "Status",
      "Action",
    ]);
    expect(classesOf(headers[6])).toContain("text-right");
  });

  it("rows > order line, no seconds on the time, a dotted pill, and pay-to with no copy button", async () => {
    h.getWithdraws.mockResolvedValue(
      page([{ ...approvedBank, conversion_id: [48211, 48230] }], 38),
    );
    renderPage();
    const table = await screen.findByRole("table", { name: "All requests" });
    const row = within(table).getAllByRole("row")[1];
    expect(
      within(row).getByText("Order: GGC · Conversion IDs: 48211, 48230"),
    ).toBeTruthy();
    expect(within(row).getByText(/^\d{2}:\d{2}$/)).toBeTruthy();
    expect(within(row).queryByText(/^\d{2}:\d{2}:\d{2}$/)).toBeNull();
    const pill = within(row).getByText("Approved");
    expect(pill.querySelector("[aria-hidden='true']")).toBeTruthy();
    expect(
      within(row).queryByRole("button", { name: /^Copy payout account/ }),
    ).toBeNull();
  });

  it("rows > a MyCashback-only payout says so, with no IDs", async () => {
    h.getWithdraws.mockResolvedValue(
      page(
        [
          {
            ...approvedBank,
            amount_total: 0,
            mycashback_companion: { amount_total: 2320 },
          },
        ],
        1,
      ),
    );
    renderPage();
    const table = await screen.findByRole("table", { name: "All requests" });
    expect(
      within(table).getByText("Order: MCB · No Conversion IDs"),
    ).toBeTruthy();
  });

  it("rows > a MiniPay payout names the wallet and carries the Manual payout tag", async () => {
    h.getWithdraws.mockResolvedValue(page([manualCrypto], 1));
    renderPage();
    const table = await screen.findByRole("table", { name: "All requests" });
    expect(within(table).getByText("MiniPay · USDC on CELO")).toBeTruthy();
    expect(classesOf(within(table).getByText("Manual payout"))).toEqual(
      expect.arrayContaining(["border", "rounded-ggc-pill"]),
    );
  });

  it("pager > inside the table frame: Showing, Previous, Page 1 of 2, Next", async () => {
    renderPage();
    const table = await screen.findByRole("table", { name: "All requests" });
    // The card: the columns scroll inside it, the pager stays under them.
    const frame = table.parentElement?.parentElement as HTMLElement;
    expect(frame.className.split(/\s+/)).toContain("border");
    expect(
      within(frame).getByText("Showing 1 to 25 of 38 results"),
    ).toBeTruthy();
    expect(within(frame).getByText("Page 1 of 2")).toBeTruthy();
    expect(
      within(frame).getByRole("button", { name: "Previous" }),
    ).toBeDisabled();
    expect(within(frame).getByRole("button", { name: "Next" })).toBeEnabled();
    // The board's pager has the page-size choice, 25 rows to start (#5707).
    const show = within(frame).getByLabelText("Show") as HTMLSelectElement;
    expect(show.value).toBe("25");
    expect(Array.from(show.options).map((option) => option.value)).toEqual([
      "10",
      "25",
      "50",
    ]);
  });

  it("pager > Show on page 1 reads page 1 again at the size picked, and from page 2 goes back to page 1 (#5707)", async () => {
    renderPage();
    const table = await screen.findByRole("table", { name: "All requests" });
    const frame = table.parentElement?.parentElement as HTMLElement;
    const listReads = () =>
      h.getWithdraws.mock.calls
        .map(([query]) => query as { page?: number; limit?: number })
        .filter((query) => query.limit !== 1);
    expect(listReads().at(-1)).toMatchObject({ page: 1, limit: 25 });
    fireEvent.change(within(frame).getByLabelText("Show"), {
      target: { value: "50" },
    });
    await waitFor(() =>
      expect(listReads().at(-1)).toMatchObject({ page: 1, limit: 50 }),
    );
    expect(
      await within(frame).findByText("Showing 1 to 38 of 38 results"),
    ).toBeTruthy();

    fireEvent.change(within(frame).getByLabelText("Show"), {
      target: { value: "10" },
    });
    await waitFor(() =>
      expect(listReads().at(-1)).toMatchObject({ page: 1, limit: 10 }),
    );
    fireEvent.click(await within(frame).findByRole("button", { name: "Next" }));
    // The page goes beside the size it counts in (#5812 review round 5, M1).
    expect(address()).toBe("/withdraw?size=10&page=2");
    await waitFor(() =>
      expect(listReads().at(-1)).toMatchObject({ page: 2, limit: 10 }),
    );
    const before = window.history.length;
    fireEvent.change(within(frame).getByLabelText("Show"), {
      target: { value: "25" },
    });
    // The page in the address goes with the old size, in place.
    expect(address()).toBe("/withdraw");
    expect(window.history.length).toBe(before);
    // Page 1 at 25 is still fresh in the app's cache, so it is drawn again
    // with no read.
    expect(
      await within(frame).findByText("Showing 1 to 25 of 38 results"),
    ).toBeTruthy();
    expect(within(frame).getByText("Page 1 of 2")).toBeTruthy();
  });

  it("pager > Show closes the open request and drops it from the address with the page, as a page change does (#5707 S13)", async () => {
    startAt("/withdraw?page=2&open=w-pending");
    renderPage();
    const panel = await screen.findByRole("dialog", {
      name: "Review withdrawal",
    });
    expect(panel).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Show"), {
      target: { value: "50" },
    });
    // The new size takes the page's place (#5812 review round 5, M1).
    expect(address()).toBe("/withdraw?size=50");
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() =>
      expect(h.getWithdraws).toHaveBeenLastCalledWith(
        expect.objectContaining({ page: 1, limit: 50 }),
      ),
    );
  });
});

describe("WithdrawPage: sub-pages", () => {
  it("Pending › To review lists pending oldest first, with both tab counts", async () => {
    startAt("/withdraw?view=pending&tab=review");
    h.getWithdraws.mockImplementation(async (query) =>
      query.status === "awaiting_payout_details"
        ? page([awaitingBank], 1)
        : page([pendingBank], 3),
    );
    renderPage();
    expect(await screen.findByRole("table", { name: "To review" }));
    expect(h.getWithdraws).toHaveBeenCalledWith({
      status: "pending",
      method: undefined,
      market: undefined,
      sort: "oldest",
      search: undefined,
      page: 1,
      limit: 25,
    });
    expect(await screen.findByRole("link", { name: "To review 3" }));
    expect(
      await screen.findByRole("link", { name: "Awaiting member details 1" }),
    ).toHaveAttribute("href", "/withdraw?view=pending&tab=awaiting");
    expect(screen.getByText("Oldest first")).toBeTruthy();
    // The Pending board's head: the warning tile, the chip, the total at the right.
    const title = screen.getByRole("heading", { level: 1, name: "Pending" });
    expect(classesOf(title.parentElement?.firstElementChild)).toEqual(
      expect.arrayContaining(["h-11", "w-11", "bg-ggc-warning-soft"]),
    );
    expect(screen.getByText("3 to review")).toBeTruthy();
    // The Pending head carries the one zone note too, on the viewer's clock.
    expect(screen.getAllByText(MANILA_NOTE)).toHaveLength(1);
    expect(screen.queryByText(BANGKOK_TIME_NOTE)).toBeNull();
    expect(screen.getByText("To transfer:")).toBeTruthy();
    expect(screen.getByText("≈ 7,095.00 THB").tagName).toBe("STRONG");
    expect(
      screen.getByRole("link", { name: "Back to Withdraw requests" }),
    ).toHaveAttribute("href", "/withdraw");
    expect(screen.queryByLabelText("Status")).toBeNull();
    // #5705 review round 1, L1: the tab says which money page this is.
    expect(document.title).toBe("Pending · Withdraw requests | GoGoCash Admin");
  });

  it("Transferred › Crypto excludes the unsettled states and filters crypto", async () => {
    startAt("/withdraw?view=transferred&tab=crypto");
    renderPage();
    expect(await screen.findByRole("table", { name: "Crypto" }));
    expect(h.getWithdraws).toHaveBeenCalledWith(
      expect.objectContaining({
        excludeStatus:
          "pending,awaiting_payout_details,rejected,returned,expired",
        method: "crypto",
      }),
    );
    expect(await screen.findByRole("link", { name: "Crypto 2" }));
    expect(screen.getByText("28 requests")).toBeTruthy();
    expect(screen.getByText("Sent:")).toBeTruthy();
    expect(screen.getByText("≈ 1,980.00 THB").tagName).toBe("STRONG");
    const title = screen.getByRole("heading", {
      level: 1,
      name: "Transferred",
    });
    expect(classesOf(title.parentElement?.firstElementChild)).toEqual(
      expect.arrayContaining(["h-11", "w-11", "bg-ggc-accent-soft"]),
    );
    expect(screen.queryByLabelText("Payout method")).toBeNull();
    expect(document.title).toBe(
      "Transferred · Withdraw requests | GoGoCash Admin",
    );
  });
});

describe("WithdrawPage: the side panel", () => {
  it("Review opens the request; an approver sees the decision", async () => {
    renderPage();
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Review request from somchai.p",
      }),
    );
    const panel = screen.getByRole("dialog", { name: "Review withdrawal" });
    expect(screen.getByTestId("detail-panel-dock")).toBeTruthy();
    expect(within(panel).getByRole("radio", { name: /^Approve/ }));
    expect(
      within(panel).getByRole("button", { name: "Approve withdrawal" }),
    ).toBeDisabled();
    const row = screen
      .getAllByRole("row")
      .find((r) => r.textContent?.includes("somchai.p"));
    expect(row?.getAttribute("aria-current")).toBe("true");
  });

  it("a viewer sees the request but no decision", async () => {
    h.perms.apiRole = "viewer";
    h.perms.role = "viewer";
    renderPage();
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Review request from somchai.p",
      }),
    );
    const panel = screen.getByRole("dialog", { name: "Review withdrawal" });
    expect(within(panel).queryByRole("radio")).toBeNull();
    expect(
      within(panel).queryByRole("button", { name: "Approve withdrawal" }),
    ).toBeNull();
    expect(
      within(panel).getByText(
        "Your role can view this request but not decide it.",
      ),
    ).toBeTruthy();
  });

  it("after the API accepts, the panel closes and the page says what happened", async () => {
    h.patch.mockResolvedValue({ data: {} });
    renderPage();
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Review request from somchai.p",
      }),
    );
    fireEvent.click(screen.getByRole("radio", { name: /^Reject/ }));
    fireEvent.change(screen.getByLabelText("Reason for rejection"), {
      target: { value: "Wrong account" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Reject withdrawal" }));
    expect(
      await screen.findByText("Rejected the request from somchai.p."),
    ).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByTestId("detail-panel-dock")).toBeNull();
    expect(address()).toBe("/withdraw");
  });
});

describe("WithdrawPage: the view lives in the address (#5707 S13)", () => {
  const VIEW_KEYS = [
    "view",
    "tab",
    "status",
    "method",
    "market",
    "size",
    "page",
    "open",
  ];
  const typingPause = () =>
    act(() => new Promise((resolve) => setTimeout(resolve, 350)));
  const reviewSomchai = () =>
    screen.findByRole("button", { name: "Review request from somchai.p" });

  it("a deep link reproduces the view: the sub-page, its filter, the page and the open request", async () => {
    startAt(
      "/withdraw?view=pending&tab=review&method=bank&page=2&open=w-pending",
    );
    h.getWithdraws.mockImplementation(async (query) =>
      query.status === "awaiting_payout_details"
        ? page([awaitingBank], 1)
        : page([pendingBank], 38),
    );
    renderPage();
    expect(
      await screen.findByRole("dialog", { name: "Review withdrawal" }),
    ).toBeTruthy();
    expect(h.getWithdraws).toHaveBeenCalledWith({
      status: "pending",
      method: "bank",
      market: undefined,
      sort: "oldest",
      search: undefined,
      page: 2,
      limit: 25,
    });
    expect(screen.getByText("Page 2 of 2")).toBeTruthy();
    expect(screen.getByLabelText("Payout method")).toHaveValue("bank");
    const row = screen
      .getAllByRole("row")
      .find((r) => r.textContent?.includes("somchai.p"));
    expect(row?.getAttribute("aria-current")).toBe("true");
    expect(address()).toBe(
      "/withdraw?view=pending&tab=review&method=bank&page=2&open=w-pending",
    );
  });

  it("the pager rewrites the address in place: Next writes page 2 and asks for it, Previous drops it", async () => {
    renderPage();
    await screen.findByRole("table", { name: "All requests" });
    const before = window.history.length;
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(address()).toBe("/withdraw?page=2");
    expect(h.getWithdraws).toHaveBeenLastCalledWith(
      expect.objectContaining({ page: 2 }),
    );
    expect(screen.getByText("Page 2 of 2")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Previous" }));
    expect(address()).toBe("/withdraw");
    // Page 1 is still in the cache, so it shows again without a new request.
    expect(screen.getByText("Page 1 of 2")).toBeTruthy();
    expect(window.history.length).toBe(before);
  });

  it("a filter drops the page and the open request, so the new list starts at page 1", async () => {
    startAt("/withdraw?page=3&open=w-pending");
    renderPage();
    expect(
      await screen.findByRole("dialog", { name: "Review withdrawal" }),
    ).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Status"), {
      target: { value: "returned" },
    });
    expect(address()).toBe("/withdraw?status=returned");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(h.getWithdraws).toHaveBeenLastCalledWith(
      expect.objectContaining({ status: "returned", page: 1 }),
    );
  });

  it("a new search starts at page 1, and its words never reach the address", async () => {
    startAt("/withdraw?status=pending&page=3");
    renderPage();
    await screen.findByRole("table", { name: "All requests" });
    expect(h.getWithdraws).toHaveBeenLastCalledWith(
      expect.objectContaining({ page: 3 }),
    );
    fireEvent.change(screen.getByRole("searchbox"), {
      target: { value: "Somchai 0812345678" },
    });
    await typingPause();
    expect(address()).toBe("/withdraw?status=pending");
    expect(h.getWithdraws).toHaveBeenLastCalledWith(
      expect.objectContaining({ search: "Somchai 0812345678", page: 1 }),
    );
  });

  it("a search box change that leaves the same words keeps the page", async () => {
    renderPage();
    await screen.findByRole("table", { name: "All requests" });
    fireEvent.change(screen.getByRole("searchbox"), {
      target: { value: "somchai" },
    });
    await typingPause();
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(address()).toBe("/withdraw?page=2");
    fireEvent.change(screen.getByRole("searchbox"), {
      target: { value: "somchai " },
    });
    await typingPause();
    expect(address()).toBe("/withdraw?page=2");
  });

  it("Forward to a request on a page still loading waits for that page, and does not drop it on the page before", async () => {
    let answer: (value: ResponseWithdraws) => void = () => {};
    h.getWithdraws.mockImplementation((query) =>
      query.page === 2
        ? new Promise<ResponseWithdraws>((resolve) => {
            answer = resolve;
          })
        : Promise.resolve(page([pendingBank, awaitingBank, approvedBank], 38)),
    );
    renderPage();
    await screen.findByRole("table", { name: "All requests" });
    act(() =>
      window.history.pushState(null, "", "/withdraw?page=2&open=w-crypto"),
    );
    await act(async () => {});
    expect(address()).toBe("/withdraw?page=2&open=w-crypto");
    expect(screen.queryByRole("dialog")).toBeNull();
    await act(async () => answer(page([manualCrypto], 38)));
    expect(
      await screen.findByRole("dialog", { name: "Review withdrawal" }),
    ).toBeTruthy();
    expect(address()).toBe("/withdraw?page=2&open=w-crypto");
  });

  it("Review opens the request as a new history entry; Back closes it and returns focus, and Back again steps to the earlier view", async () => {
    renderPage();
    fireEvent.click(
      await screen.findByRole("button", { name: /^Pending: 3 requests/ }),
    );
    const review = await reviewSomchai();
    const before = window.history.length;
    review.focus();
    fireEvent.click(review);
    expect(address()).toBe("/withdraw?view=pending&tab=review&open=w-pending");
    expect(window.history.length).toBe(before + 1);
    expect(screen.getByRole("dialog", { name: "Review withdrawal" }));

    act(() => window.history.back());
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(address()).toBe("/withdraw?view=pending&tab=review");
    expect(document.activeElement?.getAttribute("aria-label")).toBe(
      "Review request from somchai.p",
    );

    act(() => window.history.back());
    expect(address()).toBe("/withdraw");
    expect(
      await screen.findByRole("heading", {
        level: 1,
        name: "Withdraw requests",
      }),
    ).toBeTruthy();
  });

  it("Close steps Back, so the next Back goes to the earlier view, not to the same list again", async () => {
    renderPage();
    fireEvent.click(
      await screen.findByRole("button", { name: /^Pending: 3 requests/ }),
    );
    fireEvent.click(await reviewSomchai());
    fireEvent.click(screen.getByRole("button", { name: "Close withdrawal" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(address()).toBe("/withdraw?view=pending&tab=review");
    act(() => window.history.back());
    expect(address()).toBe("/withdraw");
  });

  it("a deep-linked request: Close keeps the admin on the page, drops it from the address in place, and focuses its row's Review", async () => {
    startAt("/withdraw?open=w-pending");
    renderPage();
    const panel = await screen.findByRole("dialog", {
      name: "Review withdrawal",
    });
    const before = window.history.length;
    fireEvent.click(
      within(panel).getByRole("button", { name: "Close withdrawal" }),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(address()).toBe("/withdraw");
    expect(window.history.length).toBe(before);
    expect(document.activeElement?.getAttribute("aria-label")).toBe(
      "Review request from somchai.p",
    );
  });

  it("a stale request (not in the list the server sent) opens nothing, leaves the address, and is never asked for", async () => {
    const stale = "66f1c2a9e4b07d3a1c5e8f99";
    startAt(`/withdraw?status=pending&open=${stale}`);
    renderPage();
    await screen.findByRole("table", { name: "All requests" });
    await vi.waitFor(() => expect(address()).toBe("/withdraw?status=pending"));
    expect(screen.queryByRole("dialog")).toBeNull();
    for (const [query] of h.getWithdraws.mock.calls) {
      expect(JSON.stringify(query)).not.toContain(stale);
    }
    expect(JSON.stringify(h.getWithdrawSummary.mock.calls)).not.toContain(
      stale,
    );
    expect(h.patch).not.toHaveBeenCalled();
    expect(h.markWithdrawPaid).not.toHaveBeenCalled();
  });

  it("bad values in the address fall back to the defaults with no crash: page 1, nothing open", async () => {
    startAt(
      `/withdraw?page=abc&open=${encodeURIComponent("somchai@example.com")}`,
    );
    renderPage();
    await screen.findByRole("table", { name: "All requests" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(address()).toBe("/withdraw");
    expect(h.getWithdraws).toHaveBeenCalled();
    for (const [query] of h.getWithdraws.mock.calls) {
      expect(query.page).toBe(1);
    }
  });

  it("a page past the end of the list falls back to page 1", async () => {
    startAt("/withdraw?page=9");
    h.getWithdraws.mockImplementation(async (query) =>
      query.page === 9 ? page([], 38) : page([pendingBank], 38),
    );
    renderPage();
    expect(
      await screen.findByRole("table", { name: "All requests" }),
    ).toBeTruthy();
    expect(address()).toBe("/withdraw");
    expect(h.getWithdraws).toHaveBeenCalledWith(
      expect.objectContaining({ page: 9 }),
    );
    expect(h.getWithdraws).toHaveBeenLastCalledWith(
      expect.objectContaining({ page: 1 }),
    );
  });

  it("changing the page closes the open request, so an address only names a request on its own page", async () => {
    renderPage();
    fireEvent.click(await reviewSomchai());
    expect(screen.getByRole("dialog", { name: "Review withdrawal" }));
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(address()).toBe("/withdraw?page=2");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("a request that leaves the list on a re-read stays open while the admin reads it", async () => {
    const { client } = renderPage();
    fireEvent.click(await reviewSomchai());
    h.getWithdraws.mockResolvedValue(page([awaitingBank, approvedBank], 37));
    await act(() => client.refetchQueries());
    await waitFor(() =>
      expect(
        screen
          .getAllByRole("row")
          .some((r) => r.textContent?.includes("somchai.p")),
      ).toBe(false),
    );
    await act(async () => {});
    expect(
      screen.getByRole("dialog", { name: "Review withdrawal" }),
    ).toBeTruthy();
    expect(address()).toBe("/withdraw?open=w-pending");
  });

  it("an admin with no market in scope: an open request in the address asks nothing and opens nothing", () => {
    h.perms.countrySet = [];
    startAt("/withdraw?open=w-pending&page=2");
    renderPage();
    expect(h.getWithdraws).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("Forward after a decision opens nothing: a decided request is never drawn from the row picked before it", async () => {
    startAt("/withdraw?view=pending&tab=review");
    let decided = false;
    h.getWithdraws.mockImplementation(async (query) => {
      if (query.status === "awaiting_payout_details") return page([], 0);
      return decided ? page([], 0) : page([pendingBank], 1);
    });
    h.patch.mockImplementation(async () => {
      decided = true;
      return { data: {} };
    });
    renderPage();
    fireEvent.click(await reviewSomchai());
    fireEvent.click(screen.getByRole("radio", { name: /^Reject/ }));
    fireEvent.change(screen.getByLabelText("Reason for rejection"), {
      target: { value: "Wrong account" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Reject withdrawal" }));
    expect(
      await screen.findByText("Rejected the request from somchai.p."),
    ).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole("table")).toBeNull());
    expect(address()).toBe("/withdraw?view=pending&tab=review");

    act(() => window.history.forward());
    await act(async () => {});
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("radio")).toBeNull();
    await vi.waitFor(() =>
      expect(address()).toBe("/withdraw?view=pending&tab=review"),
    );
    expect(h.patch).toHaveBeenCalledTimes(1);
  });

  it("after the API accepts, the panel closes at once, before the browser answers Back, so a second click cannot send again", async () => {
    // A browser answers Back a task later, with popstate.
    const realBack = window.history.back.bind(window.history);
    const pending: ReturnType<typeof setTimeout>[] = [];
    const back = vi.spyOn(window.history, "back").mockImplementation(() => {
      pending.push(setTimeout(realBack, 80));
    });
    onTestFinished(() => {
      pending.forEach(clearTimeout);
      back.mockRestore();
    });
    h.patch.mockResolvedValue({ data: {} });
    renderPage();
    fireEvent.click(await reviewSomchai());
    fireEvent.click(screen.getByRole("radio", { name: /^Reject/ }));
    fireEvent.change(screen.getByLabelText("Reason for rejection"), {
      target: { value: "Wrong account" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Reject withdrawal" }));
    expect(
      await screen.findByText("Rejected the request from somchai.p."),
    ).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Reject withdrawal" }),
    ).toBeNull();
    expect(address()).toBe("/withdraw?open=w-pending");
    expect(document.activeElement).not.toBe(document.body);
    await act(() => new Promise((resolve) => setTimeout(resolve, 120)));
    expect(address()).toBe("/withdraw");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(h.patch).toHaveBeenCalledTimes(1);
  });

  it("a new search closes the open request and drops it from the address with the page", async () => {
    startAt("/withdraw?page=2");
    renderPage();
    fireEvent.click(await reviewSomchai());
    expect(address()).toBe("/withdraw?page=2&open=w-pending");
    fireEvent.change(screen.getByRole("searchbox"), {
      target: { value: "zzz" },
    });
    await typingPause();
    expect(address()).toBe("/withdraw");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(h.getWithdraws).toHaveBeenLastCalledWith(
      expect.objectContaining({ search: "zzz", page: 1 }),
    );
  });

  it("a stale page that names a request drops both, so the request is not opened on page 1", async () => {
    startAt("/withdraw?page=9&open=w-pending");
    h.getWithdraws.mockImplementation(async (query) =>
      query.page === 9 ? page([], 38) : page([pendingBank], 38),
    );
    renderPage();
    await screen.findByRole("table", { name: "All requests" });
    await act(async () => {});
    expect(address()).toBe("/withdraw");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("closing a request whose row has left the list moves focus to the list's title", async () => {
    const { client } = renderPage();
    fireEvent.click(await reviewSomchai());
    h.getWithdraws.mockResolvedValue(page([awaitingBank, approvedBank], 37));
    await act(() => client.refetchQueries());
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "Review request from somchai.p" }),
      ).toBeNull(),
    );
    fireEvent.click(screen.getByRole("button", { name: "Close withdrawal" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    const title = screen.getByRole("heading", {
      level: 2,
      name: "All requests",
    });
    expect(title.getAttribute("tabindex")).toBe("-1");
    expect(document.activeElement).toBe(title);
  });

  it("a filter picked while a deep-linked request is open keeps focus on the filter", async () => {
    startAt("/withdraw?open=w-pending");
    renderPage();
    await screen.findByRole("dialog", { name: "Review withdrawal" });
    const status = screen.getByLabelText("Status");
    status.focus();
    fireEvent.change(status, { target: { value: "returned" } });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(status);
  });

  describe("in the app the address lands a task after the click that wrote it", () => {
    const landed = () =>
      act(() => new Promise((resolve) => setTimeout(resolve, 0)));

    it("a request picked before its address lands still stays open when a re-read drops it", async () => {
      const { client } = renderPage();
      const review = await reviewSomchai();
      lagAddress();
      fireEvent.click(review);
      await landed();
      expect(address()).toBe("/withdraw?open=w-pending");
      expect(screen.getByRole("dialog", { name: "Review withdrawal" }));
      h.getWithdraws.mockResolvedValue(page([awaitingBank, approvedBank], 37));
      await act(() => client.refetchQueries());
      await landed();
      expect(
        screen.getByRole("dialog", { name: "Review withdrawal" }),
      ).toBeTruthy();
      expect(address()).toBe("/withdraw?open=w-pending");
    });

    it("Review on another request, while the open one has left the list, opens the new one and keeps it in the address", async () => {
      const { client } = renderPage();
      fireEvent.click(await reviewSomchai());
      h.getWithdraws.mockResolvedValue(page([awaitingBank, approvedBank], 37));
      await act(() => client.refetchQueries());
      await waitFor(() =>
        expect(
          screen.queryByRole("button", {
            name: "Review request from somchai.p",
          }),
        ).toBeNull(),
      );
      lagAddress();
      const other = screen
        .getAllByRole("button", { name: /^(Review|View) request from / })
        .find((button) => button.dataset.withdrawOpen === awaitingBank._id);
      expect(other).toBeTruthy();
      fireEvent.click(other!);
      await landed();
      await landed();
      expect(address()).toBe(`/withdraw?open=${awaitingBank._id}`);
      const row = screen
        .getAllByRole("row")
        .find((r) => r.getAttribute("aria-current") === "true");
      expect(row?.textContent).not.toContain("somchai.p");
      expect(screen.getByRole("dialog")).toBeTruthy();
    });

    it("a decision on a deep-linked request closes the panel at once, before its address lands", async () => {
      startAt("/withdraw?open=w-pending");
      h.patch.mockResolvedValue({ data: {} });
      renderPage();
      await screen.findByRole("dialog", { name: "Review withdrawal" });
      lagAddress();
      fireEvent.click(screen.getByRole("radio", { name: /^Reject/ }));
      fireEvent.change(screen.getByLabelText("Reason for rejection"), {
        target: { value: "Wrong account" },
      });
      fireEvent.click(
        screen.getByRole("button", { name: "Reject withdrawal" }),
      );
      const done = "Rejected the request from somchai.p.";
      // Microtasks only: the address lands on a timer, after this.
      for (let i = 0; i < 10 && !screen.queryByText(done); i += 1) {
        await act(async () => {});
      }
      expect(screen.getByText(done)).toBeTruthy();
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(
        screen.queryByRole("button", { name: "Reject withdrawal" }),
      ).toBeNull();
      await landed();
      expect(address()).toBe("/withdraw");
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(h.patch).toHaveBeenCalledTimes(1);
    });
  });

  it("nothing personal reaches the address: only the view's keys, and the request as its id", async () => {
    renderPage();
    await screen.findByRole("table", { name: "All requests" });
    fireEvent.change(screen.getByLabelText("Status"), {
      target: { value: "pending" },
    });
    fireEvent.change(screen.getByLabelText("Market"), {
      target: { value: "TH" },
    });
    fireEvent.change(screen.getByRole("searchbox"), {
      target: { value: "Somchai somchai@example.com 0812345678" },
    });
    await typingPause();
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    fireEvent.click(await reviewSomchai());
    const params = new URLSearchParams(window.location.search);
    expect([...params.keys()].every((key) => VIEW_KEYS.includes(key))).toBe(
      true,
    );
    expect(params.get("open")).toBe("w-pending");
    expect(address()).toBe(
      "/withdraw?status=pending&market=TH&page=2&open=w-pending",
    );
    expect(decodeURIComponent(window.location.href)).not.toMatch(
      /somchai|0812345678|@/i,
    );
  });
});

describe("WithdrawPage: the Show size lives in the address (#5812 review round 5, M1)", () => {
  const listReads = () =>
    h.getWithdraws.mock.calls
      .map(
        ([query]) =>
          query as { page?: number; limit?: number; status?: string },
      )
      .filter((query) => query.limit !== 1);
  const showValue = () =>
    (screen.getByLabelText("Show") as HTMLSelectElement).value;

  // 60 requests, r1 to r60, sliced by the page and limit asked: r30 is on
  // page 1 at 50 rows and on page 2 at 25.
  function sixtyRequests() {
    const all = Array.from({ length: 60 }, (_, index) => ({
      ...pendingBank,
      _id: `r${index + 1}`,
    }));
    h.getWithdraws.mockImplementation(
      async (query: { page?: number; limit?: number }) => {
        const at = query.page ?? 1;
        const limit = query.limit ?? 25;
        return {
          data: all.slice((at - 1) * limit, at * limit),
          pagination: {
            page: at,
            limit,
            total: all.length,
            totalPages: Math.ceil(all.length / limit),
          },
        };
      },
    );
  }

  it("a link with size=50 reads 50 rows a page from the first read, and Show has 50 picked", async () => {
    startAt("/withdraw?view=pending&size=50");
    renderPage();
    await screen.findByRole("table", { name: "To review" });
    expect(showValue()).toBe("50");
    expect(listReads().length).toBeGreaterThan(0);
    for (const query of listReads()) {
      expect(query).toMatchObject({ status: "pending", page: 1, limit: 50 });
    }
    expect(screen.getByText("Showing 1 to 38 of 38 results")).toBeTruthy();
    expect(address()).toBe("/withdraw?view=pending&size=50");
  });

  it("Show 50 writes size=50 into the address in place, drops the page and closes the open request", async () => {
    startAt("/withdraw?page=2&open=w-pending");
    renderPage();
    await screen.findByRole("dialog", { name: "Review withdrawal" });
    const before = window.history.length;
    fireEvent.change(screen.getByLabelText("Show"), {
      target: { value: "50" },
    });
    expect(address()).toBe("/withdraw?size=50");
    expect(window.history.length).toBe(before);
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() =>
      expect(listReads().at(-1)).toMatchObject({ page: 1, limit: 50 }),
    );
    expect(showValue()).toBe("50");
  });

  it("after Show 50 and Review on r30 (page 2 at 25 rows), Back keeps size=50 and the list, and a reload of size=50&open=r30 opens that request again", async () => {
    sixtyRequests();
    renderPage();
    await screen.findByRole("table", { name: "All requests" });
    fireEvent.change(screen.getByLabelText("Show"), {
      target: { value: "50" },
    });
    expect(address()).toBe("/withdraw?size=50");
    const review = await waitFor(() => {
      const button = document.querySelector<HTMLElement>(
        '[data-withdraw-open="r30"]',
      );
      expect(button).not.toBeNull();
      return button as HTMLElement;
    });
    const before = window.history.length;
    fireEvent.click(review);
    expect(address()).toBe("/withdraw?size=50&open=r30");
    expect(window.history.length).toBe(before + 1);
    expect(screen.getByRole("dialog", { name: "Review withdrawal" }));

    // Back closes the request and keeps the list at 50 rows.
    act(() => window.history.back());
    expect(address()).toBe("/withdraw?size=50");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(showValue()).toBe("50");
    expect(screen.getByText("Showing 1 to 50 of 60 results")).toBeTruthy();
    expect(listReads().at(-1)).toMatchObject({ page: 1, limit: 50 });

    // Forward to the open request, then a reload (or Back from the member's
    // page, which mounts the page again) on that address.
    act(() => window.history.forward());
    expect(address()).toBe("/withdraw?size=50&open=r30");
    cleanup();
    h.getWithdraws.mockClear();
    renderPage();
    expect(
      await screen.findByRole("dialog", { name: "Review withdrawal" }),
    ).toBeTruthy();
    expect(listReads().length).toBeGreaterThan(0);
    for (const query of listReads()) {
      expect(query).toMatchObject({ page: 1, limit: 50 });
    }
    expect(showValue()).toBe("50");
    expect(address()).toBe("/withdraw?size=50&open=r30");
  });

  it.each(["7", "abc", "1000"])(
    "size=%s is not a Show size: the list reads 25, Show has 25, and the address drops it and never writes it back",
    async (bad) => {
      startAt(`/withdraw?status=pending&size=${bad}`);
      renderPage();
      await screen.findByRole("table", { name: "All requests" });
      await vi.waitFor(() =>
        expect(address()).toBe("/withdraw?status=pending"),
      );
      expect(showValue()).toBe("25");
      expect(listReads().length).toBeGreaterThan(0);
      for (const query of listReads()) expect(query.limit).toBe(25);
      fireEvent.click(screen.getByRole("button", { name: "Next" }));
      expect(address()).toBe("/withdraw?status=pending&page=2");
      fireEvent.change(screen.getByLabelText("Market"), {
        target: { value: "TH" },
      });
      expect(address()).toBe("/withdraw?status=pending&market=TH");
    },
  );

  it("the default 25 never appears in the address: a typed size=25 leaves, and no write at 25 adds it", async () => {
    startAt("/withdraw?size=25");
    renderPage();
    await screen.findByRole("table", { name: "All requests" });
    await vi.waitFor(() => expect(address()).toBe("/withdraw"));
    for (const query of listReads()) expect(query.limit).toBe(25);
    // Every history write from here on: none carries 25, even for a moment.
    const writes = [
      vi.spyOn(window.history, "replaceState"),
      vi.spyOn(window.history, "pushState"),
    ];
    onTestFinished(() => writes.forEach((spy) => spy.mockRestore()));

    fireEvent.change(screen.getByLabelText("Status"), {
      target: { value: "pending" },
    });
    expect(address()).toBe("/withdraw?status=pending");
    fireEvent.click(await screen.findByRole("button", { name: "Next" }));
    expect(address()).toBe("/withdraw?status=pending&page=2");
    fireEvent.change(screen.getByLabelText("Show"), {
      target: { value: "50" },
    });
    expect(address()).toBe("/withdraw?status=pending&size=50");
    fireEvent.change(screen.getByLabelText("Show"), {
      target: { value: "25" },
    });
    expect(address()).toBe("/withdraw?status=pending");
    // Page 1 at 25 is still fresh in the cache, so it is drawn with no read.
    expect(
      await screen.findByText("Showing 1 to 25 of 38 results"),
    ).toBeTruthy();
    expect(showValue()).toBe("25");

    fireEvent.click(
      await screen.findByRole("button", { name: /^Pending: 3 requests/ }),
    );
    expect(address()).toBe("/withdraw?view=pending&tab=review");
    await screen.findByRole("table", { name: "To review" });
    for (const link of screen.getAllByRole("link")) {
      expect(link.getAttribute("href") ?? "").not.toContain("size");
    }
    expect(window.location.search).not.toContain("size");
    const written = writes.flatMap((spy) =>
      spy.mock.calls.map((call) => String(call[2])),
    );
    expect(written).toContain("/withdraw?status=pending&size=50");
    for (const href of written) expect(href).not.toMatch(/size=25/);
  });

  it("size=50 is kept by Next, a filter, Clear filters, the frames, the tabs and the Back link", async () => {
    startAt("/withdraw?size=50");
    h.getWithdraws.mockResolvedValue(
      page([pendingBank, awaitingBank, approvedBank], 120),
    );
    renderPage();
    await screen.findByRole("table", { name: "All requests" });
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(address()).toBe("/withdraw?size=50&page=2");
    await waitFor(() =>
      expect(listReads().at(-1)).toMatchObject({ page: 2, limit: 50 }),
    );

    // A filter drops the page and keeps the size.
    h.getWithdraws.mockResolvedValue(page([]));
    fireEvent.change(screen.getByLabelText("Status"), {
      target: { value: "returned" },
    });
    expect(address()).toBe("/withdraw?status=returned&size=50");
    await waitFor(() =>
      expect(listReads().at(-1)).toMatchObject({
        status: "returned",
        page: 1,
        limit: 50,
      }),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Clear filters" }),
    );
    expect(address()).toBe("/withdraw?size=50");

    h.getWithdraws.mockResolvedValue(
      page([pendingBank, awaitingBank, approvedBank], 120),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: /^Pending: 3 requests/ }),
    );
    expect(address()).toBe("/withdraw?view=pending&tab=review&size=50");
    await screen.findByRole("table", { name: "To review" });
    expect(showValue()).toBe("50");
    expect(
      screen.getByRole("link", { name: "Back to Withdraw requests" }),
    ).toHaveAttribute("href", "/withdraw?size=50");
    expect(
      screen.getByRole("link", { name: /^Awaiting member details/ }),
    ).toHaveAttribute("href", "/withdraw?view=pending&tab=awaiting&size=50");
    fireEvent.change(screen.getByLabelText("Payout method"), {
      target: { value: "bank" },
    });
    expect(address()).toBe(
      "/withdraw?view=pending&tab=review&method=bank&size=50",
    );
  });
});

describe("WithdrawPage: stacked cards below 768px (#5707 S12)", () => {
  afterEach(unstubPhoneWidth);

  it("at 390px > each request is a card with its status beside the heading, member, transfer, pay-to and created as its facts, and Review in its action group, and no table", async () => {
    stubPhoneWidth(390);
    const { container } = renderPage();
    await screen.findByRole("list", { name: "All requests" });
    expect(screen.queryByRole("table")).toBeNull();
    expect(cardHeadings(container, "All requests")).toEqual([
      "Withdrawal request from somchai.p, w-pending",
      "Withdrawal request from nicha.w, w-awaiting",
      expect.stringMatching(/^Withdrawal request from .*, w-approved/),
    ]);
    const card = cardParts(
      cardNamed(
        container,
        "All requests",
        "Withdrawal request from somchai.p, w-pending",
      ),
    );
    // Under the view's h2 title.
    expect(card.level).toBe(3);
    expect(card.status?.textContent).toMatch(/\S/);
    expect(card.facts).toEqual(["Member", "Transfer", "Pay to", "Created"]);
    expect(card.fact("Pay to").textContent).toContain("Kasikorn Bank");
    // Market is not a card fact, so it sits under More details.
    expect(card.more).toEqual(["Market"]);
    expect(card.action("Review request from somchai.p")).toBeTruthy();
  });

  it("at 1280px > the table, not cards", async () => {
    stubPhoneWidth(1280);
    renderPage();
    expect(await screen.findByRole("table")).toBeTruthy();
    expect(screen.queryByRole("list", { name: "All requests" })).toBeNull();
  });
});
