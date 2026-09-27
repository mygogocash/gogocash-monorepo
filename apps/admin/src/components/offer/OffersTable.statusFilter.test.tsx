// @vitest-environment happy-dom
import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Offer } from "@/types/api";

/**
 * #2263 — the curation-status scope on the Brands (offers) list.
 *
 * Same URL contract as the market filter (#1890), for a different reason: the
 * offers ops-alert email names the brands awaiting review and its "Review now"
 * button needs a URL that already shows only those. The harness below is the
 * market filter test's, deliberately — same component, same mocks.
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

const statusSelect = () =>
  screen.getByRole("combobox", { name: "Review status" });

describe("OffersTable status filter", () => {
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

  it('given no ?status= > then "All review statuses" is selected and no status is sent', async () => {
    renderTable();

    await waitFor(() => expect(mocks.fetchOffersList).toHaveBeenCalled());
    expect(mocks.fetchOffersList).toHaveBeenCalledWith(
      expect.objectContaining({ status: undefined }),
    );
    expect(statusSelect()).toHaveValue("");
    expect(mocks.replace).not.toHaveBeenCalled();
  });

  it("given ?status=pending_review > then the fetch is scoped to offers awaiting review", async () => {
    mocks.searchParams = new URLSearchParams("status=pending_review");
    renderTable();

    await waitFor(() => expect(mocks.fetchOffersList).toHaveBeenCalled());
    expect(mocks.fetchOffersList).toHaveBeenCalledWith(
      expect.objectContaining({ status: "pending_review", page: 1 }),
    );
    expect(statusSelect()).toHaveValue("pending_review");
  });

  it("given a status is picked > then the URL carries it, so the view is shareable", async () => {
    const user = userEvent.setup();
    renderTable();

    await waitFor(() => expect(mocks.fetchOffersList).toHaveBeenCalled());
    await user.selectOptions(statusSelect(), "pending_review");

    expect(mocks.replace).toHaveBeenCalledWith(
      "/brands?status=pending_review",
      { scroll: false },
    );
  });

  // #2850 follow-up: the list was opened by its status filter alone (the
  // alert's `?status=pending_review`). Without `view=links`, bare `/brands`
  // is the brands view, so clearing the filter bounced the admin out of the
  // list and closed the inline editor.
  it("given all-statuses is picked back > then the param is dropped, not blanked, and the list stays open", async () => {
    const user = userEvent.setup();
    mocks.searchParams = new URLSearchParams("status=approved");
    renderTable();

    await waitFor(() => expect(mocks.fetchOffersList).toHaveBeenCalled());
    await user.selectOptions(statusSelect(), "");

    expect(mocks.replace).toHaveBeenCalledWith("/brands?view=links", {
      scroll: false,
    });
  });

  it("given the list was opened with ?view=links > then clearing the status keeps it as is", async () => {
    const user = userEvent.setup();
    mocks.searchParams = new URLSearchParams("view=links&status=approved");
    renderTable();

    await waitFor(() => expect(mocks.fetchOffersList).toHaveBeenCalled());
    await user.selectOptions(statusSelect(), "");

    expect(mocks.replace).toHaveBeenCalledWith("/brands?view=links", {
      scroll: false,
    });
  });

  it("given an unknown ?status=pending > then it is stripped from the URL, and the list stays open", async () => {
    mocks.searchParams = new URLSearchParams("status=pending");
    renderTable();

    await waitFor(() => {
      expect(mocks.replace).toHaveBeenCalledWith("/brands?view=links", {
        scroll: false,
      });
    });
    expect(statusSelect()).toHaveValue("");
  });

  // The two scopes are independent request params the API ANDs, so neither
  // select may clobber the other's token on the way into the URL.
  it("composes with the market filter in both directions", async () => {
    const user = userEvent.setup();
    mocks.searchParams = new URLSearchParams("market=TH");
    renderTable();

    await waitFor(() => expect(mocks.fetchOffersList).toHaveBeenCalled());
    await user.selectOptions(statusSelect(), "pending_review");

    expect(mocks.replace).toHaveBeenCalledWith(
      "/brands?market=TH&status=pending_review",
      { scroll: false },
    );

    cleanup();
    mocks.replace.mockReset();
    mocks.searchParams = new URLSearchParams("status=pending_review");
    renderTable();

    await waitFor(() => expect(mocks.fetchOffersList).toHaveBeenCalled());
    await user.selectOptions(
      screen.getByRole("combobox", { name: "Market" }),
      "PH",
    );

    expect(mocks.replace).toHaveBeenCalledWith(
      "/brands?status=pending_review&market=PH",
      { scroll: false },
    );
  });

  it("sends both scopes to the API when the URL carries both", async () => {
    mocks.searchParams = new URLSearchParams("market=VN&status=approved");
    renderTable();

    await waitFor(() => expect(mocks.fetchOffersList).toHaveBeenCalled());
    expect(mocks.fetchOffersList).toHaveBeenCalledWith(
      expect.objectContaining({ market: "VN", status: "approved" }),
    );
  });
});
