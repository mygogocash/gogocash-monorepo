// @vitest-environment happy-dom
/**
 * Store overview (tab 65, #4256): one render check per drawn board.
 */
import React from "react";
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";
import {
  PHONE_WIDTH,
  stubViewportWidth,
} from "@/redesign/testing/narrowViewport";
import {
  cardParts,
  moreDetailsColumns,
  stackedCard,
} from "@/redesign/testing/stackedCards";
import type {
  CatalogBanner,
  CatalogProduct,
  CatalogShop,
  CommerceOrder,
} from "@/types/catalog";

const api = vi.hoisted(() => ({
  banners: vi.fn(),
  shops: vi.fn(),
  products: vi.fn(),
  orders: vi.fn(),
  updateOrderStatus: vi.fn(),
}));

const perms = vi.hoisted(() => ({
  canMutateGlobal: true,
  denied: new Set<string>(),
}));

vi.mock("@/lib/api/catalogApi", () => ({
  catalogApi: {
    banners: api.banners,
    shops: api.shops,
    products: api.products,
    orders: api.orders,
    updateOrderStatus: api.updateOrderStatus,
  },
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    can: (permission: string) => !perms.denied.has(permission),
    canMutateGlobal: perms.canMutateGlobal,
  }),
}));

vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: React.ComponentProps<"a">) => (
    <a href={String(href)} {...props}>
      {children}
    </a>
  ),
}));

import StoreOverviewPage from "./StoreOverviewPage";

const banners: CatalogBanner[] = [
  {
    _id: "b1",
    title: "Hero",
    image_url: "https://example.com/a.webp",
    placement: "home_hero",
    status: "published",
  },
];

const shops: CatalogShop[] = [
  {
    _id: "s1",
    brand_name: "Gadget Hub",
    brand_slug: "gadget-hub",
    shop_slug: "gadgethub",
    shop_status: "published",
    shop_visible: true,
  },
];

const products: CatalogProduct[] = [
  {
    _id: "p1",
    title: "USB-C hub",
    slug: "usb-c-hub",
    brand_id: "s1",
    default_sku: "hub-1",
    price_amount: 129000,
    currency: "THB",
    inventory_quantity: 5,
    reserved_quantity: 0,
    status: "published",
  },
  {
    _id: "p2",
    title: "Cable",
    slug: "cable",
    brand_id: "s1",
    default_sku: "cable-1",
    price_amount: 19000,
    currency: "THB",
    inventory_quantity: 0,
    reserved_quantity: 0,
    status: "published",
  },
];

const orders: CommerceOrder[] = [
  {
    _id: "o1",
    order_number: "GGC-1001",
    user_id: "66f1c2a9e4b07d3a1c5e8f20",
    status: "paid",
    payment_status: "paid",
    currency: "THB",
    total_amount: 129000,
    createdAt: "2026-10-27T10:00:00.000Z",
  },
  {
    _id: "o2",
    order_number: "GGC-1002",
    user_id: "66f1c2a9e4b07d3a1c5e8f21",
    status: "processing",
    payment_status: "paid",
    currency: "THB",
    total_amount: 19000,
    createdAt: "2026-10-26T10:00:00.000Z",
  },
];

function renderPage() {
  const client = makeTestQueryClient();
  return render(
    <QueryClientProvider client={client}>
      <StoreOverviewPage />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  perms.canMutateGlobal = true;
  perms.denied.clear();
  api.banners.mockReset().mockResolvedValue(banners);
  api.shops.mockReset().mockResolvedValue(shops);
  api.products.mockReset().mockResolvedValue(products);
  api.orders.mockReset().mockResolvedValue(orders);
  api.updateOrderStatus.mockReset().mockResolvedValue(orders[0]);
});

afterEach(() => {
  cleanup();
});

