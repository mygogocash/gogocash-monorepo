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
 * #1890 — the launch-market scope on the Conversions ledger.
 *
 * `conversions.market` is denormalised from `user.market` at ingest, so the
 * column is the row's own recorded market. A row the ingest could not
 * attribute has none, and must read as unknown rather than TH.
 */

const mocks = vi.hoisted(() => ({
  clearError: vi.fn(),
  getConversion: vi.fn(),
  replace: vi.fn(),
  push: vi.fn(),
  patch: vi.fn(),
  searchParams: new URLSearchParams(),
  countrySet: "all" as "all" | readonly string[],
}));

vi.mock("@/hooks/useApi", () => ({
  useApi: () => ({
    loading: false,
    error: null,
    getConversion: mocks.getConversion,
    clearError: mocks.clearError,
  }),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mocks.push, replace: mocks.replace }),
  useSearchParams: () => mocks.searchParams,
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    can: () => true,
    countrySet: mocks.countrySet,
    canMutateGlobal: true,
    isHq: mocks.countrySet === "all",
  }),
}));

vi.mock("@/lib/axios/client", () => ({
  default: { patch: mocks.patch },
}));

import ConversionTable from "./ConversionTable";

const ROW = {
  conversion_id: 670041412,
  offer_id: 42,
  aff_sub1: "u_1",
  aff_sub2: null,
  aff_sub3: null,
  aff_sub4: null,
  aff_sub5: null,
  adv_sub1: "order-1",
  adv_sub2: "",
  adv_sub3: "",
  adv_sub4: null,
  adv_sub5: "",
  datetime_conversion: new Date("2026-08-01T00:00:00.000Z"),
  conversion_status: "pending",
  affiliate_remarks: null,
  currency: "THB",
  sale_amount: "1200",
  payout: "24",
  base_payout: "24",
  bonus_payout: "0",
  merchant_id: 7,
  offer_name: "Shopee",
  createdAt: new Date("2026-08-01T00:00:00.000Z"),
  updatedAt: new Date("2026-08-01T00:00:00.000Z"),
  market: "PH",
};

const page = (data: unknown[] = []) => ({
  data,
  pagination: { page: 1, limit: 10, total: data.length, totalPages: 1 },
});

const marketSelect = () => screen.getByLabelText(/^market$/i);

/** Text of the Market cell in the (single) data row, located by header index. */
function marketCellText(): string {
  const headers = screen.getAllByRole("columnheader");
  const index = headers.findIndex((h) => h.textContent?.trim() === "Market");
  expect(index).toBeGreaterThanOrEqual(0);
  const rows = screen.getAllByRole("row");
  const cells = within(rows[rows.length - 1]).getAllByRole("cell");
  return cells[index].textContent?.trim() ?? "";
}

