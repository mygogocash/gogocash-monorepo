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

import type { ShopLink } from "@/types/shopLinks";

const mocks = vi.hoisted(() => ({
  getShopLinks: vi.fn(),
  getShopLinkProgrammes: vi.fn(),
  createShopLink: vi.fn(),
  updateShopLink: vi.fn(),
  previewXtraImport: vi.fn(),
  applyXtraImport: vi.fn(),
  replace: vi.fn(),
  searchParams: new URLSearchParams(),
  apiRole: "superadmin" as string | undefined,
  countrySet: "all" as "all" | string[],
}));

vi.mock("@/lib/api", () => ({
  apiClient: {
    getShopLinks: mocks.getShopLinks,
    getShopLinkProgrammes: mocks.getShopLinkProgrammes,
    createShopLink: mocks.createShopLink,
    updateShopLink: mocks.updateShopLink,
    previewXtraImport: mocks.previewXtraImport,
    applyXtraImport: mocks.applyXtraImport,
  },
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: mocks.replace }),
  useSearchParams: () => mocks.searchParams,
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    apiRole: mocks.apiRole,
    countrySet: mocks.countrySet,
  }),
}));

import ShopLinksPage from "./ShopLinksPage";

const SHOP: ShopLink = {
  id: "s1",
  shop_name: "Xiaomi Thailand",
  marketplace: "shopee",
  country: "TH",
  shop_url: "https://shopee.co.th/xiaomi.thailand",
  cashback_rate: 2.5,
  logo_url: null,
  programme: {
    offer_id: "o-cps",
    name: "Shopee TH - CPS",
    partner: "Involve Asia",
  },
  source: "admin",
  xtra_valid_from: null,
  xtra_valid_until: "2026-10-31T00:00:00.000Z",
  enabled: false,
  created_at: null,
  updated_at: null,
};

function listOf(rows: ShopLink[], on = 0) {
  return {
    data: rows,
    total: rows.length,
    on,
    page: 1,
    limit: 20,
    totalPages: 1,
  };
}

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    createElement(
      QueryClientProvider,
      { client },
      createElement(ShopLinksPage),
    ),
  );
}

