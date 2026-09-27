// @vitest-environment happy-dom
import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Offer } from "@/types/api";
import OffersTable from "./OffersTable";

const mocks = vi.hoisted(() => ({
  fetchOffersList: vi.fn(),
  push: vi.fn(),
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
  useRouter: () => ({ push: mocks.push, replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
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
    countrySet: "all" as const,
    canMutateGlobal: true,
    isHq: true,
  }),
}));

const testOffer = {
  _id: "offer-348",
  offer_id: 348,
  offer_name: "Merchant One",
  offer_name_display: "Merchant One Thailand",
  categories: "Shopping",
  countries: "Thailand",
  commission_store: 7,
  disabled: false,
  mintability: { mintable: true },
} as unknown as Offer;

function renderTable() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(OffersTable, {
        openModal: false,
        setOpenModal: vi.fn(),
      }),
    ),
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
  mocks.fetchOffersList.mockReset().mockResolvedValue({
    data: [testOffer],
    page: 1,
    limit: 10,
    total: 1,
    totalPages: 1,
  });
});

afterEach(cleanup);

describe("OffersTable list layout", () => {
  it("given a phone-width container > then each brand is a card, not a table row", async () => {
    setViewport(800);
    renderTable();
    expect(await screen.findByRole("article")).toBeInTheDocument();
    expect(screen.getByText("Merchant One Thailand")).toBeInTheDocument();
    expect(screen.queryByRole("columnheader")).not.toBeInTheDocument();
  });

  it("given a desktop-width container > then the table is still shown", async () => {
    setViewport(1280);
    renderTable();
    await waitFor(() => {
      expect(
        screen.getByRole("columnheader", { name: "Offer" }),
      ).toBeInTheDocument();
    });
    expect(screen.queryByRole("article")).not.toBeInTheDocument();
  });
});

describe("OffersTable > Max Cap column (#2837)", () => {
  const rowWith = (fields: Partial<Offer>) =>
    mocks.fetchOffersList.mockResolvedValue({
      data: [{ ...testOffer, ...fields }],
      page: 1,
      limit: 10,
      total: 1,
      totalPages: 1,
    });

  it("given a shop at Max cap 0 > then the column reads None, the same as its edit card", async () => {
    setViewport(1280);
    rowWith({ max_cap: 0, currency: "THB" } as Partial<Offer>);
    renderTable();

    expect(await screen.findByText("None")).toBeInTheDocument();
    expect(screen.queryByText("0")).toBeNull();
  });

  it("given a cap on a shop paying in SGD > then it shows the amount in USD, the money the cap is applied in", async () => {
    setViewport(1280);
    rowWith({ max_cap: 5, currency: "SGD" } as Partial<Offer>);
    renderTable();

    expect(await screen.findByText("5")).toBeInTheDocument();
    expect(screen.getByText("USD")).toBeInTheDocument();
    expect(screen.queryByText("SGD")).toBeNull();
  });
});
