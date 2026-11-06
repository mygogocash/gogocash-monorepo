// @vitest-environment happy-dom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { OfferTermsHistoryEntry } from "@/types/api";

/*
 * #5438 slice 3, review round 3, L2 and M1: the classic program page's
 * cashback terms history card, rendered for real. A program a dry-run moved
 * to USD while its caps were typed in THB (`cap_currency: "THB"`) shows each
 * version in the currency that version carries from the server, and an
 * amount whose currency was never recorded with no code: never the program's
 * currency now, nor the caps' currency now.
 */

const mocks = vi.hoisted(() => ({
  fetcher: vi.fn(),
  getOfferTermsHistory: vi.fn(),
}));

vi.mock("@/lib/axios/client", () => ({ fetcher: mocks.fetcher }));
vi.mock("@/lib/api", () => ({
  apiClient: {
    getBrandPage: vi.fn(),
    getOfferTermsHistory: mocks.getOfferTermsHistory,
    uploadBrandMedia: vi.fn(),
    uploadOfferMedia: vi.fn(),
  },
}));
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    countrySet: "all",
    isHq: true,
    apiRole: "superadmin",
    can: () => false,
  }),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/components/common/PageBreadCrumb", () => ({
  default: () => null,
}));
vi.mock("@/components/offer/OffersManagementTabs", () => ({
  default: () => null,
}));
vi.mock("@/components/offer/FormOffer", () => ({
  default: () => <div data-testid="form-offer" />,
}));

import BrandDetailRouteClient from "./BrandDetailRouteClient";

const actor = { id: "admin-7", label: "ploy.k", role: "superadmin" };

function version(
  id: string,
  before: OfferTermsHistoryEntry["before"],
  after: OfferTermsHistoryEntry["after"],
): OfferTermsHistoryEntry {
  return {
    id,
    effective_from: "2026-11-01T03:00:00.000Z",
    actor,
    before,
    after,
  };
}

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <BrandDetailRouteClient offerId="o-moved" />
    </QueryClientProvider>,
  );
}

describe("BrandDetailRouteClient > the classic terms history card (#5438)", () => {
  afterEach(() => cleanup());

  it("L2: on a program in USD whose caps were typed in THB, a version reads in the currency it carries, and one with none prints no code", async () => {
    mocks.fetcher.mockResolvedValue({
      _id: "o-moved",
      offer_name: "Moved shop",
      source: "involve",
      disabled: false,
      currency: "USD",
      cap_currency: "THB",
      max_cap: 500,
      commission_store: 3,
    });
    mocks.getOfferTermsHistory.mockResolvedValue({
      data: [
        version(
          "v-2",
          { max_cap: 400, member_rate: 3, cap_currency: "THB" },
          { max_cap: 500, member_rate: 3, cap_currency: "THB" },
        ),
        version(
          "v-1",
          { max_cap: 300, member_rate: 3, cap_currency: null },
          { max_cap: 400, member_rate: 3, cap_currency: null },
        ),
      ],
      total: 2,
    });

    renderPage();

    expect(
      await screen.findByText("Max cap: 400.00 THB → 500.00 THB"),
    ).toBeTruthy();
    expect(screen.getByText("Max cap: 300.00 → 400.00")).toBeTruthy();
    expect(screen.queryByText(/USD/)).toBeNull();
    expect(mocks.getOfferTermsHistory).toHaveBeenCalledWith("o-moved");
  });
});
