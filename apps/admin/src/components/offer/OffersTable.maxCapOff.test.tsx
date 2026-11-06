// @vitest-environment happy-dom
import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Offer } from "@/types/api";

/**
 * #2849: the Brands list's Max cap cell says Off for an Off cap (0, below 0,
 * none or unreadable). Any other cap prints cut to 2 decimals in the currency
 * the cap is checked in: THB for a THB shop, USD for any other. The harness is
 * the status filter test's: same component, same mocks.
 */

const mocks = vi.hoisted(() => ({
  fetchOffersList: vi.fn(),
  push: vi.fn(),
  replace: vi.fn(),
  searchParams: new URLSearchParams(),
}));

vi.mock("@/lib/query/offersQueries", () => ({
  fetchOffersList: mocks.fetchOffersList,
  offersListQueryKey: (query: unknown) => ["offers", "list", query],
}));

vi.mock("@/lib/api", () => ({
  apiClient: { deleteOffer: vi.fn(), updateListOffer: vi.fn() },
}));

vi.mock("@/lib/appLinks", () => ({
  appLinks: { offer: (id: string) => `https://app.example/open/offer/${id}` },
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mocks.push, replace: mocks.replace }),
  useSearchParams: () => mocks.searchParams,
}));

vi.mock("react-hot-toast", () => ({
  default: { error: vi.fn(), success: vi.fn() },
}));

vi.mock("@/components/common/RemoteOrBlobImage", () => ({
  RemoteOrBlobImage: () => null,
}));

vi.mock("@/components/common/ConfirmDialog", () => ({ default: () => null }));

vi.mock("./FormOffer", () => ({ default: () => null }));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    can: () => true,
    countrySet: "all",
    canMutateGlobal: true,
    isHq: true,
  }),
}));

import OffersTable from "./OffersTable";

function brand(id: number, name: string, overrides: Partial<Offer>): Offer {
  return {
    _id: `offer-${id}`,
    offer_id: id,
    __v: 0,
    categories: "Shopping",
    commission_tracking: "",
    commissions: [],
    countries: "Thailand",
    currency: "THB",
    datetime_created: new Date("2026-01-01T00:00:00.000Z"),
    datetime_updated: new Date("2026-01-01T00:00:00.000Z"),
    description: "",
    directory_page: "",
    is_require_approval: 0,
    logo: "",
    lookup_value: `brand-${id}_th`,
    marketplace_store_offer: false,
    merchant_id: id,
    offer_name: name,
    payment_terms: 30,
    preview_url: "",
    special_commissions: [],
    tracking_link: "https://merchant.example/track",
    tracking_type: "",
    validation_terms: 30,
    logo_desktop: "",
    logo_mobile: "",
    banner: "",
    logo_circle: "",
    disabled: false,
    offer_name_display: name,
    commission_store: 7,
    max_cap: null,
    banner_mobile: "",
    extra_store: false,
    is_global: false,
    ...overrides,
  };
}

const ROWS = [
  brand(1, "Zero Cap Brand", { max_cap: 0, currency: "THB" }),
  brand(2, "Sgd Cap Brand", { max_cap: 7.5, currency: "SGD" }),
  brand(3, "No Cap Brand", { max_cap: null, currency: "THB" }),
  // #5438: a dry-run moved it to VND; its caps were typed in THB.
  brand(4, "Moved Cap Brand", {
    max_cap: 500,
    currency: "VND",
    cap_currency: "THB",
  }),
];

function renderTable() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(OffersTable, { openModal: false, setOpenModal: vi.fn() }),
    ),
  );
}

/** The Max cap cell's value line, the one above its currency code. */
function maxCapValue(name: string): string | null | undefined {
  const row = screen.getByText(name).closest("tr") as HTMLElement;
  return within(row).getAllByRole("cell")[4].firstElementChild?.textContent;
}

describe("OffersTable Max cap cell (#2849)", () => {
  beforeEach(() => {
    mocks.push.mockReset();
    mocks.replace.mockReset();
    mocks.fetchOffersList.mockReset().mockResolvedValue({
      data: ROWS,
      page: 1,
      limit: 10,
      total: ROWS.length,
      totalPages: 1,
    });
    mocks.searchParams = new URLSearchParams();
  });

  afterEach(() => {
    cleanup();
  });

  it("given a cap of 0 > then the cell says Off, not 0", async () => {
    renderTable();

    await waitFor(() => expect(mocks.fetchOffersList).toHaveBeenCalled());
    await screen.findByText("Zero Cap Brand");
    expect(maxCapValue("Zero Cap Brand")).toBe("Off");
  });

  it("given a cap of 7.5 on an SGD shop > then the cell says 7.50 USD, the currency the cap is checked in", async () => {
    renderTable();

    await screen.findByText("Sgd Cap Brand");
    expect(maxCapValue("Sgd Cap Brand")).toBe("7.50 USD");
  });

  it("given no cap > then the cell says Off, not a dash", async () => {
    renderTable();

    await screen.findByText("No Cap Brand");
    expect(maxCapValue("No Cap Brand")).toBe("Off");
  });

  it("given a program whose caps were typed in THB while it is now in VND > then the cell reads its cap in THB, the currency it was typed in (#5438 slice 3, review round 3, L3)", async () => {
    renderTable();

    await screen.findByText("Moved Cap Brand");
    expect(maxCapValue("Moved Cap Brand")).toBe("500.00 THB");
  });
});
