// @vitest-environment happy-dom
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
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Permission } from "@/lib/rbac";
import { ROLE_PERMISSIONS } from "@/lib/rbac/permissions";
import type { ResponseWithdraws } from "@/types/api";

const h = vi.hoisted(() => ({
  search: "",
  push: vi.fn(),
  replace: vi.fn(),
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

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: h.push, replace: h.replace }),
  useSearchParams: () => new URLSearchParams(h.search),
}));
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

import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";

import { formatDateTimeLine } from "../format";
import { stubPhoneWidth, unstubPhoneWidth } from "../testing/narrowViewport";
import { cardHeadings, cardNamed, cardParts } from "../testing/stackedCard";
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
    pagination: { page: 1, limit: 10, total, totalPages: 1 },
  };
}

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <WithdrawPage />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  h.search = "";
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
    expect(screen.getByRole("heading", { name: "Withdrawal requests" }));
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
      h.search = "view=pending&tab=review";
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
      h.search = "view=transferred&tab=all";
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
      h.search = "view=pending&tab=review";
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
      h.search = "view=pending&tab=review";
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
      limit: 10,
    });
  });

  it("a frame opens its view: Pending, and PromptPay on the Transferred page", async () => {
    renderPage();
    fireEvent.click(
      await screen.findByRole("button", { name: /^Pending: 3 requests/ }),
    );
    expect(h.push).toHaveBeenCalledWith("/withdraw?view=pending&tab=review", {
      scroll: false,
    });
    fireEvent.click(screen.getByRole("button", { name: /^PromptPay: 8/ }));
    expect(h.push).toHaveBeenCalledWith(
      "/withdraw?view=transferred&tab=promptpay",
      { scroll: false },
    );
  });

  it("the filter row writes the URL, so the view is linkable", async () => {
    renderPage();
    await screen.findByRole("table", { name: "All requests" });
    fireEvent.change(screen.getByLabelText("Status"), {
      target: { value: "returned" },
    });
    expect(h.replace).toHaveBeenCalledWith("/withdraw?status=returned", {
      scroll: false,
    });
    fireEvent.change(screen.getByLabelText("Payout method"), {
      target: { value: "promptpay" },
    });
    expect(h.replace).toHaveBeenCalledWith("/withdraw?method=promptpay", {
      scroll: false,
    });
  });

  it("filters from the URL reach the list and the frames", async () => {
    h.search = "status=pending&method=crypto&market=TH";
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
    expect(
      await screen.findByText("No requests match these filters."),
    ).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("an admin with no market in scope asks the API nothing, as the old page", () => {
    h.perms.countrySet = [];
    renderPage();
    expect(h.getWithdraws).not.toHaveBeenCalled();
    expect(h.getWithdrawSummary).not.toHaveBeenCalled();
    expect(screen.getByText("No requests match these filters.")).toBeTruthy();
  });
});

const classesOf = (el: Element | null | undefined) =>
  (el?.getAttribute("class") ?? "").split(/\s+/);

describe("WithdrawPage: overview as the Option2 board draws it (owner, 25 Oct 2026)", () => {
  it("header > the 44px wallet tile, the title, Sample data, and the subtitle under the title", async () => {
    renderPage();
    const title = screen.getByRole("heading", {
      level: 1,
      name: "Withdrawal requests",
    });
    const row = title.parentElement;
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
    expect(classesOf(subtitle)).toContain("ml-14");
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
    // board's 1440 they are exactly its 210, 160 and 180px…
    expect(head.style.gridTemplateColumns).toBe(
      "minmax(192px, 210fr) minmax(140px, 160fr) minmax(160px, 180fr) 64px 100px 140px 108px",
    );
    // …and they shrink only to their widest line (a full member ID and its
    // copy button is 192px). The table never gets narrower than its columns:
    // 16px sides, six 12px gaps and the tracks' least sizes.
    expect(table.style.minWidth).toBe("1008px");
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

  it("rows > order line, seconds on the time, a dotted pill, and pay-to with no copy button", async () => {
    h.getWithdraws.mockResolvedValue(
      page([{ ...approvedBank, conversion_id: [48211, 48230] }], 38),
    );
    renderPage();
    const table = await screen.findByRole("table", { name: "All requests" });
    const row = within(table).getAllByRole("row")[1];
    expect(
      within(row).getByText("Order: GGC · Conversion IDs: 48211, 48230"),
    ).toBeTruthy();
    expect(within(row).getByText(/^\d{2}:\d{2}:\d{2}$/)).toBeTruthy();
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

  it("pager > inside the table frame: Showing, Previous, Page 1 of 4, Next", async () => {
    renderPage();
    const table = await screen.findByRole("table", { name: "All requests" });
    // The card: the columns scroll inside it, the pager stays under them.
    const frame = table.parentElement?.parentElement as HTMLElement;
    expect(frame.className.split(/\s+/)).toContain("border");
    expect(
      within(frame).getByText("Showing 1 to 10 of 38 results"),
    ).toBeTruthy();
    expect(within(frame).getByText("Page 1 of 4")).toBeTruthy();
    expect(
      within(frame).getByRole("button", { name: "Previous" }),
    ).toBeDisabled();
    expect(within(frame).getByRole("button", { name: "Next" })).toBeEnabled();
    expect(screen.queryByText("Show")).toBeNull();
  });
});

describe("WithdrawPage: sub-pages", () => {
  it("Pending › To review lists pending oldest first, with both tab counts", async () => {
    h.search = "view=pending&tab=review";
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
      limit: 10,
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
    expect(screen.getByText("To transfer:")).toBeTruthy();
    expect(screen.getByText("≈ 7,095.00 THB").tagName).toBe("STRONG");
    expect(
      screen.getByRole("link", { name: "All withdrawal requests" }),
    ).toHaveAttribute("href", "/withdraw");
    expect(screen.queryByLabelText("Status")).toBeNull();
  });

  it("Transferred › Crypto excludes the unsettled states and filters crypto", async () => {
    h.search = "view=transferred&tab=crypto";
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
