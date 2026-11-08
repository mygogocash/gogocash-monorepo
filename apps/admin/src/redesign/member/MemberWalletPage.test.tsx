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
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import MemberWalletPage from "./MemberWalletPage";
import { memberLinks } from "./memberLinks";

import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";
import {
  PHONE_WIDTH,
  stubViewportWidth,
} from "@/redesign/testing/narrowViewport";
import { stackedCard } from "@/redesign/testing/stackedCards";

const api = vi.hoisted(() => ({
  getMissingOrders: vi.fn(),
  putMissingOrderSubmit: vi.fn(),
  getWalletDetail: vi.fn(),
  getWalletFreezeLog: vi.fn(),
  putWalletFreeze: vi.fn(),
  putWalletUnfreeze: vi.fn(),
  fetcherPost: vi.fn(),
}));

vi.mock("@/lib/api/adminModulesApi", () => ({
  getMissingOrders: api.getMissingOrders,
  putMissingOrderSubmit: api.putMissingOrderSubmit,
  getWalletDetail: api.getWalletDetail,
  getWalletFreezeLog: api.getWalletFreezeLog,
  putWalletFreeze: api.putWalletFreeze,
  putWalletUnfreeze: api.putWalletUnfreeze,
}));
vi.mock("@/lib/axios/client", () => ({
  fetcherPost: api.fetcherPost,
  fetcher: vi.fn(),
}));
vi.mock("react-hot-toast", () => ({
  default: { success: vi.fn(), error: vi.fn() },
}));

const at = (y: number, m: number, d: number, h = 0, min = 0) =>
  new Date(y, m - 1, d, h, min).toISOString();

