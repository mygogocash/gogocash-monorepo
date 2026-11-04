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
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ADMIN_DESKTOP_NAV_MIN_PX } from "@/context/SidebarContext";
import type { Offer } from "@/types/api";
import OffersTable from "./OffersTable";

const mocks = vi.hoisted(() => ({
  confirmDialog: vi.fn(() => null),
  deleteOffer: vi.fn(),
  fetchOffersList: vi.fn(),
  push: vi.fn(),
  updateListOffer: vi.fn(),
  permissions: {
    apiRole: "superadmin" as string | undefined,
    brandsManage: true,
  },
  formProps: [] as Array<Record<string, unknown>>,
}));

vi.mock("@/lib/query/offersQueries", () => ({
  fetchOffersList: mocks.fetchOffersList,
  offersListQueryKey: (query: unknown) => ["offers", "list", query],
}));

vi.mock("@/lib/api", () => ({
  apiClient: {
    deleteOffer: mocks.deleteOffer,
    updateListOffer: mocks.updateListOffer,
  },
}));

vi.mock("@/lib/appLinks", () => ({
  appLinks: {
    offer: (id: string) => `https://app.example/open/offer/${id}`,
  },
}));

vi.mock("next/navigation", () => ({
  // `replace` + `useSearchParams` are required since #1890 put the market
  // scope in the URL; unrelated to row actions, but the component reads them
  // on every render.
  useRouter: () => ({ push: mocks.push, replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock("react-hot-toast", () => ({
  default: { error: vi.fn(), success: vi.fn() },
}));

vi.mock("@/components/common/RemoteOrBlobImage", () => ({
  RemoteOrBlobImage: () => null,
}));

vi.mock("@/components/common/ConfirmDialog", () => ({
  default: mocks.confirmDialog,
}));

vi.mock("./FormOffer", () => ({
  default: (props: Record<string, unknown>) => {
    mocks.formProps.push(props);
    return null;
  },
}));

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

vi.mock("./ImportInvolveBrandDialog", () => ({
  default: () => null,
}));

const testOffer: Offer = {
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

function renderTable(openModal: false | Offer = false) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(OffersTable, { openModal, setOpenModal: vi.fn() }),
    ),
  );
}

async function openActions(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole("button", { name: /^Actions$/ }));
  return screen.getByRole("menu");
}

function menuLabels(menu: HTMLElement) {
  return within(menu)
    .getAllByRole("menuitem")
    .map((item) => item.textContent?.trim());
}

function brandActionLabels() {
  return within(screen.getByRole("combobox", { name: "Brand actions" }))
    .queryAllByRole("option")
    .map((option) => option.textContent?.trim());
}

const VIEWPORT_WIDTHS = [800, 1280] as const;

function setViewport(widthPx: number) {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    writable: true,
    value: widthPx,
  });
}

// Below the overlay-nav cutoff each brand is a card with its own row menu, so
// the menu tests run at a phone width (cards) and at a desktop width (table).
async function renderAtViewport(widthPx: number) {
  setViewport(widthPx);
  renderTable();
  if (widthPx < ADMIN_DESKTOP_NAV_MIN_PX) {
    await screen.findByRole("article");
  } else {
    await screen.findByRole("columnheader", { name: "Offer" });
  }
}

// #2890: the row menu, the brand actions and the inline editor follow the API
// floor of each control, so an admin never sees a button the API would refuse.
describe("OffersTable role gates (#2890)", () => {
  beforeEach(() => {
    cleanup();
    mocks.fetchOffersList.mockReset().mockResolvedValue({
      data: [testOffer],
      page: 1,
      limit: 10,
      total: 1,
      totalPages: 1,
    });
    mocks.formProps.length = 0;
    mocks.permissions.apiRole = "superadmin";
    mocks.permissions.brandsManage = true;
  });

  afterEach(() => {
    cleanup();
    setViewport(ADMIN_DESKTOP_NAV_MIN_PX);
  });

  it.each(VIEWPORT_WIDTHS)(
    "given a superadmin at %dpx > then the row menu has Edit and Delete, and the brand actions offer Sync and Import",
    async (widthPx) => {
      const user = userEvent.setup();
      await renderAtViewport(widthPx);

      const actions = brandActionLabels();
      expect(actions).toContain("Sync brand list");
      expect(actions).toContain("Import one brand from Involve");

      const labels = menuLabels(await openActions(user));
      expect(labels).toContain("Edit");
      expect(labels).toContain("Delete");
    },
  );

  it.each(VIEWPORT_WIDTHS)(
    "given an approver at %dpx > then the row menu offers View instead of Edit and keeps Delete, and the brand actions drop Sync and Import",
    async (widthPx) => {
      mocks.permissions.apiRole = "approver";
      const user = userEvent.setup();
      await renderAtViewport(widthPx);

      const actions = brandActionLabels();
      expect(actions).not.toContain("Sync brand list");
      expect(actions).not.toContain("Import one brand from Involve");

      const labels = menuLabels(await openActions(user));
      expect(labels).toContain("View");
      expect(labels).not.toContain("Edit");
      expect(labels).toContain("Delete");
    },
  );

  it.each(VIEWPORT_WIDTHS)(
    "given support with brands:manage at %dpx > then the row menu offers View, and neither Edit nor Delete",
    async (widthPx) => {
      mocks.permissions.apiRole = "support";
      const user = userEvent.setup();
      await renderAtViewport(widthPx);

      const labels = menuLabels(await openActions(user));
      expect(labels).toContain("View");
      expect(labels).not.toContain("Edit");
      expect(labels).not.toContain("Delete");
    },
  );

  it("given a custom role > then Delete follows brands:manage", async () => {
    mocks.permissions.apiRole = "ops_lead";
    mocks.permissions.brandsManage = true;
    const user = userEvent.setup();
    renderTable();
    expect(menuLabels(await openActions(user))).toContain("Delete");
    cleanup();

    mocks.permissions.brandsManage = false;
    renderTable();
    expect(menuLabels(await openActions(user))).not.toContain("Delete");
  });

  it.each([
    ["superadmin", true],
    ["approver", false],
  ] as Array<[string, boolean]>)(
    "given %s > then the inline editor can edit: %s",
    async (apiRole, expected) => {
      mocks.permissions.apiRole = apiRole;
      renderTable(testOffer);

      await waitFor(() =>
        expect(mocks.formProps.at(-1)?.canEdit).toBe(expected),
      );
    },
  );
});
