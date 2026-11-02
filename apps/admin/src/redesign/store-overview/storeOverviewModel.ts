/**
 * Store overview redesign helpers (tab 65, #4256). Catalog counts, orders to
 * do, sold-out stock, and the "store is not open" gate. Money amounts from
 * commerce orders are integer minor units (satang).
 */
import type {
  CatalogBanner,
  CatalogProduct,
  CatalogShop,
  CommerceOrder,
} from "@/types/catalog";

import { formatMoney } from "../format";

/** Available stock: on-hand minus reserved, never below zero. */
export function availableStock(product: CatalogProduct): number {
  return Math.max(
    0,
    product.inventory_quantity - (product.reserved_quantity ?? 0),
  );
}

/**
 * The store is open once at least one shop is shown and one product is live
 * (published). Until then the overview draws "The store is not open".
 */
export function isStoreOpen(
  shops: readonly CatalogShop[],
  products: readonly CatalogProduct[],
): boolean {
  const shown = shops.some((shop) => shop.shop_visible === true);
  const live = products.some((product) => product.status === "published");
  return shown && live;
}

export function liveBannerCount(banners: readonly CatalogBanner[]): number {
  return banners.filter((banner) => banner.status === "published").length;
}

export function shownShopCount(shops: readonly CatalogShop[]): number {
  return shops.filter((shop) => shop.shop_visible === true).length;
}

/** Sold out: available stock is zero (any status except archived). */
export function soldOutProducts(
  products: readonly CatalogProduct[],
): CatalogProduct[] {
  return products
    .filter(
      (product) =>
        product.status !== "archived" && availableStock(product) === 0,
    )
    .slice()
    .sort((a, b) => a.title.localeCompare(b.title));
}

/** Orders that need packing or sending today. */
export function ordersToDo(orders: readonly CommerceOrder[]): CommerceOrder[] {
  return orders
    .filter((order) => order.status === "paid" || order.status === "processing")
    .slice()
    .sort((a, b) => {
      const aAt = a.createdAt ? Date.parse(a.createdAt) : 0;
      const bAt = b.createdAt ? Date.parse(b.createdAt) : 0;
      return bAt - aAt;
    });
}

export type OrderNextStep = {
  label: "Start packing" | "Mark as sent";
  nextStatus: "processing" | "fulfilled";
};

/** The one next-step button for an order to do. */
export function orderNextStep(order: CommerceOrder): OrderNextStep | null {
  if (order.status === "paid") {
    return { label: "Start packing", nextStatus: "processing" };
  }
  if (order.status === "processing") {
    return { label: "Mark as sent", nextStatus: "fulfilled" };
  }
  return null;
}

/** Sum of paid order totals in minor units. */
export function paidSalesMinor(orders: readonly CommerceOrder[]): number {
  return orders.reduce(
    (sum, order) =>
      sum + (order.payment_status === "paid" ? order.total_amount : 0),
    0,
  );
}

/** `1,290.00 THB` from integer minor units. */
export function formatCatalogMoney(minor: number, currency = "THB"): string {
  if (!Number.isFinite(minor)) return "—";
  const sign = minor < 0 ? "-" : "";
  const abs = Math.abs(Math.trunc(minor));
  const whole = Math.floor(abs / 100);
  const frac = abs % 100;
  return formatMoney(
    `${sign}${whole}.${String(frac).padStart(2, "0")}`,
    currency || "THB",
  );
}

/** Sentence-case status words for an order. */
export function orderStatusWords(status: CommerceOrder["status"]): string {
  switch (status) {
    case "pending_payment":
      return "Pending payment";
    case "paid":
      return "Paid";
    case "processing":
      return "Packing";
    case "fulfilled":
      return "Sent";
    case "cancelled":
      return "Cancelled";
    case "refunded":
      return "Refunded";
    default: {
      const _exhaustive: never = status;
      return _exhaustive;
    }
  }
}