describe("ConversionTable market filter", () => {
  beforeEach(() => {
    mocks.clearError.mockReset();
    mocks.replace.mockReset();
    mocks.push.mockReset();
    mocks.patch.mockReset();
    mocks.getConversion.mockReset().mockResolvedValue(page());
    mocks.searchParams = new URLSearchParams();
    mocks.countrySet = "all";
  });

  afterEach(() => {
    cleanup();
  });

  it('given no ?market= > then "All markets" is selected and no market is sent', async () => {
    render(<ConversionTable />);

    await waitFor(() => expect(mocks.getConversion).toHaveBeenCalledTimes(1));
    expect(mocks.getConversion).toHaveBeenCalledWith(
      expect.objectContaining({ market: undefined }),
    );
    expect(marketSelect()).toHaveValue("");
    expect(mocks.replace).not.toHaveBeenCalled();
  });

  it("given ?market=VN > then the select shows VN and the fetch is scoped", async () => {
    mocks.searchParams = new URLSearchParams("market=VN");
    render(<ConversionTable />);

    await waitFor(() => expect(mocks.getConversion).toHaveBeenCalledTimes(1));
    expect(mocks.getConversion).toHaveBeenCalledWith(
      expect.objectContaining({ market: "VN", page: 1 }),
    );
    expect(marketSelect()).toHaveValue("VN");
  });

  it("given a market is picked > then only the URL changes (the effect owns the fetch)", async () => {
    const user = userEvent.setup();
    render(<ConversionTable />);

    await waitFor(() => expect(mocks.getConversion).toHaveBeenCalledTimes(1));
    mocks.getConversion.mockClear();

    await user.selectOptions(marketSelect(), "PH");

    expect(mocks.replace).toHaveBeenCalledWith("/conversion?market=PH", {
      scroll: false,
    });
    expect(mocks.getConversion).not.toHaveBeenCalled();
  });

  it("given ?key=conversion_id&search= in the URL > then the ledger searches that conversion id", async () => {
    mocks.searchParams = new URLSearchParams(
      "key=conversion_id&search=-4815162342",
    );
    render(<ConversionTable />);

    await waitFor(() => expect(mocks.getConversion).toHaveBeenCalled());
    expect(mocks.getConversion).toHaveBeenCalledWith(
      expect.objectContaining({
        key: "conversion_id",
        search: "-4815162342",
      }),
    );
    expect(screen.getByLabelText("Column")).toHaveValue("conversion_id");
  });

  it("given a search is already in the URL > then picking a market keeps it", async () => {
    const user = userEvent.setup();
    mocks.searchParams = new URLSearchParams("search=670041412&page=2");
    render(<ConversionTable />);

    await waitFor(() => expect(mocks.getConversion).toHaveBeenCalledTimes(1));
    await user.selectOptions(marketSelect(), "LA");

    expect(mocks.replace).toHaveBeenCalledWith(
      "/conversion?search=670041412&market=LA",
      { scroll: false },
    );
  });

  it("given an unparseable ?market=SEA > then it is stripped from the URL", async () => {
    mocks.searchParams = new URLSearchParams("market=SEA&search=670041412");
    render(<ConversionTable />);

    await waitFor(() => {
      expect(mocks.replace).toHaveBeenCalledWith(
        "/conversion?search=670041412",
        { scroll: false },
      );
    });
    expect(marketSelect()).toHaveValue("");
  });

  it("given ?market=SG > then it is kept, not stripped and not folded to TH", async () => {
    mocks.searchParams = new URLSearchParams("market=SG&search=670041412");
    render(<ConversionTable />);

    await waitFor(() => expect(mocks.getConversion).toHaveBeenCalled());
    expect(mocks.replace).not.toHaveBeenCalled();
  });

  it("renders the row's market in the Market column", async () => {
    mocks.getConversion.mockResolvedValue(page([ROW]));
    render(<ConversionTable />);

    await screen.findByText(/Shopee/);
    expect(marketCellText()).toBe("PH");
  });

  it("does not fetch when the country assignment is empty", async () => {
    mocks.countrySet = [];
    render(<ConversionTable />);

    expect(await screen.findByText(/no offers found/i)).toBeInTheDocument();
    expect(mocks.getConversion).not.toHaveBeenCalled();
  });

  it("given a TH country set > then Vietnam is not a market option", async () => {
    mocks.countrySet = ["TH"];
    render(<ConversionTable />);

    await waitFor(() => expect(mocks.getConversion).toHaveBeenCalledTimes(1));
    const options = within(marketSelect())
      .getAllByRole("option")
      .map((option) => option.getAttribute("value"));
    expect(options).toEqual(["", "TH"]);
    expect(options).not.toContain("VN");
  });

  it("renders an unattributed conversion as a dash, not TH", async () => {
    mocks.getConversion.mockResolvedValue(
      page([{ ...ROW, market: undefined }]),
    );
    render(<ConversionTable />);

    await screen.findByText(/Shopee/);
    expect(marketCellText()).toBe("—");
  });
});
