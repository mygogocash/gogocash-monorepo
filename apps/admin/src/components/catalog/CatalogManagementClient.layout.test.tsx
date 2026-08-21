// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const catalogApi = vi.hoisted(() => ({
  banners: vi.fn(),
  shops: vi.fn(),
  products: vi.fn(),
  orders: vi.fn(),
  createBanner: vi.fn(),
  createProduct: vi.fn(),
  updateShop: vi.fn(),
  updateOrderStatus: vi.fn(),
}));

vi.mock("@/lib/api/catalogApi", () => ({ catalogApi }));
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    can: () => true,
    canMutateGlobal: true,
  }),
}));

import CatalogManagementClient from "./CatalogManagementClient";

function renderSection(section: "banners" | "shops" | "products" | "orders") {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <CatalogManagementClient section={section} />
    </QueryClientProvider>,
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
  catalogApi.banners.mockResolvedValue([
    {
      _id: "b1",
      title: "Home hero",
      image_url: "https://example.com/b.webp",
      placement: "home_hero",
      status: "published",
      cta_type: "shop",
    },
  ]);
  catalogApi.shops.mockResolvedValue([
    {
      _id: "s1",
      brand_name: "Banana IT",
      brand_slug: "banana-it",
      shop_slug: "banana-it-th",
      shop_status: "published",
      shop_visible: true,
      fulfillment_owner: "gogocash",
    },
  ]);
  catalogApi.products.mockResolvedValue([
    {
      _id: "p1",
      title: "Phone case",
      slug: "phone-case",
      brand_id: "s1",
      default_sku: "CASE-1",
      price_amount: 19900,
      currency: "THB",
      inventory_quantity: 10,
      reserved_quantity: 1,
      status: "published",
    },
  ]);
  catalogApi.orders.mockResolvedValue([
    {
      _id: "o1",
      order_number: "ORD-100",
      user_id: "u-1",
      status: "paid",
      payment_status: "paid",
      currency: "THB",
      total_amount: 19900,
    },
  ]);
});

afterEach(() => {
  setViewport(1280);
  cleanup();
});

describe("CatalogManagementClient list layout", () => {
  it("given phone banners > then each banner is a card, not a table row", async () => {
    setViewport(800);
    renderSection("banners");
    expect(await screen.findByRole("article")).toBeInTheDocument();
    expect(screen.getByText("Home hero")).toBeInTheDocument();
    expect(screen.queryByRole("columnheader")).not.toBeInTheDocument();
  });

  it("given desktop banners > then the table is still shown", async () => {
    setViewport(1280);
    renderSection("banners");
    await waitFor(() => {
      expect(
        screen.getByRole("columnheader", { name: "Title" }),
      ).toBeInTheDocument();
    });
    expect(screen.queryByRole("article")).not.toBeInTheDocument();
  });

  it("given phone shops > then each shop is a card, not a table row", async () => {
    setViewport(800);
    renderSection("shops");
    expect((await screen.findAllByRole("article")).length).toBeGreaterThan(0);
    expect(screen.getAllByText("Banana IT").length).toBeGreaterThan(0);
    expect(screen.queryByRole("columnheader")).not.toBeInTheDocument();
  });

  it("given desktop shops > then the table is still shown", async () => {
    setViewport(1280);
    renderSection("shops");
    await waitFor(() => {
      expect(
        screen.getByRole("columnheader", { name: "Brand" }),
      ).toBeInTheDocument();
    });
    expect(screen.queryByRole("article")).not.toBeInTheDocument();
  });

  it("given phone products > then each product is a card, not a table row", async () => {
    setViewport(800);
    renderSection("products");
    expect(await screen.findByRole("article")).toBeInTheDocument();
    expect(screen.getByText("Phone case")).toBeInTheDocument();
    expect(screen.queryByRole("columnheader")).not.toBeInTheDocument();
  });

  it("given desktop products > then the table is still shown", async () => {
    setViewport(1280);
    renderSection("products");
    await waitFor(() => {
      expect(
        screen.getByRole("columnheader", { name: "Product" }),
      ).toBeInTheDocument();
    });
    expect(screen.queryByRole("article")).not.toBeInTheDocument();
  });

  it("given phone orders > then each order is a card, not a table row", async () => {
    setViewport(800);
    renderSection("orders");
    expect(await screen.findByRole("article")).toBeInTheDocument();
    expect(screen.getByText("ORD-100")).toBeInTheDocument();
    expect(screen.queryByRole("columnheader")).not.toBeInTheDocument();
  });

  it("given desktop orders > then the table is still shown", async () => {
    setViewport(1280);
    renderSection("orders");
    await waitFor(() => {
      expect(
        screen.getByRole("columnheader", { name: "Order" }),
      ).toBeInTheDocument();
    });
    expect(screen.queryByRole("article")).not.toBeInTheDocument();
  });
});
