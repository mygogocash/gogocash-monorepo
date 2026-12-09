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
import toast from "react-hot-toast";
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
    expect(
      within(log).getByRole("columnheader", { name: "Changed by" }),
    ).toBeTruthy();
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

const CLAIMS_ABOUT = "Could not load this member's claims.";
const SUBMIT_ABOUT = "Could not submit this claim.";
const FREEZE_ABOUT = "Could not change this freeze.";
const REF_ID = "11111111-1111-4111-8111-111111111111";
const LIST_HREF = "/withdraw/u1";

function clientAnswer(
  status: number,
  data: unknown,
  headers?: Record<string, string>,
) {
  return { status, data, headers };
}

function apiBody(statusCode: number, message: string) {
  return {
    statusCode,
    message,
    timestamp: "2026-11-06T05:00:00.000Z",
    path: "/admin/wallet",
  };
}

function claimsBlock(): HTMLElement {
  const block = screen
    .getByRole("heading", { name: "Missing conversion claims" })
    .closest("section");
  if (!block) throw new Error("no claims block");
  return block as HTMLElement;
}

function freezeBlock(): HTMLElement {
  const block = screen
    .getByRole("heading", { name: "Wallet freeze" })
    .closest("section");
  if (!block) throw new Error("no freeze block");
  return block as HTMLElement;
}

