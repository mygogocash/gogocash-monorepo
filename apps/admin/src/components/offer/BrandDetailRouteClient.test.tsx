// @vitest-environment happy-dom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  fetcher: vi.fn(),
  push: vi.fn(),
  apiRole: undefined as string | undefined,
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
    can: () => false,
    apiRole: mocks.apiRole,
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
    canEdit,
  }: {
    openModal: { merchant_domains?: string[] };
    canEdit?: boolean;
  }) => (
    <div data-testid="saved-merchant-domains" data-can-edit={String(canEdit)}>
      {(openModal.merchant_domains ?? []).join(",")}
    </div>
  ),
}));

import BrandDetailRouteClient from "./BrandDetailRouteClient";

describe("BrandDetailRouteClient admin detail contract", () => {
  afterEach(() => {
    cleanup();
    mocks.apiRole = undefined;
  });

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

  it.each([
    ["superadmin", "true"],
    ["super_admin", "true"],
    ["approver", "false"],
    ["support", "false"],
    [undefined, "false"],
  ])(
    "given API role %s > then the brand form gets canEdit=%s (update-offer is superadmin only)",
    async (apiRole, expected) => {
      mocks.apiRole = apiRole;
      mocks.fetcher.mockResolvedValue({
        _id: "68bf99fed9667685c1637607",
        offer_name: "Shopee",
        disabled: false,
        merchant_domains: [],
      });
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });

      render(
        <QueryClientProvider client={queryClient}>
          <BrandDetailRouteClient offerId="68bf99fed9667685c1637607" />
        </QueryClientProvider>,
      );

      expect(
        await screen.findByTestId("saved-merchant-domains"),
      ).toHaveAttribute("data-can-edit", expected);
    },
  );
});
