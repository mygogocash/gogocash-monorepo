// @vitest-environment happy-dom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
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

const ROW = {
  conversion_id: 670041412,
  offer_id: 42,
  aff_sub1: "u_1",
  datetime_conversion: new Date("2026-08-01T00:00:00.000Z"),
  conversion_status: "pending",
  currency: "THB",
  sale_amount: "1200",
  payout: "24",
  offer_name: "Shopee",
  createdAt: new Date("2026-08-01T00:00:00.000Z"),
  updatedAt: new Date("2026-08-01T00:00:00.000Z"),
  market: "PH",
};

function setViewport(widthPx: number) {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    writable: true,
    value: widthPx,
  });
}

beforeEach(() => {
  mocks.searchParams = new URLSearchParams();
  mocks.getConversion.mockResolvedValue({
    data: [ROW],
    pagination: { page: 1, limit: 10, total: 1, totalPages: 1 },
  });
});

afterEach(cleanup);

describe("ConversionTable list layout", () => {
  it("given a phone-width container > then each conversion is a card, not a table row", async () => {
    setViewport(800);
    render(<ConversionTable />);
    expect(await screen.findByRole("article")).toBeInTheDocument();
    expect(screen.getByText(/Shopee/)).toBeInTheDocument();
    expect(screen.queryByRole("columnheader")).not.toBeInTheDocument();
  });

  it("given a desktop-width container > then the table is still shown", async () => {
    setViewport(1280);
    render(<ConversionTable />);
    await waitFor(() => {
      expect(
        screen.getByRole("columnheader", { name: "ShopName" }),
      ).toBeInTheDocument();
    });
    expect(screen.queryByRole("article")).not.toBeInTheDocument();
  });

  it("given the row Actions menu > then Delete is not offered", async () => {
    setViewport(1280);
    render(<ConversionTable />);
    await userEvent.click(
      await screen.findByRole("button", { name: /actions/i }),
    );
    expect(screen.getByRole("menuitem", { name: "View" })).toBeInTheDocument();
    expect(
      screen.queryByRole("menuitem", { name: "Delete" }),
    ).not.toBeInTheDocument();
  });
});