describe("StoreOverviewPage boards", () => {
  it("1A Store overview > frames, orders to do, sold out, Start packing", async () => {
    renderPage();

    expect(
      await screen.findByRole("heading", { name: "Store overview" }),
    ).toBeTruthy();
    expect(await screen.findByText("Banners live")).toBeTruthy();
    expect(screen.getByText("Shops shown")).toBeTruthy();
    expect(screen.getByText("1 sold out")).toBeTruthy();
    expect(screen.getByText("1,480.00 THB")).toBeTruthy();
    expect(screen.getByText("GGC-1001")).toBeTruthy();
    expect(screen.getAllByText("1,290.00 THB").length).toBeGreaterThan(0);
    expect(screen.getByText("Start packing")).toBeTruthy();
    expect(screen.getByText("Mark as sent")).toBeTruthy();
    expect(screen.getByText("Cable")).toBeTruthy();
    expect(screen.getAllByText("Waiting on the server").length).toBe(2);
    expect(screen.queryByText(/The store is not open/)).toBeNull();
    // Every column has a name; the Open stock column's is for screen readers
    // only (#5705 review round 1, L3, a sibling of Untagged orders' column).
    for (const cell of screen.getAllByRole("columnheader")) {
      expect(cell.textContent?.trim()).not.toBe("");
    }
    expect(
      screen
        .getByRole("columnheader", { name: "Open stock" })
        .querySelector(".sr-only"),
    ).toBeTruthy();
  });

  it("1A Store overview > the member's ID line is the kit cell's: the ID once with Copy user ID (D3)", async () => {
    renderPage();
    expect(await screen.findByText("GGC-1001")).toBeTruthy();
    expect(screen.getAllByText("66f1c2a9e4b07d3a1c5e8f20")).toHaveLength(1);
    expect(screen.getAllByText("66f1c2a9e4b07d3a1c5e8f21")).toHaveLength(1);
    expect(
      screen.getAllByRole("button", { name: "Copy user ID" }),
    ).toHaveLength(2);
    expect(
      screen.queryByRole("button", { name: /^Copy user ID ./ }),
    ).toBeNull();
  });

  it("1B The store has nothing yet > not-open line and first steps", async () => {
    api.banners.mockResolvedValue([]);
    api.shops.mockResolvedValue([]);
    api.products.mockResolvedValue([]);
    api.orders.mockResolvedValue([]);
    renderPage();

    expect(await screen.findByText(/The store is not open/)).toBeTruthy();
    expect(screen.getByText("Add a store banner")).toBeTruthy();
    expect(screen.getByText("Show a shop")).toBeTruthy();
    expect(screen.getByText("Publish a product")).toBeTruthy();
    expect(screen.getByText("No orders to do")).toBeTruthy();
    expect(screen.getByText("Nothing sold out")).toBeTruthy();
  });

  it("1C Nothing to do > empty lists when the store is open", async () => {
    api.products.mockResolvedValue([products[0]]);
    api.orders.mockResolvedValue([]);
    renderPage();

    expect(await screen.findByText("No orders to do")).toBeTruthy();
    expect(screen.getByText("Nothing sold out")).toBeTruthy();
    expect(screen.queryByText(/The store is not open/)).toBeNull();
  });

  it("1D Country team view > lock line and no action buttons", async () => {
    perms.canMutateGlobal = false;
    renderPage();

    expect(
      await screen.findByText(/Country teams can read the store overview/),
    ).toBeTruthy();
    expect(screen.getByText("GGC-1001")).toBeTruthy();
    expect(screen.queryByText("Start packing")).toBeNull();
    expect(screen.queryByText("Mark as sent")).toBeNull();
  });

  it("1E Could not load > server words and Try again", async () => {
    api.banners.mockRejectedValue({
      response: {
        status: 503,
        data: { message: "Catalog store is offline." },
      },
    });
    api.shops.mockRejectedValue(new Error("fail"));
    api.products.mockRejectedValue(new Error("fail"));
    api.orders.mockRejectedValue(new Error("fail"));
    renderPage();

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/Catalog store is offline/);
    expect(screen.getByRole("button", { name: /try again/i })).toBeTruthy();
  });

  it("Start packing calls the order status update", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText("Start packing");
    await user.click(screen.getByRole("button", { name: "Start packing" }));
    await waitFor(() =>
      expect(api.updateOrderStatus).toHaveBeenCalledWith("o1", {
        status: "processing",
      }),
    );
  });
});

