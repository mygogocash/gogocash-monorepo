// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  clearError: vi.fn(),
  getConversion: vi.fn(),
  replace: vi.fn(),
  push: vi.fn(),
  patch: vi.fn(),
  searchParams: new URLSearchParams(),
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
    countrySet: "all",
    canMutateGlobal: true,
    isHq: true,
  }),
}));

vi.mock("@/lib/axios/client", () => ({
  default: { patch: mocks.patch },
}));

import ConversionTable from "./ConversionTable";

const TH_ROW = {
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
  market: "TH",
};

const VN_ROW = {
  ...TH_ROW,
  conversion_id: 880000001,
  offer_name: "Adidas VN - CPS",
  currency: "USD",
  sale_amount: "4",
  payout: "0.16",
  market: "VN",
  original_currency: "VND",
  original_payout: 4000,
  ingest_fx_rate: 0.00004,
  ingest_fx_at: new Date("2026-08-19T01:00:00.000Z"),
};

const VN_ROW_BOT = {
  ...VN_ROW,
  conversion_id: 880000002,
  offer_name: "Lazada VN - CPS",
  ingest_fx_source: "bot.or.th/Stat-ExchangeRate/v2/DAILY_AVG_EXG_RATE",
  ingest_fx_bot_day: "2026-10-02",
  ingest_fx_last_good: false,
};

const page = (data: unknown[] = []) => ({
  data,
  pagination: { page: 1, limit: 10, total: data.length, totalPages: 1 },
});

describe("ConversionTable ingest FX modal", () => {
  beforeEach(() => {
    mocks.clearError.mockReset();
    mocks.replace.mockReset();
    mocks.push.mockReset();
    mocks.patch.mockReset();
    mocks.getConversion.mockReset().mockResolvedValue(page());
    mocks.searchParams = new URLSearchParams();
  });

  afterEach(() => {
    cleanup();
  });

  it("given a VND pin > then the quick view shows original currency and rate", async () => {
    mocks.getConversion.mockResolvedValue(page([VN_ROW]));
    const user = userEvent.setup();
    render(<ConversionTable />);

    await user.click(await screen.findByText(/Adidas VN - CPS/));

    expect(screen.getByText("Ingest FX")).toBeTruthy();
    expect(screen.getByText("Original currency")).toBeTruthy();
    expect(screen.getByText("VND")).toBeTruthy();
    expect(screen.getByText("Rate to USD")).toBeTruthy();
    expect(screen.getByText("0.00004")).toBeTruthy();
  });

  it("given a ledger THB row > then the quick view hides Ingest FX", async () => {
    mocks.getConversion.mockResolvedValue(page([TH_ROW]));
    const user = userEvent.setup();
    render(<ConversionTable />);

    await user.click(await screen.findByText(/Shopee/));

    expect(
      await screen.findByRole("button", { name: /^close$/i }),
    ).toBeTruthy();
    expect(screen.queryByText("Ingest FX")).toBeNull();
  });

  it("given a VND pin priced by the Bank of Thailand > then the quick view shows the rate source and BOT day", async () => {
    mocks.getConversion.mockResolvedValue(page([VN_ROW_BOT]));
    const user = userEvent.setup();
    render(<ConversionTable />);

    await user.click(await screen.findByText(/Lazada VN - CPS/));

    expect(screen.getByText("Rate source")).toBeTruthy();
    expect(
      screen.getByText("Bank of Thailand · BOT day 2026-10-02"),
    ).toBeTruthy();
  });

  it("given a VND pin priced before the source was kept > then the quick view shows no rate source", async () => {
    mocks.getConversion.mockResolvedValue(page([VN_ROW]));
    const user = userEvent.setup();
    render(<ConversionTable />);

    await user.click(await screen.findByText(/Adidas VN - CPS/));

    expect(screen.getByText("Ingest FX")).toBeTruthy();
    expect(screen.queryByText("Rate source")).toBeNull();
  });
});
