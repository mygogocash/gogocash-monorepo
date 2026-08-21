// @vitest-environment happy-dom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  clearError: vi.fn(),
  getCreatedConversions: vi.fn(),
}));

vi.mock("@/hooks/useApi", () => ({
  useApi: () => ({
    loading: false,
    error: null,
    getCreatedConversions: mocks.getCreatedConversions,
    clearError: mocks.clearError,
  }),
}));

import CreatedConversionTable from "./CreatedConversionTable";

function setViewport(widthPx: number) {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    writable: true,
    value: widthPx,
  });
}

beforeEach(() => {
  mocks.getCreatedConversions.mockResolvedValue({
    data: [
      {
        conversion_id: 99,
        offer_name: "Quest Shop",
        conversion_status: "approved",
        payout: "10",
        currency: "THB",
        datetime_conversion: "2026-08-01T00:00:00.000Z",
        updatedAt: "2026-08-01T00:00:00.000Z",
        aff_sub1: "member-1",
      },
    ],
    pagination: { page: 1, limit: 10, total: 1, totalPages: 1 },
  });
});

afterEach(cleanup);

describe("CreatedConversionTable list layout", () => {
  it("given a phone-width container > then each conversion is a card, not a table row", async () => {
    setViewport(800);
    render(<CreatedConversionTable />);
    expect(await screen.findByRole("article")).toBeInTheDocument();
    expect(screen.getByText(/Quest Shop/)).toBeInTheDocument();
    expect(screen.queryByRole("columnheader")).not.toBeInTheDocument();
  });

  it("given a desktop-width container > then the table is still shown", async () => {
    setViewport(1280);
    render(<CreatedConversionTable />);
    await waitFor(() => {
      expect(
        screen.getByRole("columnheader", { name: "Offer" }),
      ).toBeInTheDocument();
    });
    expect(screen.queryByRole("article")).not.toBeInTheDocument();
  });
});
