// @vitest-environment happy-dom
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * #1890 — component-level cover for the market `<select>`.
 *
 * `src/lib/marketFilter.test.ts` proves the four pure helpers. It cannot prove
 * the component calls them: a table that imports `pathWithMarket` and then
 * forgets to render the select, or renders it but fetches without the market,
 * passes every helper test. These are the assertions that fail when the wiring
 * is missing rather than the arithmetic.
 */

const mocks = vi.hoisted(() => ({
  clearError: vi.fn(),
  getWithdraws: vi.fn(),
  replace: vi.fn(),
  push: vi.fn(),
  searchParams: new URLSearchParams(),
  countrySet: "all" as "all" | readonly string[],
}));

vi.mock("@/hooks/useApi", () => ({
  useApi: () => ({
    loading: false,
    error: null,
    getWithdraws: mocks.getWithdraws,
    clearError: mocks.clearError,
  }),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    replace: mocks.replace,
    push: mocks.push,
  }),
  useSearchParams: () => mocks.searchParams,
}));

vi.mock("./ModalWithdraw", () => ({ default: () => null }));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    can: () => true,
    countrySet: mocks.countrySet,
    canMutateGlobal: true,
    isHq: mocks.countrySet === "all",
  }),
}));

import WithdrawTable from "./WithdrawTable";

const ROW = {
  _id: "w_1",
  user_id: {
    _id: "u_1",
    username: "somchai",
    email: "somchai@example.com",
    address: "",
  },
  address: "",
  account_number: "1234567890",
  account_name: "Somchai",
  bank_name: "SCB",
  amount_total: 500,
  amount_net: 480,
  percent_fee: 4,
  status: "pending",
  method: "bank_transfer",
  tx_hash: "",
  conversion_id: [],
  market: "VN",
  createdAt: new Date("2026-08-01T00:00:00.000Z"),
};

const page = (data: unknown[] = []) => ({
  data,
  pagination: { page: 1, limit: 10, total: data.length, totalPages: 1 },
});

const marketSelect = () => screen.getByLabelText(/^market$/i);

describe("WithdrawTable market filter", () => {
  beforeEach(() => {
    mocks.clearError.mockReset();
    mocks.replace.mockReset();
    mocks.push.mockReset();
    mocks.getWithdraws.mockReset().mockResolvedValue(page());
    mocks.searchParams = new URLSearchParams();
    mocks.countrySet = "all";
  });

  afterEach(() => {
    cleanup();
  });

  it('given no ?market= > then "All markets" is selected and no market is sent', async () => {
    render(<WithdrawTable />);

    await waitFor(() => expect(mocks.getWithdraws).toHaveBeenCalledTimes(2));
    expect(mocks.getWithdraws).toHaveBeenCalledWith(
      expect.objectContaining({ market: undefined }),
    );
    expect(marketSelect()).toHaveValue("");
    expect(mocks.replace).not.toHaveBeenCalled();
  });

  it("given ?market=VN > then the select shows VN and the fetch is scoped", async () => {
    mocks.searchParams = new URLSearchParams("market=VN");
    render(<WithdrawTable />);

    await waitFor(() => expect(mocks.getWithdraws).toHaveBeenCalledTimes(2));
    expect(mocks.getWithdraws).toHaveBeenCalledWith(
      expect.objectContaining({ market: "VN", page: 1 }),
    );
    expect(marketSelect()).toHaveValue("VN");
  });

  it("given a market is picked > then only the URL changes (the effect owns the fetch)", async () => {
    const user = userEvent.setup();
    render(<WithdrawTable />);

    await waitFor(() => expect(mocks.getWithdraws).toHaveBeenCalledTimes(2));
    mocks.getWithdraws.mockClear();

    await user.selectOptions(marketSelect(), "PH");

    expect(mocks.replace).toHaveBeenCalledWith("/withdraw?market=PH", {
      scroll: false,
    });
    // No searchParams change in this mock, so nothing re-fetches — which is
    // the proof that the handler itself does not fetch (no double-fetch).
    expect(mocks.getWithdraws).not.toHaveBeenCalled();
  });

  it("given other filters are already set > then picking a market keeps them", async () => {
    const user = userEvent.setup();
    mocks.searchParams = new URLSearchParams("status=pending&page=3");
    render(<WithdrawTable />);

    await waitFor(() => expect(mocks.getWithdraws).toHaveBeenCalledTimes(2));
    await user.selectOptions(marketSelect(), "LA");

    // Pagination is dropped on purpose: page 3 of TH is not page 3 of LA.
    expect(mocks.replace).toHaveBeenCalledWith(
      "/withdraw?status=pending&market=LA",
      { scroll: false },
    );
  });

  // The reviewer finding: an unparseable market was parsed away but left in
  // the address bar, so an unfiltered table sat under a URL claiming `SG`.
  it("given an unlaunched ?market=SG > then it is stripped from the URL", async () => {
    mocks.searchParams = new URLSearchParams("market=SG&status=pending");
    render(<WithdrawTable />);

    await waitFor(() => {
      expect(mocks.replace).toHaveBeenCalledWith("/withdraw?status=pending", {
        scroll: false,
      });
    });
    expect(marketSelect()).toHaveValue("");
  });

  // The standalone Market column was folded into "Method" — a whole column for
  // a two-letter code did not pay for itself. The market must still be VISIBLE
  // per row, which is what this suite exists to guarantee; only where it is
  // rendered changed, so the assertion moved with it rather than being dropped.
  it("renders the row's market inside the Method column", async () => {
    // Serve the row to the query that would really return it: ROW is
    // `pending`, so it belongs to the Pending queue. Answering BOTH requests
    // with it would render it twice and findByText would match two nodes.
    mocks.getWithdraws.mockImplementation((q?: { status?: string }) =>
      Promise.resolve(q?.status === "pending" ? page([ROW]) : page()),
    );
    render(<WithdrawTable />);

    expect(
      await screen.findByRole("columnheader", { name: "Method" }),
    ).toBeInTheDocument();
    // Market now reads as a labelled line in that column, not a bare cell.
    expect(await screen.findByText(/^Market:\s*VN$/)).toBeInTheDocument();
    expect(screen.queryByRole("columnheader", { name: "Market" })).toBeNull();
  });

  it("does not fetch when the country assignment is empty", async () => {
    mocks.countrySet = [];
    render(<WithdrawTable />);

    expect(await screen.findByText(/no offers found/i)).toBeInTheDocument();
    expect(mocks.getWithdraws).not.toHaveBeenCalled();
  });

  it("given a TH country set > then Vietnam is not a market option", async () => {
    mocks.countrySet = ["TH"];
    render(<WithdrawTable />);

    await waitFor(() => expect(mocks.getWithdraws).toHaveBeenCalledTimes(2));
    const options = within(marketSelect())
      .getAllByRole("option")
      .map((option) => option.getAttribute("value"));
    expect(options).toEqual(["", "TH"]);
    expect(options).not.toContain("VN");
  });
});