describe("ShopLinksPage (#2835)", () => {
  beforeEach(() => {
    mocks.getShopLinks.mockReset().mockResolvedValue(listOf([SHOP], 0));
    mocks.getShopLinkProgrammes.mockReset().mockResolvedValue({
      data: [
        {
          offer_id: "o-cps",
          name: "Shopee TH - CPS",
          partner: "Involve Asia",
          state: "live",
        },
      ],
    });
    mocks.createShopLink.mockReset();
    mocks.updateShopLink.mockReset();
    mocks.replace.mockReset();
    mocks.searchParams = new URLSearchParams();
    mocks.apiRole = "superadmin";
    mocks.countrySet = "all";
  });

  afterEach(() => cleanup());

  it("lists shops with brand, programme, rate, Xtra end and switch, and the summary line", async () => {
    renderPage();

    const row = (
      await screen.findByText("Xiaomi Thailand", {
        selector: "[data-shop-name]",
      })
    ).closest("tr")!;
    const cells = within(row);
    expect(cells.getByText("Shopee TH")).toBeInTheDocument();
    expect(cells.getByText("Shopee TH - CPS")).toBeInTheDocument();
    expect(cells.getByText("2.50%")).toBeInTheDocument();
    expect(cells.getByText("Until 2026-10-31")).toBeInTheDocument();
    expect(cells.getByText("Off")).toBeInTheDocument();
    expect(
      screen.getByText(/Shopee and Lazada · every country: 1 shop · 0 on/),
    ).toBeInTheDocument();
  });

  it("starts filtered to the brand and country in the URL (the brand page's View all)", async () => {
    mocks.searchParams = new URLSearchParams("marketplace=shopee&country=th");
    renderPage();

    await screen.findByText("Xiaomi Thailand", {
      selector: "[data-shop-name]",
    });
    expect(mocks.getShopLinks).toHaveBeenCalledWith(
      expect.objectContaining({ marketplace: "shopee", country: "TH" }),
    );
  });

  it("given the API refuses a new shop > shows the API reason and keeps the form open", async () => {
    const user = userEvent.setup();
    mocks.createShopLink.mockRejectedValue({
      response: {
        status: 400,
        data: {
          message:
            "This is a product page. Use the shop's own page on shopee.co.th; product links are not supported yet.",
        },
      },
    });
    renderPage();
    await screen.findByText("Xiaomi Thailand", {
      selector: "[data-shop-name]",
    });

    await user.click(screen.getByRole("button", { name: "New shop" }));
    await user.type(screen.getByLabelText(/Shop name/), "Phone shop");
    await user.type(
      screen.getByLabelText(/Shop link/),
      "https://shopee.co.th/Phone-i.1.2",
    );
    await waitFor(() =>
      expect(
        screen.getByRole("option", { name: /Shopee TH - CPS/ }),
      ).toBeInTheDocument(),
    );
    await user.selectOptions(screen.getByLabelText(/Programme/), "o-cps");
    await user.type(screen.getByLabelText(/Shop cashback rate/), "2.5");
    await user.click(screen.getByRole("button", { name: "Add shop" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "This is a product page.",
    );
    expect(mocks.createShopLink).toHaveBeenCalledWith({
      shop_name: "Phone shop",
      marketplace: "shopee",
      country: "TH",
      shop_url: "https://shopee.co.th/Phone-i.1.2",
      cashback_rate: 2.5,
      offer_id: "o-cps",
      logo_url: null,
      xtra_valid_from: null,
      xtra_valid_until: null,
      enabled: false,
    });
    expect(
      screen.getByRole("region", { name: "New shop" }),
    ).toBeInTheDocument();
  });

  it("given an empty form > says what is missing and sends nothing", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText("Xiaomi Thailand", {
      selector: "[data-shop-name]",
    });

    await user.click(screen.getByRole("button", { name: "New shop" }));
    await user.click(screen.getByRole("button", { name: "Add shop" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Enter the shop name.",
    );
    expect(mocks.createShopLink).not.toHaveBeenCalled();
  });

  it("given an edit > PATCHes only the changed fields, closes and reloads the list", async () => {
    const user = userEvent.setup();
    mocks.updateShopLink.mockResolvedValue({
      ...SHOP,
      cashback_rate: 3,
      enabled: true,
    });
    renderPage();
    await screen.findByText("Xiaomi Thailand", {
      selector: "[data-shop-name]",
    });

    await user.click(
      screen.getByRole("button", { name: "Edit Xiaomi Thailand" }),
    );
    const rate = screen.getByLabelText(/Shop cashback rate/);
    await user.clear(rate);
    await user.type(rate, "3");
    await user.click(screen.getByRole("switch", { name: "Shop on" }));
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() =>
      expect(mocks.updateShopLink).toHaveBeenCalledWith("s1", {
        cashback_rate: 3,
        enabled: true,
      }),
    );
    expect(await screen.findByRole("status")).toHaveTextContent(
      "Saved Xiaomi Thailand.",
    );
    await waitFor(() => expect(mocks.getShopLinks).toHaveBeenCalledTimes(2));
  });

  it("given an edit with no change > says so instead of a silent save", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText("Xiaomi Thailand", {
      selector: "[data-shop-name]",
    });

    await user.click(
      screen.getByRole("button", { name: "Edit Xiaomi Thailand" }),
    );
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Nothing changed yet.",
    );
    expect(mocks.updateShopLink).not.toHaveBeenCalled();
  });

  it("given a viewer > offers no create or edit", async () => {
    mocks.apiRole = "viewer";
    renderPage();
    await screen.findByText("Xiaomi Thailand", {
      selector: "[data-shop-name]",
    });

    expect(screen.queryByRole("button", { name: "New shop" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Import from Xtra" }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: /Edit/ })).toBeNull();
    expect(screen.getByText("View only")).toBeInTheDocument();
  });

  it("given a confirmed Xtra import > says what was imported and reloads the list", async () => {
    mocks.previewXtraImport.mockReset().mockResolvedValue({
      country: "TH",
      counts: { create: 1, update: 0, skip: 0 },
      skipped_by_reason: {},
      create: [
        {
          involve_shop_id: 1001,
          shop_name: "Alpha Mall Store",
          shop_url: "https://shopee.co.th/alpha",
          cashback_rate: 1.5,
          xtra_valid_until: null,
        },
      ],
      update: [],
      skip: [],
      truncated: false,
      plan_hash: "a".repeat(64),
    });
    mocks.applyXtraImport.mockReset().mockResolvedValue({
      country: "TH",
      created: 1,
      updated: 0,
      skipped: 0,
      plan_hash: "a".repeat(64),
    });
    const user = userEvent.setup();
    renderPage();
    await screen.findByText("Xiaomi Thailand", {
      selector: "[data-shop-name]",
    });

    await user.click(screen.getByRole("button", { name: "Import from Xtra" }));
    await user.click(screen.getByRole("button", { name: "Preview import" }));
    await user.click(
      await screen.findByRole("button", { name: "Import 1 shop" }),
    );

    expect(mocks.applyXtraImport).toHaveBeenCalledWith("TH", "a".repeat(64));
    expect(await screen.findByRole("status")).toHaveTextContent(
      "Imported from Xtra for Thailand: 1 added (off), 0 updated, 0 skipped.",
    );
    expect(
      screen.queryByRole("region", { name: "Import from Commissions Xtra" }),
    ).toBeNull();
    await waitFor(() => expect(mocks.getShopLinks).toHaveBeenCalledTimes(2));
  });

  it("shows a numbered shop's orders of the last 30 days and its same-shop orders", async () => {
    mocks.getShopLinks.mockResolvedValue(
      listOf([
        {
          ...SHOP,
          shop_url: "https://shopee.co.th/shop/123456789",
          orders_30d: 12,
          same_shop_orders_30d: 3,
        },
      ]),
    );
    renderPage();

    const row = (
      await screen.findByText("Xiaomi Thailand", {
        selector: "[data-shop-name]",
      })
    ).closest("tr")!;
    expect(row.querySelector("[data-shop-orders]")).toHaveTextContent(
      "12 orders, 3 same shop",
    );
    expect(
      screen.getByText("Orders, 30 days", { selector: "th" }),
    ).toBeInTheDocument();
  });

  it("shows a dash for a username link and says why", async () => {
    mocks.getShopLinks.mockResolvedValue(
      listOf([{ ...SHOP, orders_30d: null, same_shop_orders_30d: null }]),
    );
    renderPage();

    const row = (
      await screen.findByText("Xiaomi Thailand", {
        selector: "[data-shop-name]",
      })
    ).closest("tr")!;
    expect(row.querySelector("[data-shop-orders]")).toHaveTextContent("—");
    expect(
      screen.getByText(
        /cannot be counted yet: only a Shopee TH link with a shop number/,
      ),
    ).toBeInTheDocument();
  });

  it("gives the same reason for a dash on a Lazada link, which is not a username link", async () => {
    mocks.getShopLinks.mockResolvedValue(
      listOf([
        {
          ...SHOP,
          marketplace: "lazada",
          shop_url: "https://lazada.co.th/shop/xiaomi-thailand",
          orders_30d: null,
          same_shop_orders_30d: null,
        },
      ]),
    );
    renderPage();

    await screen.findByText("Xiaomi Thailand", {
      selector: "[data-shop-name]",
    });
    const note = screen.getByText(/A dash means/);
    expect(note).toHaveTextContent(
      "A dash means the orders of this link cannot be counted yet: only a Shopee TH link with a shop number (shopee.co.th/shop/123456) is counted.",
    );
    expect(note).not.toHaveTextContent("username");
  });
});
