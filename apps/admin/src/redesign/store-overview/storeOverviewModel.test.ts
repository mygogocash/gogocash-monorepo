import { describe, expect, it } from "vitest";

import type {
  CatalogBanner,
  CatalogProduct,
  CatalogShop,
  CommerceOrder,
} from "@/types/catalog";

import {
  availableStock,
  formatCatalogMoney,
  isStoreOpen,
  liveBannerCount,
  orderNextStep,
  orderStatusWords,
  ordersToDo,
  paidSalesMinor,
  shownShopCount,
  soldOutProducts,
} from "./storeOverviewModel";

const shop = (over: Partial<CatalogShop> = {}): CatalogShop => ({
  _id: "s1",
  brand_name: "Gadget Hub",
  brand_slug: "gadget-hub",
  shop_slug: "gadgethub",
  shop_status: "published",
  shop_visible: true,
  ...over,
});

const product = (over: Partial<CatalogProduct> = {}): CatalogProduct => ({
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
  ...over,
});

const order = (over: Partial<CommerceOrder> = {}): CommerceOrder => ({
  _id: "o1",
  order_number: "GGC-1001",
  user_id: "66f1c2a9e4b07d3a1c5e8f20",
  status: "paid",
  payment_status: "paid",
  currency: "THB",
  total_amount: 129000,
  createdAt: "2026-10-27T10:00:00.000Z",
  ...over,
});

describe("storeOverviewModel", () => {
  it("opens the store only with a shown shop and a live product", () => {
    expect(isStoreOpen([], [])).toBe(false);
    expect(isStoreOpen([shop()], [product({ status: "draft" })])).toBe(false);
    expect(isStoreOpen([shop({ shop_visible: false })], [product()])).toBe(
      false,
    );
    expect(isStoreOpen([shop()], [product()])).toBe(true);
  });

  it("counts live banners, shown shops, sold out, and paid sales", () => {
    const banners: CatalogBanner[] = [
      {
        _id: "b1",
        title: "Hero",
        image_url: "https://example.com/a.webp",
        placement: "home_hero",
        status: "published",
      },
      {
        _id: "b2",
        title: "Draft",
        image_url: "https://example.com/b.webp",
        placement: "home_grid",
        status: "draft",
      },
    ];
    expect(liveBannerCount(banners)).toBe(1);
    expect(
      shownShopCount([shop(), shop({ _id: "s2", shop_visible: false })]),
    ).toBe(1);
    expect(
      availableStock(product({ inventory_quantity: 2, reserved_quantity: 2 })),
    ).toBe(0);
    expect(
      soldOutProducts([
        product(),
        product({
          _id: "p2",
          title: "Cable",
          inventory_quantity: 0,
        }),
        product({
          _id: "p3",
          title: "Old",
          inventory_quantity: 0,
          status: "archived",
        }),
      ]).map((row) => row.title),
    ).toEqual(["Cable"]);
    expect(
      paidSalesMinor([
        order(),
        order({ _id: "o2", payment_status: "unpaid", total_amount: 50000 }),
      ]),
    ).toBe(129000);
    expect(formatCatalogMoney(129000)).toBe("1,290.00 THB");
  });

  it("picks orders to do and the next-step button", () => {
    const rows = ordersToDo([
      order({ status: "fulfilled" }),
      order({ _id: "o2", status: "processing", order_number: "GGC-1002" }),
      order({ _id: "o3", status: "paid", order_number: "GGC-1003" }),
    ]);
    expect(rows.map((row) => row.order_number).sort()).toEqual([
      "GGC-1002",
      "GGC-1003",
    ]);
    expect(orderNextStep(order({ status: "paid" }))).toEqual({
      label: "Start packing",
      nextStatus: "processing",
    });
    expect(orderNextStep(order({ status: "processing" }))).toEqual({
      label: "Mark as sent",
      nextStatus: "fulfilled",
    });
    expect(orderStatusWords("processing")).toBe("Packing");
  });
});
