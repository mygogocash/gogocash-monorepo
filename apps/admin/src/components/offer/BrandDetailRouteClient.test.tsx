// @vitest-environment happy-dom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { offerTermsHistoryQueryKey } from "@/lib/offerTermsHistory";

const mocks = vi.hoisted(() => ({
  fetcher: vi.fn(),
  push: vi.fn(),
  granted: [] as string[],
}));

vi.mock("@/lib/axios/client", () => ({ fetcher: mocks.fetcher }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mocks.push }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    countrySet: "all",
    isHq: true,
    apiRole: "support",
    can: (permission: string) => mocks.granted.includes(permission),
  }),
}));
vi.mock("@/components/common/PageBreadCrumb", () => ({
  default: () => null,
}));
vi.mock("@/components/offer/OffersManagementTabs", () => ({
  default: () => null,
}));
vi.mock("@/components/offer/FormOffer", () => ({
  default: ({
    openModal,
    fetchOffers,
    canEdit,
    canEditUpsize,
  }: {
    openModal: { merchant_domains?: string[] };
    fetchOffers: () => void;
    canEdit?: boolean;
    canEditUpsize?: boolean;
  }) => (
    <div>
      <div data-testid="edit-rights">
        {`offer:${String(canEdit)} upsize:${String(canEditUpsize)}`}
      </div>
      <div data-testid="saved-merchant-domains">
        {(openModal.merchant_domains ?? []).join(",")}
      </div>
      <button type="button" onClick={() => fetchOffers()}>
        Save from the form
      </button>
    </div>
  ),
}));
vi.mock("@/components/offer/OfferTermsHistoryCard", () => ({
  default: () => null,
}));

import BrandDetailRouteClient from "./BrandDetailRouteClient";

describe("BrandDetailRouteClient admin detail contract", () => {
  // Admin vitest does not register RTL's cleanup, so a page from one test would
  // still be mounted for the next and answer its button press.
  afterEach(() => {
    cleanup();
    mocks.granted = [];
  });

  it.each([
    [["brands:manage"], "offer:false upsize:true"],
    [[], "offer:false upsize:false"],
  ])(
    "given an Editor holding %j > then the brand stays Super Admin only and the upsize follows brand manage (#6498)",
    async (granted, rights) => {
      mocks.granted = granted;
      mocks.fetcher.mockResolvedValue({
        _id: "68bf99fed9667685c1637607",
        offer_name: "Shopee",
        disabled: false,
        merchant_domains: [],
      });
      render(
        <QueryClientProvider
          client={
            new QueryClient({ defaultOptions: { queries: { retry: false } } })
          }
        >
          <BrandDetailRouteClient offerId="68bf99fed9667685c1637607" />
        </QueryClientProvider>,
      );
      expect((await screen.findByTestId("edit-rights")).textContent).toBe(
        rights,
      );
    },
  );

  it("reads the authenticated full offer so a save cannot erase an unseen merchant allowlist", async () => {
    mocks.fetcher.mockResolvedValue({
      _id: "68bf99fed9667685c1637607",
      offer_name: "Shopee",
      disabled: false,
      merchant_domains: ["shopee.co.th", "seller.shopee.co.th"],
    });
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    render(
      <QueryClientProvider client={queryClient}>
        <BrandDetailRouteClient offerId="68bf99fed9667685c1637607" />
      </QueryClientProvider>,
    );

    await waitFor(() =>
      expect(mocks.fetcher).toHaveBeenCalledWith(
        "/offer/admin/68bf99fed9667685c1637607",
      ),
    );
    expect(
      await screen.findByTestId("saved-merchant-domains"),
    ).toHaveTextContent("shopee.co.th,seller.shopee.co.th");
  });

  it("given the form saves > then the cashback terms history is read again (#3106)", async () => {
    const offerId = "68bf99fed9667685c1637607";
    mocks.fetcher.mockResolvedValue({
      _id: offerId,
      offer_name: "Shopee",
      disabled: false,
      merchant_domains: [],
      max_cap: 10,
      commission_store: 7,
    });
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const historyKey = offerTermsHistoryQueryKey(offerId, 10, 7);
    queryClient.setQueryData(historyKey, { data: [], total: 0 });

    render(
      <QueryClientProvider client={queryClient}>
        <BrandDetailRouteClient offerId={offerId} />
      </QueryClientProvider>,
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Save from the form" }),
    );

    await waitFor(() =>
      expect(queryClient.getQueryState(historyKey)?.isInvalidated).toBe(true),
    );
  });
});
