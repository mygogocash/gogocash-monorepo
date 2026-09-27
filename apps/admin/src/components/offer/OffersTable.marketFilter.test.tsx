// @vitest-environment happy-dom
import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Offer } from "@/types/api";

/**
 * #1890 — the launch-market scope on the Brands (offers) list.
 *
 * Offers are the one list of the four with NO `market` field of their own: an
 * offer belongs to a market by the countries it sells in, and the API resolves
 * that server-side from `countries_iso` (legacy `countries` regex as a
 * fallback), keeping International/Global brands visible in every market. So
 * this table gets the filter and the URL contract but deliberately no Market
 * column — see the last test.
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

const OFFER: Offer = {
  _id: "offer-348",
  offer_id: 348,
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
  lookup_value: "merchant-one_th",
  marketplace_store_offer: false,
  merchant_id: 348,
  offer_name: "Merchant One",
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
  offer_name_display: "Merchant One Thailand",
  commission_store: 7,
  max_cap: null,
  banner_mobile: "",
  extra_store: false,
  is_global: false,
};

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

const marketSelect = () => screen.getByRole("combobox", { name: "Market" });

describe("OffersTable market filter", () => {
  beforeEach(() => {
    mocks.push.mockReset();
    mocks.replace.mockReset();
    mocks.fetchOffersList.mockReset().mockResolvedValue({
      data: [OFFER],
      page: 1,
      limit: 10,
      total: 1,
      totalPages: 1,
    });
    mocks.searchParams = new URLSearchParams();
  });

  afterEach(() => {
    cleanup();
  });

  it('given no ?market= > then "All markets" is selected and no market is sent', async () => {
    renderTable();

    await waitFor(() => expect(mocks.fetchOffersList).toHaveBeenCalled());
    expect(mocks.fetchOffersList).toHaveBeenCalledWith(
      expect.objectContaining({ market: undefined }),
    );
    expect(marketSelect()).toHaveValue("");
    expect(mocks.replace).not.toHaveBeenCalled();
  });

  it("given ?market=VN > then the select shows VN and the fetch is scoped", async () => {
    mocks.searchParams = new URLSearchParams("market=VN");
    renderTable();

    await waitFor(() => expect(mocks.fetchOffersList).toHaveBeenCalled());
    expect(mocks.fetchOffersList).toHaveBeenCalledWith(
      expect.objectContaining({ market: "VN", page: 1 }),
    );
    expect(marketSelect()).toHaveValue("VN");
  });

  it("given a market is picked > then the URL carries it", async () => {
    const user = userEvent.setup();
    renderTable();

    await waitFor(() => expect(mocks.fetchOffersList).toHaveBeenCalled());
    await user.selectOptions(marketSelect(), "PH");

    expect(mocks.replace).toHaveBeenCalledWith("/brands?market=PH", {
      scroll: false,
    });
  });

  // #2850 follow-up: bare `/brands` is the brands view, so a URL write that
  // leaves the list without its own filters keeps `view=links`.
  it("given all markets is picked back > then the param is dropped and the list stays open", async () => {
    const user = userEvent.setup();
    mocks.searchParams = new URLSearchParams("market=TH");
    renderTable();

    await waitFor(() => expect(mocks.fetchOffersList).toHaveBeenCalled());
    await user.selectOptions(marketSelect(), "");

    expect(mocks.replace).toHaveBeenCalledWith("/brands?view=links", {
      scroll: false,
    });
  });

  it("given an unparseable ?market=SEA > then it is stripped from the URL, and the list stays open", async () => {
    mocks.searchParams = new URLSearchParams("market=SEA");
    renderTable();

    await waitFor(() => {
      expect(mocks.replace).toHaveBeenCalledWith("/brands?view=links", {
        scroll: false,
      });
    });
    expect(marketSelect()).toHaveValue("");
  });

  it("given ?market=SG > then it is kept, not stripped and not folded to TH", async () => {
    mocks.searchParams = new URLSearchParams("market=SG");
    renderTable();

    await waitFor(() => expect(mocks.fetchOffersList).toHaveBeenCalled());
    expect(mocks.replace).not.toHaveBeenCalled();
  });

  // The market scope composes with the existing country browse rather than
  // replacing it: `country` is the catalogue dimension the customer app also
  // uses, `market` is the operator console scope, and the API ANDs them.
  it("keeps the country filter alongside the market filter", async () => {
    renderTable();

    await waitFor(() => expect(mocks.fetchOffersList).toHaveBeenCalled());
    expect(
      screen.getByRole("combobox", { name: "Market" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("option", { name: "All countries" }),
    ).toBeInTheDocument();
  });

  /**
   * Regression fence, not an oversight.
   *
   * An offer document has no `market` field, so `marketCellLabel(row.market)`
   * would render "—" on every row forever — a column that asserts nothing
   * while looking like data. The honest per-row market signal for an offer is
   * the countries it lists, which the "Availability / country" column already
   * shows.
   */
  it("adds no Market column — an offer carries no market of its own", async () => {
    renderTable();

    await screen.findByText("Merchant One Thailand");
    expect(
      screen.queryByRole("columnheader", { name: "Market" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("columnheader", { name: "Availability / country" }),
    ).toBeInTheDocument();
  });
});