describe("StoreOverviewPage below 768px (#5707 S12)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("draws Orders to do and Sold out as cards under the page's h1, with the step and Open stock in the action group", async () => {
    stubViewportWidth(PHONE_WIDTH);
    const user = userEvent.setup();
    renderPage();
    const todo = await screen.findByRole("list", { name: "Orders to do" });
    expect(screen.queryByRole("table")).toBeNull();

    const order = stackedCard(todo, "Order GGC-1001");
    expect(order.heading.tagName).toBe("H3");
    expect(within(order.status()).getByText("Paid")).toBeTruthy();
    expect(order.fact("amount").textContent).toBe("1,290.00 THB");
    expect(order.fact("member").textContent).toContain("Waiting on the server");
    await user.click(
      within(order.actions()).getByRole("button", { name: "Start packing" }),
    );
    await waitFor(() =>
      expect(api.updateOrderStatus).toHaveBeenCalledWith("o1", {
        status: "processing",
      }),
    );

    const soldOut = screen.getByRole("list", { name: "Sold out" });
    const cable = stackedCard(soldOut, "Sold out Cable");
    expect(cable.heading.tagName).toBe("H3");
    expect(cable.fact("sku").textContent).toContain("cable-1");
    expect(cable.fact("stock").textContent).toBe("0");
    expect(
      within(cable.actions()).getByRole("link", { name: "Open stock" }),
    ).toHaveAttribute("href", "/catalog/inventory");
  });

  it("gives a viewer order cards with no action group", async () => {
    stubViewportWidth(PHONE_WIDTH);
    perms.denied.add("orders:manage");
    renderPage();
    const todo = await screen.findByRole("list", { name: "Orders to do" });
    expect(() => stackedCard(todo, "Order GGC-1001").actions()).toThrow();
  });

  it("tells two sold-out products with one title apart by their SKU, and opens no More details on a repeat of the heading (review round 1, L1 and L3)", async () => {
    stubViewportWidth(PHONE_WIDTH);
    api.products.mockResolvedValue([
      products[1],
      { ...products[1], _id: "p3", slug: "cable-2m", default_sku: "cable-2" },
      { ...products[1], _id: "p4", slug: "cable-3m", default_sku: " " },
    ]);
    renderPage();
    const soldOut = await screen.findByRole("list", { name: "Sold out" });
    const cards = within(soldOut).getAllByRole("listitem");
    expect(cards.map((item) => cardParts(item).heading.textContent)).toEqual([
      "Sold out Cable, SKU cable-1",
      "Sold out Cable, SKU cable-2",
      // A blank SKU: the product's slug, which the server keeps unique.
      "Sold out Cable, cable-3m",
    ]);
    // The Product column only repeats the heading, so the card leaves it off
    // and draws no More details at all.
    for (const card of cards) expect(moreDetailsColumns(card)).toEqual([]);
  });

  it("keeps both tables from 768px", async () => {
    stubViewportWidth(768);
    renderPage();
    expect(
      await screen.findByRole("table", { name: "Orders to do" }),
    ).toBeTruthy();
    expect(screen.getByRole("table", { name: "Sold out" })).toBeTruthy();
    expect(screen.queryByRole("list", { name: "Orders to do" })).toBeNull();
  });

  it("keeps both tables' 1000px least width, until the page gets its own fit pass (#5707 review round 1, L2)", async () => {
    stubViewportWidth(768);
    renderPage();
    const todo = await screen.findByRole("table", { name: "Orders to do" });
    expect(todo.style.minWidth).toBe("1000px");
    expect(screen.getByRole("table", { name: "Sold out" }).style.minWidth).toBe(
      "1000px",
    );
  });
});