describe("MemberWalletPage > a failed claims read uses the error kit", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function rejectOpen(error: unknown) {
    api.getMissingOrders.mockImplementation(
      async ({ status }: { status: string }) => {
        if (status.includes("pending")) throw error;
        return { data: [] };
      },
    );
  }

  it("the claims chip is a dash while the claims load, never 0 open", () => {
    api.getMissingOrders.mockImplementation(() => new Promise(() => {}));
    renderPage();
    expect(within(claimsBlock()).getByText("— open")).toBeTruthy();
    expect(within(claimsBlock()).queryByText("0 open")).toBeNull();
  });

  it("the claims chip stays a dash after the read failed, never 0 open", async () => {
    rejectOpen(clientAnswer(500, apiBody(500, "Counting timed out")));
    renderPage();
    await within(claimsBlock()).findByRole("alert");
    expect(within(claimsBlock()).getByText("— open")).toBeTruthy();
    expect(within(claimsBlock()).queryByText("0 open")).toBeNull();
  });

  it("a 403 shows the server's words and leaves the wallet figures", async () => {
    rejectOpen(clientAnswer(403, apiBody(403, "Claims are closed to you.")));
    renderPage();
    const alert = await within(claimsBlock()).findByRole("alert");
    expect(alert.textContent).toContain("Claims are closed to you.");
    expect(alert.textContent?.startsWith(CLAIMS_ABOUT)).toBe(true);
    expect(
      within(claimsBlock()).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
    expect(screen.getByText("9,860.25 THB")).toBeTruthy();
    expect(document.activeElement).not.toBe(document.body);
  });

  it("a 500 the server wrote carries a Ref outside the alert", async () => {
    rejectOpen(
      clientAnswer(500, apiBody(500, "Counting timed out"), {
        "x-request-id": REF_ID,
      }),
    );
    renderPage();
    const block = claimsBlock();
    const alert = await within(block).findByRole("alert");
    expect(alert.textContent).toContain(
      "Could not load. The server had a problem.",
    );
    expect(alert.textContent).toContain("Counting timed out");
    expect(alert.textContent).not.toContain(REF_ID);
    expect(within(block).getByText(`Ref: ${REF_ID}`)).toBeTruthy();
    expect(
      within(block).getByRole("button", { name: "Try again" }),
    ).toBeTruthy();
  });

  it("a 404 offers Back to the list", async () => {
    rejectOpen(clientAnswer(404, apiBody(404, "User not found")));
    renderPage();
    expect(
      (await within(claimsBlock()).findByRole("alert")).textContent,
    ).toContain("It was moved or removed.");
    expect(
      within(claimsBlock()).getByRole("link", { name: "Back to the list" }),
    ).toHaveAttribute("href", LIST_HREF);
  });

  it("a 409 offers Reload", async () => {
    rejectOpen(clientAnswer(409, apiBody(409, "The claim list changed.")));
    renderPage();
    const alert = await within(claimsBlock()).findByRole("alert");
    expect(alert.textContent).toContain(
      "Someone changed it since you opened it.",
    );
    expect(
      within(claimsBlock()).getByRole("button", { name: "Reload" }),
    ).toBeTruthy();
  });

  it("a 401 says the session ended", async () => {
    rejectOpen(clientAnswer(401, apiBody(401, "jwt expired")));
    renderPage();
    const alert = await within(claimsBlock()).findByRole("alert");
    expect(alert.textContent).toContain("Your session ended.");
    expect(screen.getByRole("link", { name: /Sign in/ })).toBeTruthy();
    expect(alert.textContent).not.toContain("jwt expired");
  });

  it("a 422 is a read the server did not accept", async () => {
    rejectOpen(clientAnswer(422, apiBody(422, "status must be a list")));
    renderPage();
    const alert = await within(claimsBlock()).findByRole("alert");
    expect(alert.textContent).toContain(
      "Could not load. The server did not accept the request.",
    );
    expect(
      within(claimsBlock()).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
  });

  it("a network error is no answer, not the raw string", async () => {
    rejectOpen(new Error("Network Error"));
    renderPage();
    const alert = await within(claimsBlock()).findByRole("alert");
    expect(alert.textContent).toContain("Could not load. No answer came back.");
    expect(alert.textContent).not.toContain("Network Error");
  });

  it("a 429 stays in the status region from the loading state", async () => {
    let fail: (error: unknown) => void = () => {};
    api.getMissingOrders.mockImplementation(
      ({ status }: { status: string }) => {
        if (!status.includes("pending")) return Promise.resolve({ data: [] });
        return new Promise((_resolve, reject) => {
          fail = reject;
        });
      },
    );
    renderPage();
    await within(claimsBlock()).findByText("Loading…");
    screen.getByLabelText("Reason (required)").focus();
    const before = within(claimsBlock()).getAllByRole("status");
    fail(clientAnswer(429, ""));
    await waitFor(() => {
      expect(
        before.some((node) =>
          node.textContent?.includes("Too many requests right now."),
        ),
      ).toBe(true);
    });
    expect(before.every((node) => node.isConnected)).toBe(true);
  });
});

describe("MemberWalletPage > a failed claim submit uses the error kit", () => {
  async function submitHung(fail: { current: (error: unknown) => void }) {
    api.putMissingOrderSubmit.mockReturnValue(
      new Promise((_resolve, reject) => {
        fail.current = reject;
      }),
    );
    renderPage();
    const table = await screen.findByRole("table", {
      name: "Missing conversion claims",
    });
    fireEvent.click(
      within(table).getByRole("button", { name: "Submit to partner" }),
    );
    return table;
  }

  it("a 403 is the server's words, the other claim stays, and there is no toast", async () => {
    api.putMissingOrderSubmit.mockRejectedValue(
      clientAnswer(403, apiBody(403, "You cannot submit this claim.")),
    );
    renderPage();
    const table = await screen.findByRole("table", {
      name: "Missing conversion claims",
    });
    fireEvent.click(
      within(table).getByRole("button", { name: "Submit to partner" }),
    );
    const alert = await within(table).findByRole("alert");
    expect(alert.textContent).toContain("You cannot submit this claim.");
    expect(alert.textContent?.startsWith(SUBMIT_ABOUT)).toBe(true);
    expect(
      within(table).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
    expect(within(table).getByText("Central Online")).toBeTruthy();
    expect(toast.error).not.toHaveBeenCalled();
    expect(document.activeElement).not.toBe(document.body);
  });

  it("a 409 names the conversion and offers Reload", async () => {
    api.putMissingOrderSubmit.mockRejectedValue(
      clientAnswer(
        409,
        apiBody(409, "Conversion 48577 already tracks this claim."),
      ),
    );
    renderPage();
    const table = await screen.findByRole("table", {
      name: "Missing conversion claims",
    });
    fireEvent.click(
      within(table).getByRole("button", { name: "Submit to partner" }),
    );
    const alert = await within(table).findByRole("alert");
    expect(alert.textContent).toContain(
      "Someone changed it since you opened it.",
    );
    expect(alert.textContent).toContain(
      "Conversion 48577 already tracks this claim.",
    );
    expect(within(table).getByRole("button", { name: "Reload" })).toBeTruthy();
    expect(
      within(table).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
  });

  it("a 500 the server wrote says it may have been saved, with a Ref", async () => {
    api.putMissingOrderSubmit.mockRejectedValue(
      clientAnswer(500, apiBody(500, "Counting timed out"), {
        "x-request-id": REF_ID,
      }),
    );
    renderPage();
    const table = await screen.findByRole("table", {
      name: "Missing conversion claims",
    });
    fireEvent.click(
      within(table).getByRole("button", { name: "Submit to partner" }),
    );
    const alert = await within(table).findByRole("alert");
    expect(alert.textContent).toContain(
      "The server had a problem. It may have been saved.",
    );
    expect(alert.textContent).not.toContain(REF_ID);
    expect(within(table).getByText(`Ref: ${REF_ID}`)).toBeTruthy();
  });

  it("a 404 offers Back to the list", async () => {
    api.putMissingOrderSubmit.mockRejectedValue(
      clientAnswer(404, apiBody(404, "Claim c1 not found")),
    );
    renderPage();
    const table = await screen.findByRole("table", {
      name: "Missing conversion claims",
    });
    fireEvent.click(
      within(table).getByRole("button", { name: "Submit to partner" }),
    );
    expect((await within(table).findByRole("alert")).textContent).toContain(
      "It was moved or removed.",
    );
    expect(
      within(table).getByRole("link", { name: "Back to the list" }),
    ).toHaveAttribute("href", LIST_HREF);
  });

  it("a 401 says the session ended and the draft stays", async () => {
    api.putMissingOrderSubmit.mockRejectedValue(
      clientAnswer(401, apiBody(401, "jwt expired")),
    );
    renderPage();
    const table = await screen.findByRole("table", {
      name: "Missing conversion claims",
    });
    fireEvent.click(
      within(table).getByRole("button", { name: "Submit to partner" }),
    );
    const alert = await within(table).findByRole("alert");
    expect(alert.textContent).toContain("Your session ended.");
    expect(alert.textContent).toContain("Your draft stays on this page.");
    expect(screen.getByRole("link", { name: /Sign in/ })).toBeTruthy();
  });

  it("a network error is no answer", async () => {
    api.putMissingOrderSubmit.mockRejectedValue(new Error("Network Error"));
    renderPage();
    const table = await screen.findByRole("table", {
      name: "Missing conversion claims",
    });
    fireEvent.click(
      within(table).getByRole("button", { name: "Submit to partner" }),
    );
    const alert = await within(table).findByRole("alert");
    expect(alert.textContent).toContain(
      "No answer came back. It may have been saved.",
    );
    expect(alert.textContent).not.toContain("Network Error");
  });

  it("a 429 stays in the status region while the reason field still has focus", async () => {
    const fail = { current: (_error: unknown) => {} };
    const table = await submitHung(fail);
    const reason = screen.getByLabelText("Reason (required)");
    reason.focus();
    const before = within(table).getAllByRole("status");
    fail.current(clientAnswer(429, ""));
    await waitFor(() => {
      expect(
        before.some((node) =>
          node.textContent?.includes("Too many requests right now."),
        ),
      ).toBe(true);
    });
    expect(before.every((node) => node.isConnected)).toBe(true);
    expect(within(table).queryByRole("alert")).toBeNull();
  });
});

describe("MemberWalletPage > a failed freeze uses the error kit", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  async function typeReason(value = "Bank check failed") {
    renderPage();
    // "Not frozen" is the freeze read, so the button is no longer waiting on
    // the wallet. The claims table is up too, so its loading line is gone.
    await screen.findByText("Not frozen");
    await screen.findByRole("table", { name: "Missing conversion claims" });
    fireEvent.change(screen.getByLabelText("Reason (required)"), {
      target: { value },
    });
  }

  it("a short reason leaves Freeze off and draws no alert", async () => {
    await typeReason("no");
    expect(
      (
        screen.getByRole("button", {
          name: "Freeze wallet",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(api.putWalletFreeze).not.toHaveBeenCalled();
  });

  it("a 403 shows the server's words with no Try again and no toast", async () => {
    api.putWalletFreeze.mockRejectedValue(
      clientAnswer(403, apiBody(403, "You cannot freeze this wallet.")),
    );
    await typeReason();
    fireEvent.click(screen.getByRole("button", { name: "Freeze wallet" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("You cannot freeze this wallet.");
    expect(alert.textContent?.startsWith(FREEZE_ABOUT)).toBe(true);
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(toast.error).not.toHaveBeenCalled();
    expect(document.activeElement).not.toBe(document.body);
    expect(screen.getByText("Central Online")).toBeTruthy();
  });

  it("a 422 names Reason and focuses it", async () => {
    api.putWalletFreeze.mockRejectedValue(
      clientAnswer(422, apiBody(422, "reason must be longer")),
    );
    await typeReason();
    fireEvent.click(screen.getByRole("button", { name: "Freeze wallet" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain(
      "Not done: Reason (required) needs a fix.",
    );
    expect(screen.getByLabelText("Reason (required)")).toHaveFocus();
  });

  it("a 409 offers Reload", async () => {
    api.putWalletFreeze.mockRejectedValue(
      clientAnswer(409, apiBody(409, "The wallet was already frozen.")),
    );
    await typeReason();
    fireEvent.click(screen.getByRole("button", { name: "Freeze wallet" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain(
      "Someone changed it since you opened it.",
    );
    expect(screen.getByRole("button", { name: "Reload" })).toBeTruthy();
  });

  it("a 404 offers Back to the list", async () => {
    api.putWalletFreeze.mockRejectedValue(
      clientAnswer(404, apiBody(404, "User not found")),
    );
    await typeReason();
    fireEvent.click(screen.getByRole("button", { name: "Freeze wallet" }));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "It was moved or removed.",
    );
    expect(
      screen.getByRole("link", { name: "Back to the list" }),
    ).toHaveAttribute("href", LIST_HREF);
  });

  it("a 401 says the session ended", async () => {
    api.putWalletFreeze.mockRejectedValue(
      clientAnswer(401, apiBody(401, "jwt expired")),
    );
    await typeReason();
    fireEvent.click(screen.getByRole("button", { name: "Freeze wallet" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Your session ended.");
    expect(alert.textContent).toContain("Your draft stays on this page.");
  });

  it("a 500 the server wrote says it may have been saved, with a Ref", async () => {
    api.putWalletFreeze.mockRejectedValue(
      clientAnswer(500, apiBody(500, "Counting timed out"), {
        "x-request-id": REF_ID,
      }),
    );
    await typeReason();
    fireEvent.click(screen.getByRole("button", { name: "Freeze wallet" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain(
      "The server had a problem. It may have been saved.",
    );
    expect(within(freezeBlock()).getByText(`Ref: ${REF_ID}`)).toBeTruthy();
    expect(alert.textContent).not.toContain(REF_ID);
  });

  it("a network error is no answer", async () => {
    api.putWalletFreeze.mockRejectedValue(new Error("Network Error"));
    await typeReason();
    fireEvent.click(screen.getByRole("button", { name: "Freeze wallet" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain(
      "No answer came back. It may have been saved.",
    );
    expect(alert.textContent).not.toContain("Network Error");
  });

  it("a 429 stays in the status region while the reason field has focus", async () => {
    let fail: (error: unknown) => void = () => {};
    api.putWalletFreeze.mockReturnValue(
      new Promise((_resolve, reject) => {
        fail = reject;
      }),
    );
    await typeReason();
    const reason = screen.getByLabelText("Reason (required)");
    reason.focus();
    fireEvent.submit(reason.closest("form") as HTMLFormElement);
    reason.focus();
    const before = screen.getAllByRole("status");
    fail(clientAnswer(429, ""));
    await waitFor(() => {
      expect(
        before.some((node) =>
          node.textContent?.includes("Too many requests right now."),
        ),
      ).toBe(true);
    });
    expect(before.every((node) => node.isConnected)).toBe(true);
  });

  it("an offline freeze says so in the status region", async () => {
    vi.stubGlobal("navigator", { ...navigator, onLine: false });
    let fail: (error: unknown) => void = () => {};
    api.putWalletFreeze.mockReturnValue(
      new Promise((_resolve, reject) => {
        fail = reject;
      }),
    );
    await typeReason();
    const reason = screen.getByLabelText("Reason (required)");
    reason.focus();
    fireEvent.submit(reason.closest("form") as HTMLFormElement);
    reason.focus();
    const before = screen.getAllByRole("status");
    fail(new Error("Network Error"));
    await waitFor(() => {
      expect(
        before.some((node) => node.textContent?.includes("You are offline.")),
      ).toBe(true);
    });
    expect(before.every((node) => node.isConnected)).toBe(true);
  });
});
