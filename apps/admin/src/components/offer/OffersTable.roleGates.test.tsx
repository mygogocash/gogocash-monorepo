// @vitest-environment happy-dom
import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Offer } from "@/types/api";
import OffersTable from "./OffersTable";

const mocks = vi.hoisted(() => ({
  fetchOffersList: vi.fn(),
  permissions: {
    apiRole: "superadmin" as string | undefined,
    brandsManage: true,
  },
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
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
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
    apiRole: mocks.permissions.apiRole,
    can: (permission: string) =>
      permission === "brands:manage" && mocks.permissions.brandsManage,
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
      createElement(OffersTable, { openModal: false, setOpenModal: vi.fn() }),
    ),
  );
}

async function openRowMenu(): Promise<string[]> {
  await screen.findByText("Merchant One Thailand");
  fireEvent.click(screen.getAllByRole("button", { name: /Actions/ })[0]);
  return screen
    .getAllByRole("menuitem")
    .map((item) => item.textContent?.trim() ?? "");
}

function brandActionOptions(): string[] {
  const select = screen.getByRole("combobox", { name: "Brand actions" });
  return Array.from(select.querySelectorAll("option")).map(
    (option) => option.textContent?.trim() ?? "",
  );
}

beforeEach(() => {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    writable: true,
    value: 1280,
  });
  mocks.fetchOffersList.mockReset().mockResolvedValue({
    data: [testOffer],
    page: 1,
    limit: 10,
    total: 1,
    totalPages: 1,
  });
});

afterEach(cleanup);

// Each control mirrors its API route's role floor (#2890 role check).
describe("OffersTable role gates", () => {
  it("given a Super Admin > then Sync, Import, Edit and Delete are all offered", async () => {
    mocks.permissions = { apiRole: "superadmin", brandsManage: true };
    renderTable();

    const items = await openRowMenu();
    expect(items).toContain("Edit");
    expect(items).toContain("Delete");
    expect(brandActionOptions()).toEqual(
      expect.arrayContaining([
        "Sync brand list",
        "Import one brand from Involve",
      ]),
    );
  });

  it("given an approver > then Delete stays, the row opens as View, and Sync and Import are hidden", async () => {
    mocks.permissions = { apiRole: "approver", brandsManage: true };
    renderTable();

    const items = await openRowMenu();
    expect(items).toContain("View");
    expect(items).not.toContain("Edit");
    expect(items).toContain("Delete");
    expect(brandActionOptions()).not.toContain("Sync brand list");
    expect(brandActionOptions()).not.toContain("Import one brand from Involve");
  });

  it("given support with brands:manage > then Delete is hidden (the API needs approver)", async () => {
    mocks.permissions = { apiRole: "support", brandsManage: true };
    renderTable();

    const items = await openRowMenu();
    expect(items).not.toContain("Delete");
  });

  it("given a custom role > then Delete follows its brands:manage permission", async () => {
    mocks.permissions = { apiRole: "ops_lead", brandsManage: true };
    renderTable();
    expect(await openRowMenu()).toContain("Delete");
    cleanup();

    mocks.permissions = { apiRole: "ops_lead", brandsManage: false };
    renderTable();
    expect(await openRowMenu()).not.toContain("Delete");
  });
});
