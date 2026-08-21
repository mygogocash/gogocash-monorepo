// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  delete: vi.fn(),
  get: vi.fn(),
}));
const permissions = vi.hoisted(() => ({
  apiRole: "viewer",
  can: vi.fn(),
}));

vi.mock("@/lib/axios/client", () => ({ default: api }));
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    apiRole: permissions.apiRole,
    can: permissions.can,
    ready: true,
  }),
}));
vi.mock("./FormCoupon", () => ({ default: () => null }));
vi.mock("./CouponBrandCell", () => ({
  CouponBrandCell: () => <span>Example Shop</span>,
}));

import CouponTable from "./CouponTable";
import type { CouponData, ResponseCoupon } from "@/types/coupon";

const coupon: CouponData = {
  __v: 0,
  _id: "507f1f77bcf86cd799439011",
  code: "SAVE10",
  createdAt: new Date("2026-07-01T00:00:00.000Z"),
  description: "Ten percent off",
  disabled: false,
  discount: 10,
  discount_type: "percent",
  eligibility: "all_users",
  end_date: "2026-08-31",
  link: "https://example.com/save",
  max_cap: "100",
  min_spend: "500",
  name: "Save ten",
  offer_id: {
    _id: "507f1f77bcf86cd799439012",
    offer_name: "Example Shop",
  },
  quantity: 100,
  quantity_used: 3,
  start_date: "2026-07-01",
  updatedAt: new Date("2026-07-01T00:00:00.000Z"),
};

function couponResponse(data: CouponData[]): ResponseCoupon {
  return {
    data,
    limit: "10",
    page: "1",
    total: data.length,
    totalPages: 1,
  };
}

function renderTable() {
  const queryClient = new QueryClient({
    defaultOptions: {
      mutations: { retry: false },
      queries: { retry: false },
    },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <CouponTable />
    </QueryClientProvider>,
  );
}

function setViewport(widthPx: number) {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    writable: true,
    value: widthPx,
  });
}

beforeEach(() => {
  api.get.mockReset().mockResolvedValue({ data: couponResponse([coupon]) });
  permissions.can.mockReset().mockReturnValue(true);
});

afterEach(cleanup);

describe("CouponTable list layout", () => {
  it("given a phone-width container > then each coupon is a card, not a table row", async () => {
    setViewport(800);
    renderTable();
    expect(await screen.findByRole("article")).toBeInTheDocument();
    expect(screen.getByText("Save ten")).toBeInTheDocument();
    expect(screen.queryByRole("columnheader")).not.toBeInTheDocument();
  });

  it("given a desktop-width container > then the table is still shown", async () => {
    setViewport(1280);
    renderTable();
    await waitFor(() => {
      expect(
        screen.getByRole("columnheader", { name: "Coupon" }),
      ).toBeInTheDocument();
    });
    expect(screen.queryByRole("article")).not.toBeInTheDocument();
  });
});
