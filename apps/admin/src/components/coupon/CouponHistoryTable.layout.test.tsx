// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  getCouponInsights: vi.fn(),
  recordCouponRedemption: vi.fn(),
}));
const permissions = vi.hoisted(() => ({ apiRole: "viewer", can: vi.fn() }));

vi.mock("@/lib/api/couponInsightsApi", () => api);
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    apiRole: permissions.apiRole,
    can: permissions.can,
    ready: true,
  }),
}));
vi.mock("@/components/form/date-picker", () => ({
  default: ({
    ariaLabel,
    id,
    label,
    value,
  }: {
    ariaLabel?: string;
    id: string;
    label?: string;
    value?: string;
  }) => (
    <label>
      {label}
      <input aria-label={ariaLabel} data-testid={id} value={value ?? ""} />
    </label>
  ),
}));

import CouponHistoryTable from "./CouponHistoryTable";

const response = {
  coupon: {
    code: "SAVE10",
    discount: 10,
    id: "507f1f77bcf86cd799439011",
    name: "Save ten",
    offerName: "Example Shop",
  },
  metrics: {
    codeCopies: 4,
    copyRate: 40,
    detailViews: 10,
    usageAmount: 3,
    usageUnit: "redemptions" as const,
  },
  redemptions: {
    data: [
      {
        id: "activity-1",
        referenceId: "merchant-order-42",
        status: "redeemed" as const,
        usedAt: "2026-07-15T08:30:00.000Z",
      },
    ],
    limit: 25,
    page: 1,
    total: 1,
    totalPages: 1,
  },
};

function renderTable() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <CouponHistoryTable couponId={response.coupon.id} />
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
  process.env.NEXT_PUBLIC_API_URL = "https://api.example.com";
  api.getCouponInsights.mockResolvedValue(response);
  permissions.can.mockReturnValue(true);
});

afterEach(() => {
  setViewport(1280);
  cleanup();
});

describe("CouponHistoryTable list layout", () => {
  it("given a phone-width container > then each redemption is a card, not a table row", async () => {
    setViewport(800);
    renderTable();
    expect(await screen.findByRole("article")).toBeInTheDocument();
    expect(screen.getByText("merchant-order-42")).toBeInTheDocument();
    expect(screen.queryByRole("columnheader")).not.toBeInTheDocument();
  });

  it("given a desktop-width container > then the table is still shown", async () => {
    setViewport(1280);
    renderTable();
    await waitFor(() => {
      expect(
        screen.getByRole("columnheader", { name: "Reference" }),
      ).toBeInTheDocument();
    });
    expect(screen.queryByRole("article")).not.toBeInTheDocument();
  });
});