beforeEach(() => {
  const recent = new Date();
  recent.setDate(recent.getDate() - 3);
  api.fetcherPost.mockResolvedValue({
    fee: { system: 20 },
    allConversions: [
      {
        conversion_id: 48577,
        offer_name: "Shopee",
        conversion_status: "approved",
        sale_amount: 2450,
        payout: 98,
        currency: "THB",
        datetime_conversion: recent.toISOString(),
        adv_sub1: "order 2410-88412",
        affiliate_remarks: "",
      },
      {
        conversion_id: 48512,
        offer_name: "Lazada",
        conversion_status: "pending",
        sale_amount: 1200,
        payout: 36,
        currency: "THB",
        datetime_conversion: recent.toISOString(),
        affiliate_remarks: "",
      },
    ],
  });
  api.getMissingOrders.mockImplementation(
    async ({ status }: { status: string }) => ({
      data: status.includes("pending")
        ? [
            {
              id: "c1",
              merchantName: "Shopee",
              orderId: "2410-77310",
              orderAmount: 1850,
              purchaseDate: at(2026, 10, 8),
              submittedDate: at(2026, 10, 12, 18, 20),
              status: "pending",
            },
            {
              id: "c2",
              merchantName: "Central Online",
              orderId: "CO-7712045",
              orderAmount: 2340,
              purchaseDate: at(2026, 9, 29),
              submittedDate: at(2026, 10, 3, 21, 14),
              status: "under_review",
              partnerSubmittedByName: "nok.s",
              partnerSubmittedAt: at(2026, 10, 4, 9, 30),
            },
          ]
        : [],
    }),
  );
  api.getWalletDetail.mockResolvedValue({
    wallet: { status: "active" },
    recentTransactions: [],
  });
  api.getWalletFreezeLog.mockResolvedValue({
    data: [
      {
        occurred_at: at(2026, 8, 13, 9, 2),
        action: "wallet.unfrozen",
        reason: "Bank account check passed",
        actor_label: "ploy.k",
        actor_role: "approver",
      },
    ],
    meta: { total: 1, page: 1, limit: 20, totalPages: 1 },
  });
  api.putMissingOrderSubmit.mockResolvedValue({});
  api.putWalletFreeze.mockResolvedValue({});
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function renderPage() {
  return render(
    <QueryClientProvider client={makeTestQueryClient()}>
      <MemberWalletPage
        userId="u1"
        heading="Somchai Jaidee"
        chip={{ initials: "SJ", text: "Somchai Jaidee · somchai.p" }}
        links={memberLinks("u1", null, true)}
        figures={{
          totals: [
            { status: "approved", totalTHB: 9860.25 },
            { status: "pending", totalTHB: 28.8 },
            { status: "rejected", totalTHB: 45 },
          ],
          ggcNet: 990.25,
          ggcPending: false,
          ggcError: false,
          mcb: {
            detail: {
              totalMyCashbackTHB: 2880,
              availableTHB: 380,
              withdrawnTHB: 2500,
              pendingTHB: 0,
            },
          },
        }}
      />
    </QueryClientProvider>,
  );
}

describe("MemberWalletPage as board 4A draws it (owner, 25 Oct 2026)", () => {
  it("wallet > the five figures, the MyCashback rows under its own", async () => {
    renderPage();
    expect(
      screen.getByRole("heading", { level: 1, name: "Wallet and conversions" }),
    ).toBeTruthy();
    expect(screen.getByText("9,860.25 THB")).toBeTruthy();
    expect(screen.getByText("990.25 THB")).toBeTruthy();
    expect(screen.getByText("380.00 THB")).toBeTruthy();
    expect(screen.getByText("2,880.00 THB")).toBeTruthy();
    expect(screen.getByText("28.80 THB")).toBeTruthy();
    expect(screen.getByText("45.00 THB")).toBeTruthy();
    expect(await screen.findByText("wallet not frozen")).toBeTruthy();
  });

  it("claims > New goes to the partner; Submitted opens the claim", async () => {
    renderPage();
    const table = await screen.findByRole("table", {
      name: "Missing conversion claims",
    });
    expect(screen.getByText("2 open")).toBeTruthy();
    fireEvent.click(
      within(table).getByRole("button", { name: "Submit to partner" }),
    );
    await waitFor(() =>
      expect(api.putMissingOrderSubmit).toHaveBeenCalledWith("c1"),
    );
    expect(
      within(table).getByRole("link", { name: "Open" }).getAttribute("href"),
    ).toBe("/missing-orders?claim=c2");
    expect(within(table).getByText("Waiting for the partner")).toBeTruthy();
  });

  it("all conversions > counted, the reward link, filtered by Status, paged", async () => {
    renderPage();
    const table = await screen.findByRole("table", { name: "All conversions" });
    await waitFor(() => expect(within(table).getByText("48577")).toBeTruthy());
    expect(screen.getByText("2 total")).toBeTruthy();
    expect(
      screen
        .getByRole("link", { name: "Give reward or compensation" })
        .getAttribute("href"),
    ).toBe("/reward");
    expect(screen.getByText("Showing 1 to 2 of 2 results")).toBeTruthy();
    fireEvent.change(
      within(
        screen.getByRole("search", { name: "Search all conversions" }),
      ).getByLabelText("Status"),
      { target: { value: "Pending" } },
    );
    expect(within(table).queryByText("48577")).toBeNull();
    expect(within(table).getByText("48512")).toBeTruthy();
  });

  it("all conversions > every one older than the 6 months the list opens with: says so, with no Clear filters that would change nothing (#5812 review M4)", async () => {
    const old = new Date();
    old.setMonth(old.getMonth() - 8);
    api.fetcherPost.mockResolvedValue({
      fee: { system: 20 },
      allConversions: [
        {
          conversion_id: 40001,
          offer_name: "Shopee",
          conversion_status: "approved",
          sale_amount: 900,
          payout: 30,
          currency: "THB",
          datetime_conversion: old.toISOString(),
          affiliate_remarks: "",
        },
      ],
    });
    renderPage();
    expect(
      await screen.findByText("No conversions in the last 6 months."),
    ).toBeTruthy();
    expect(
      screen.queryByText("No conversions match these filters."),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Clear filters" })).toBeNull();
  });

  // One filter at a time: each one makes the list filtered, so the words say
  // so and Clear filters is offered (#5812 review r2, M1).
  const conversion = (id: number, offer: string, monthsAgo: number) => {
    const at = new Date();
    at.setMonth(at.getMonth() - monthsAgo);
    return {
      conversion_id: id,
      offer_name: offer,
      conversion_status: "approved",
      sale_amount: 900,
      payout: 30,
      currency: "THB",
      datetime_conversion: at.toISOString(),
      affiliate_remarks: "",
    };
  };

  it.each([
    // A quest reward from 8 months back: its type alone, in the last 6
    // months, finds nothing.
    [
      "Type",
      [
        conversion(40001, "Shopee", 1),
        conversion(40002, "reward_conversion_quest", 8),
      ],
      "Type",
      "GoGoQuest",
    ],
    ["Status", [conversion(40001, "Shopee", 1)], "Status", "Rejected"],
    ["Date", [conversion(40001, "Shopee", 2)], "Date", "Last 30 days"],
    ["the search", [conversion(40001, "Shopee", 1)], null, "no such order"],
  ] as const)(
    "all conversions > empty with only %s changed: the filtered words and Clear filters",
    async (_label, rows, label, value) => {
      api.fetcherPost.mockResolvedValue({
        fee: { system: 20 },
        allConversions: rows,
      });
      renderPage();
      const table = await screen.findByRole("table", {
        name: "All conversions",
      });
      await waitFor(() =>
        expect(within(table).getByText("40001")).toBeTruthy(),
      );
      const filters = screen.getByRole("search", {
        name: "Search all conversions",
      });
      fireEvent.change(
        label
          ? within(filters).getByLabelText(label)
          : within(filters).getByRole("searchbox", {
              name: "Search all conversions",
            }),
        { target: { value } },
      );
      expect(
        await screen.findByText("No conversions match these filters."),
      ).toBeTruthy();
      expect(
        screen.queryByText("No conversions in the last 6 months."),
      ).toBeNull();
      expect(
        screen.getByRole("button", { name: "Clear filters" }),
      ).toBeTruthy();
    },
  );

  it("all conversions > Clear filters puts Type, Status, Date and the search back and draws every row again (#5812 review M3)", async () => {
    renderPage();
    const table = await screen.findByRole("table", { name: "All conversions" });
    await waitFor(() => expect(within(table).getByText("48577")).toBeTruthy());
    const filters = screen.getByRole("search", {
      name: "Search all conversions",
    });
    const type = within(filters).getByLabelText("Type") as HTMLSelectElement;
    const firstType = [...type.options].find((option) => option.value)?.value;
    expect(firstType).toBeTruthy();
    fireEvent.change(type, { target: { value: firstType } });
    fireEvent.change(within(filters).getByLabelText("Status"), {
      target: { value: "Approved" },
    });
    fireEvent.change(within(filters).getByLabelText("Date"), {
      target: { value: "Last 30 days" },
    });
    fireEvent.change(
      within(filters).getByRole("searchbox", {
        name: "Search all conversions",
      }),
      { target: { value: "no such order" } },
    );
    const clear = await screen.findByRole("button", { name: "Clear filters" });
    expect(
      screen.getByText("No conversions match these filters."),
    ).toBeTruthy();
    clear.focus();
    fireEvent.click(clear);
    expect(within(filters).getByLabelText("Type")).toHaveValue("");
    expect(within(filters).getByLabelText("Status")).toHaveValue("");
    expect(within(filters).getByLabelText("Date")).toHaveValue("Last 6 months");
    expect(
      within(filters).getByRole("searchbox", {
        name: "Search all conversions",
      }),
    ).toHaveValue("");
    const again = screen.getByRole("table", { name: "All conversions" });
    expect(within(again).getByText("48577")).toBeTruthy();
    expect(within(again).getByText("48512")).toBeTruthy();
    expect(document.activeElement).not.toBe(document.body);
  });

  it("freeze > each row stacks its 170px label over the value below 400px, as KeyValueList does (#5789 review r1, L1)", async () => {
    renderPage();
    expect(await screen.findByText("Not frozen")).toBeTruthy();
    for (const label of ["Status", "Last change"]) {
      const row = screen
        .getAllByText(label)
        .map((el) => el.parentElement as HTMLElement)
        .find((el) => el.className.includes("170px"));
      expect(row, `the ${label} row`).toBeTruthy();
      expect(row?.style.gridTemplateColumns).toBe("");
      expect(row?.className.split(/\s+/)).toEqual(
        expect.arrayContaining([
          "grid-cols-1",
          "min-[400px]:grid-cols-[170px_minmax(0,1fr)_28px]",
        ]),
      );
    }
  });

  it("freeze > the state, the last change, and Freeze wallet once a reason is given", async () => {
    renderPage();
    expect(await screen.findByText("Not frozen")).toBeTruthy();
    expect(screen.getByText("Can withdraw")).toBeTruthy();
    expect(
      await screen.findByText("Unfrozen 13/08/2026 · 09:02 by ploy.k"),
    ).toBeTruthy();
    const freeze = screen.getByRole("button", { name: "Freeze wallet" });
    expect((freeze as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Reason (required)"), {
      target: { value: "Same bank as another member" },
    });
    fireEvent.click(freeze);
    await waitFor(() =>
      expect(api.putWalletFreeze).toHaveBeenCalledWith({
        userId: "u1",
        reason: "Same bank as another member",
      }),
    );
  });

  it("freeze log > who changed it, with their role", async () => {
    renderPage();
    const log = await screen.findByRole("table", { name: "Freeze log" });
    expect(within(log).getByText("ploy.k · Approver")).toBeTruthy();
    expect(screen.getByText("1 change")).toBeTruthy();
  });
});

describe("MemberWalletPage below 768px (#5707 S12)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("claims > Submit to partner and Open sit in each card's action group, with the status in its head", async () => {
    stubViewportWidth(PHONE_WIDTH);
    renderPage();
    const list = await screen.findByRole("list", {
      name: "Missing conversion claims",
    });
    expect(
      screen.queryByRole("table", { name: "Missing conversion claims" }),
    ).toBeNull();
    expect(within(list).getAllByRole("listitem")).toHaveLength(2);
    const fresh = stackedCard(
      list,
      "Claim Shopee order 2410-77310 · bought 08/10/2026",
    );
    expect(fresh.status().textContent).toContain("New");
    fireEvent.click(
      within(fresh.actions()).getByRole("button", {
        name: "Submit to partner",
      }),
    );
    await waitFor(() =>
      expect(api.putMissingOrderSubmit).toHaveBeenCalledWith("c1"),
    );
    const sent = stackedCard(
      list,
      "Claim Central Online order CO-7712045 · bought 29/09/2026",
    );
    expect(sent.status().textContent).toContain("Waiting for the partner");
    expect(
      within(sent.actions())
        .getByRole("link", { name: "Open" })
        .getAttribute("href"),
    ).toBe("/missing-orders?claim=c2");
  });

  it("claims > a Submit still running when the window crosses 768px stays off on the card, so no second PUT goes out", async () => {
    const viewport = stubViewportWidth(1024);
    api.putMissingOrderSubmit.mockReturnValue(new Promise(() => {}));
    renderPage();
    const table = await screen.findByRole("table", {
      name: "Missing conversion claims",
    });
    fireEvent.click(
      within(table).getByRole("button", { name: "Submit to partner" }),
    );
    await waitFor(() =>
      expect(api.putMissingOrderSubmit).toHaveBeenCalledTimes(1),
    );
    act(() => viewport.resize(PHONE_WIDTH));
    const list = await screen.findByRole("list", {
      name: "Missing conversion claims",
    });
    const submit = within(
      stackedCard(
        list,
        "Claim Shopee order 2410-77310 · bought 08/10/2026",
      ).actions(),
    ).getByRole("button", { name: "Submit to partner" }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    fireEvent.click(submit);
    expect(api.putMissingOrderSubmit).toHaveBeenCalledTimes(1);
  });

  it("claims > after the 200, Submit stays off until the claims re-read lands, so it cannot be pressed again in between", async () => {
    stubViewportWidth(PHONE_WIDTH);
    renderPage();
    const list = await screen.findByRole("list", {
      name: "Missing conversion claims",
    });
    const reads = api.getMissingOrders.mock.calls.length;
    // The re-read after the submit never answers.
    api.getMissingOrders.mockReturnValue(new Promise(() => {}));
    const submit = within(
      stackedCard(
        list,
        "Claim Shopee order 2410-77310 · bought 08/10/2026",
      ).actions(),
    ).getByRole("button", { name: "Submit to partner" }) as HTMLButtonElement;
    fireEvent.click(submit);
    await waitFor(() =>
      expect(api.getMissingOrders.mock.calls.length).toBeGreaterThan(reads),
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(api.putMissingOrderSubmit).toHaveBeenCalledTimes(1);
    expect(submit.disabled).toBe(true);
  });

  it("all conversions > a card per conversion with its status in the head, filtered by Status as the table is", async () => {
    stubViewportWidth(PHONE_WIDTH);
    renderPage();
    const list = await screen.findByRole("list", { name: "All conversions" });
    expect(screen.queryByRole("table", { name: "All conversions" })).toBeNull();
    await waitFor(() => expect(list.textContent).toContain("48577"));
    expect(within(list).getAllByRole("listitem")).toHaveLength(2);
    expect(
      stackedCard(list, "Conversion 1 Shopee").status().textContent,
    ).toContain("Approved");
    expect(
      stackedCard(list, "Conversion 2 Lazada").status().textContent,
    ).toContain("Pending");
    fireEvent.change(
      within(
        screen.getByRole("search", { name: "Search all conversions" }),
      ).getByLabelText("Status"),
      { target: { value: "Pending" } },
    );
    expect(list.textContent).not.toContain("48577");
    expect(list.textContent).toContain("48512");
  });

  it("freeze log > a card per change headed by what happened, when and who, with the change in its head", async () => {
    stubViewportWidth(PHONE_WIDTH);
    renderPage();
    const list = await screen.findByRole("list", { name: "Freeze log" });
    expect(screen.queryByRole("table", { name: "Freeze log" })).toBeNull();
    expect(within(list).getAllByRole("listitem")).toHaveLength(1);
    const card = stackedCard(
      list,
      "Unfrozen 13/08/2026 09:02 by ploy.k · Approver",
    );
    expect(card.status().textContent).toBe("Unfrozen");
    expect(card.fact("by").textContent).toBe("ploy.k · Approver");
  });

  it("keeps the tables from 768px", async () => {
    stubViewportWidth(768);
    renderPage();
    expect(
      await screen.findByRole("table", { name: "Freeze log" }),
    ).toBeTruthy();
    expect(screen.queryByRole("list", { name: "Freeze log" })).toBeNull();
  });
});
