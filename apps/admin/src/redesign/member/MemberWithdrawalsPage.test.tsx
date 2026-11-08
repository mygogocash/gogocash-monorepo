// @vitest-environment happy-dom
import { QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FRAME_ICON_PATHS } from "../frame/frameIcons";
import MemberWithdrawalsPage from "./MemberWithdrawalsPage";
import { memberLinks } from "./memberLinks";

import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";
import {
  PHONE_WIDTH,
  stubViewportWidth,
} from "@/redesign/testing/narrowViewport";
import { stackedCard } from "@/redesign/testing/stackedCards";

const h = vi.hoisted(() => ({ fetcherPost: vi.fn() }));

vi.mock("@/lib/axios/client", () => ({
  default: { patch: vi.fn() },
  fetcherPost: h.fetcherPost,
  fetcher: vi.fn(),
}));
vi.mock("@/lib/api", () => ({ apiClient: { markWithdrawPaid: vi.fn() } }));
vi.mock("@/hooks/useObjectUrl", () => ({ useObjectUrl: () => null }));
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({ apiRole: "admin", can: () => true, isHq: true }),
}));

const at = (y: number, m: number, d: number, h = 0, min = 0) =>
  new Date(y, m - 1, d, h, min).toISOString();

const base = {
  address: "",
  account_number: "0123456789",
  account_name: "สมชาย ใจดี | Somchai Jaidee",
  bank_name: "Kasikorn Bank",
  percent_fee: 1,
  method: "bank_transfer",
  tx_hash: "",
  tx_hash_record: "",
  user_id: "u1",
  conversion_id: [],
  currency: "THB",
  __v: 0,
};

