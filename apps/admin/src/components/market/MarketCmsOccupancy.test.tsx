// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fetcher = vi.fn();
const fetchAdminAppOpenPopups = vi.fn();
const getTopBrands = vi.fn();
const getLandingRails = vi.fn();
const getMarketAvailability = vi.fn();

vi.mock("@/lib/axios/client", () => ({
  fetcher: (...args: unknown[]) => fetcher(...args),
}));
vi.mock("@/lib/appOpenPopupApi", () => ({
  fetchAdminAppOpenPopups: (...args: unknown[]) =>
    fetchAdminAppOpenPopups(...args),
}));
vi.mock("@/lib/api", () => ({
  default: {
    getTopBrands: (...args: unknown[]) => getTopBrands(...args),
    getLandingRails: (...args: unknown[]) => getLandingRails(...args),
    getMarketAvailability: (...args: unknown[]) =>
      getMarketAvailability(...args),
  },
}));

import MarketCmsOccupancy from "./MarketCmsOccupancy";

function renderOccupancy() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MarketCmsOccupancy market="VN" />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  fetcher.mockReset().mockResolvedValue({});
  fetchAdminAppOpenPopups.mockReset().mockResolvedValue([]);
  getTopBrands.mockReset().mockResolvedValue({
    brandsDesktop: [],
    brandsMobile: [],
  });
  getLandingRails.mockReset().mockResolvedValue({ rails: [] });
  getMarketAvailability.mockReset().mockResolvedValue({
    availability: {},
    recorded: [],
    readiness: [{ market: "VN", feeRule: "missing", legalVariants: 0 }],
  });
});

afterEach(() => cleanup());

describe("MarketCmsOccupancy", () => {
  it("deep-links banner and popup editors with the market query", async () => {
    renderOccupancy();

    const banners = await screen.findByRole("link", { name: "Home banners" });
    expect(banners).toHaveAttribute("href", "/banner?market=VN");
    expect(
      screen.getByRole("link", { name: "App-open popups" }),
    ).toHaveAttribute("href", "/banner/modal-popups?market=VN");
    expect(
      screen.getByRole("link", { name: "All Brands carousel" }),
    ).toHaveAttribute(
      "href",
      "/banner/all-brand-page?target=all-brands&market=VN",
    );

    await waitFor(() => {
      expect(fetchAdminAppOpenPopups).toHaveBeenCalledWith("VN");
      expect(getTopBrands).toHaveBeenCalledWith("VN");
      expect(getLandingRails).toHaveBeenCalledWith("VN");
    });
    expect(screen.getByText("Launch readiness")).toBeTruthy();
    expect(
      screen.getAllByText(/0 of 5 slots with artwork/).length,
    ).toBeGreaterThan(0);
    expect(
      screen.getAllByText(/does not inherit Thailand/).length,
    ).toBeGreaterThan(0);
  });
});