beforeEach(() => {
  h.fetcherPost.mockResolvedValue({
    user: { _id: "u1", username: "somchai.p", email: "s@example.com" },
    withdrawMethods: [
      {
        _id: "m1",
        account_no: "0123456789",
        account_name: "สมชาย ใจดี | Somchai Jaidee",
        bank_name: "Kasikorn Bank",
        method: "bank_transfer",
        is_default: true,
      },
    ],
    withdrawList: [
      {
        ...base,
        _id: "w1",
        amount_total: 2000,
        amount_net: 1980,
        status: "pending",
        mycashback_id: [],
        slip_file: "",
        createdAt: at(2026, 10, 14, 9, 12),
        updatedAt: at(2026, 10, 14, 9, 12),
      },
      // w1's MCB leg: its own row, pointing at the GoGoCash request.
      {
        ...base,
        _id: "w1-mcb",
        amount_total: 300,
        amount_net: 300,
        status: "pending",
        mycashback_id: ["mcb2"],
        parent_withdraw_id: "w1",
        slip_file: "",
        createdAt: at(2026, 10, 14, 9, 12),
        updatedAt: at(2026, 10, 14, 9, 12),
      },
      {
        ...base,
        _id: "w2",
        amount_total: 2500,
        amount_net: 2480,
        status: "approved",
        mycashback_id: ["mcb1"],
        slip_file: "slip.png",
        createdAt: at(2026, 9, 28, 10, 5),
        updatedAt: at(2026, 9, 28, 10, 5),
      },
    ],
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function renderPage() {
  return render(
    <QueryClientProvider client={makeTestQueryClient()}>
      <MemberWithdrawalsPage
        userId="u1"
        heading="Somchai Jaidee"
        chip={{ initials: "SJ", text: "Somchai Jaidee · somchai.p" }}
        links={memberLinks("u1", null, true)}
      />
    </QueryClientProvider>,
  );
}

describe("MemberWithdrawalsPage as board 5A draws it (owner, 25 Oct 2026)", () => {
  it("figures > requested, rejected, returned and withdrawn", async () => {
    renderPage();
    expect(
      screen.getByRole("heading", { level: 1, name: "Withdrawals" }),
    ).toBeTruthy();
    expect(
      await screen.findByText("1 request · asked 2,300.00 THB"),
    ).toBeTruthy();
    expect(screen.getByText("Requested withdraw")).toBeTruthy();
    expect(screen.getByText("Total withdrawn")).toBeTruthy();
  });

  it("payout methods > the saved account with both names and Default", async () => {
    renderPage();
    const table = await screen.findByRole("table", { name: "Payout methods" });
    expect(within(table).getByText("Kasikorn Bank")).toBeTruthy();
    expect(within(table).getByText("สมชาย ใจดี")).toBeTruthy();
    // The pill's tick is the check icon, not a typed mark (#5739 I2).
    const pill = within(table).getByText("Default", { selector: "span" });
    expect(pill.textContent).toBe("Default");
    expect(pill.querySelector("svg path")?.getAttribute("d")).toBe(
      FRAME_ICON_PATHS.check,
    );
    expect(screen.getByText("1 saved")).toBeTruthy();
    // The member's payout form asks for no address (owner, 25 Oct 2026).
    expect(
      within(table).queryByRole("columnheader", { name: "Address" }),
    ).toBeNull();
    // What the admin types into the bank app, one copy button each.
    for (const name of [
      "Copy bank name",
      "Copy account name",
      "Copy account number",
    ]) {
      expect(within(table).getByRole("button", { name })).toBeTruthy();
    }
  });

  it("requests > Update opens the review panel; the Wallet filter narrows", async () => {
    renderPage();
    const table = await screen.findByRole("table", {
      name: "Withdrawal requests",
    });
    // The MCB leg folds into its request: one row, GGC + MCB.
    expect(screen.getByText("2 total")).toBeTruthy();
    expect(within(table).getByText("GGC + MCB")).toBeTruthy();
    expect(within(table).getByText("2,300.00 THB")).toBeTruthy();
    expect(within(table).getByText("2,280.00 THB")).toBeTruthy();
    expect(within(table).getByText("Attached")).toBeTruthy();
    // Details: bank, ac. no., TH name, EN name, each with a copy button.
    for (const name of [
      "Copy bank name",
      "Copy account number",
      "Copy account name (TH)",
      "Copy account name (EN)",
    ]) {
      expect(within(table).getAllByRole("button", { name })).toHaveLength(2);
    }
    // Ac. no., TH name and EN name share one font and size (owner, 25 Oct 2026).
    const [number] = within(table).getAllByText("0123456789");
    const [thai] = within(table).getAllByText("สมชาย ใจดี");
    const [english] = within(table).getAllByText("Somchai Jaidee");
    expect(number?.className).toBe(thai?.className);
    expect(english?.className).toBe(thai?.className);
    fireEvent.click(within(table).getByRole("button", { name: "Update" }));
    expect(
      screen.getByRole("dialog", { name: "Review withdrawal" }),
    ).toBeTruthy();
    fireEvent.change(
      within(
        screen.getByRole("search", { name: "Search withdrawal requests" }),
      ).getByLabelText("Wallet"),
      { target: { value: "GGC" } },
    );
    expect(within(table).queryByRole("button", { name: "View" })).toBeNull();
    expect(within(table).getByRole("button", { name: "Update" })).toBeTruthy();
  });

  it("requests > Clear filters puts Status, Wallet, Method and the search back and draws every request again (#5812 review M3)", async () => {
    renderPage();
    await screen.findByRole("table", { name: "Withdrawal requests" });
    const filters = screen.getByRole("search", {
      name: "Search withdrawal requests",
    });
    const firstOption = (label: string) =>
      [
        ...(within(filters).getByLabelText(label) as HTMLSelectElement).options,
      ].find((option) => option.value)?.value;
    fireEvent.change(within(filters).getByLabelText("Status"), {
      target: { value: firstOption("Status") },
    });
    fireEvent.change(within(filters).getByLabelText("Wallet"), {
      target: { value: "MCB" },
    });
    fireEvent.change(within(filters).getByLabelText("Method"), {
      target: { value: firstOption("Method") },
    });
    const search = within(filters).getByRole("searchbox", {
      name: "Search withdrawal requests",
    });
    fireEvent.change(search, { target: { value: "no such bank" } });
    const clear = await screen.findByRole("button", { name: "Clear filters" });
    expect(screen.getByText("No requests match these filters.")).toBeTruthy();
    clear.focus();
    fireEvent.click(clear);
    for (const label of ["Status", "Wallet", "Method"]) {
      expect(within(filters).getByLabelText(label)).toHaveValue("");
    }
    expect(search).toHaveValue("");
    const table = screen.getByRole("table", { name: "Withdrawal requests" });
    expect(within(table).getByRole("button", { name: "Update" })).toBeTruthy();
    expect(within(table).getByRole("button", { name: "View" })).toBeTruthy();
    expect(document.activeElement).not.toBe(document.body);
  });
});

describe("MemberWithdrawalsPage below 768px (#5707 S12)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("payout methods > a card per account with both names, and Default in its head", async () => {
    stubViewportWidth(PHONE_WIDTH);
    renderPage();
    const list = await screen.findByRole("list", { name: "Payout methods" });
    expect(screen.queryByRole("table", { name: "Payout methods" })).toBeNull();
    expect(within(list).getAllByRole("listitem")).toHaveLength(1);
    const card = stackedCard(list, "Payout method 1");
    expect(card.status().textContent).toBe("Default");
    expect(card.fact("bank").textContent).toContain("Kasikorn Bank");
    expect(card.fact("name").textContent).toContain("สมชาย ใจดี");
    expect(
      within(card.fact("number")).getByRole("button", {
        name: "Copy account number",
      }),
    ).toBeTruthy();
  });

  it("requests > each card has its status in the head and Update in its action group, which opens the review panel", async () => {
    stubViewportWidth(PHONE_WIDTH);
    renderPage();
    const list = await screen.findByRole("list", {
      name: "Withdrawal requests",
    });
    expect(
      screen.queryByRole("table", { name: "Withdrawal requests" }),
    ).toBeNull();
    expect(within(list).getAllByRole("listitem")).toHaveLength(2);
    const first = stackedCard(list, "Withdrawal request 1");
    expect(first.status().textContent).toContain("Pending");
    expect(first.fact("wallet").textContent).toBe("GGC + MCB");
    expect(first.fact("requested").textContent).toBe("2,300.00 THB");
    expect(first.fact("net").textContent).toBe("2,280.00 THB");
    expect(
      stackedCard(list, "Withdrawal request 2").status().textContent,
    ).toContain("Approved");
    fireEvent.click(
      within(first.actions()).getByRole("button", { name: "Update" }),
    );
    expect(
      screen.getByRole("dialog", { name: "Review withdrawal" }),
    ).toBeTruthy();
  });

  it("keeps the tables from 768px", async () => {
    stubViewportWidth(768);
    renderPage();
    expect(
      await screen.findByRole("table", { name: "Payout methods" }),
    ).toBeTruthy();
    expect(screen.queryByRole("list", { name: "Payout methods" })).toBeNull();
  });
});
