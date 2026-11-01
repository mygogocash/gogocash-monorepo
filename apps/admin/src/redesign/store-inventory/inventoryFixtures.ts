/**
 * Drawn states for Inventory (#4260): 1A list, 1B dirty row, 1C nothing sold
 * out, 1D stale-save refusal with current stock.
 */
import {
  ADMIN_V2_CATALOG_PRODUCT_CHANGED_MESSAGE,
  type AdminV2CatalogProduct,
  type AdminV2CatalogProductCurrentStock,
} from "@gogocash/contracts";

const base = {
  currency: "THB",
  tags: [] as string[],
  created_by: "admin@gogocash.co",
  updated_by: "admin@gogocash.co",
  __v: 0,
};

/** 1A Inventory: mix of sizes, held stock, sold out, and running low (≤3). */
export const FIXTURE_INVENTORY: AdminV2CatalogProduct[] = [
  {
    ...base,
    _id: "665f0c0ffee00000000000e1",
    title: "Wireless earbuds",
    slug: "wireless-earbuds",
    brand_id: "cs1",
    shop_slug: "gadgethub",
    default_sku: "GH-EAR-001",
    price_amount: 149000,
    inventory_quantity: 42,
    reserved_quantity: 3,
    images: ["https://placehold.co/96x96/e2e8f0/64748b.png?text=Earbuds"],
    variants: [
      {
        sku: "GH-EAR-001",
        title: "Black",
        attributes: {},
        price_amount: 149000,
        currency: "THB",
        inventory_quantity: 42,
        reserved_quantity: 3,
        active: true,
      },
    ],
    status: "published",
    published_at: "2026-10-02T03:00:00.000Z",
    createdAt: "2026-10-01T03:00:00.000Z",
    updatedAt: "2026-10-28T09:30:00.000Z",
  },
  {
    ...base,
    _id: "665f0c0ffee00000000000e3",
    title: "Phone case",
    slug: "phone-case",
    brand_id: "cs1",
    shop_slug: "gadgethub",
    default_sku: "GH-CASE-RED",
    price_amount: 25000,
    inventory_quantity: 10,
    reserved_quantity: 0,
    images: [],
    variants: [
      {
        sku: "GH-CASE-RED",
        title: "Red",
        attributes: {},
        price_amount: 25000,
        currency: "THB",
        inventory_quantity: 10,
        reserved_quantity: 0,
        active: true,
      },
      {
        sku: "GH-CASE-BLU",
        title: "Blue",
        attributes: {},
        price_amount: 25000,
        currency: "THB",
        inventory_quantity: 4,
        reserved_quantity: 1,
        active: true,
      },
      {
        sku: "GH-CASE-LRG",
        title: "Size L",
        attributes: { size: "L" },
        price_amount: 25000,
        currency: "THB",
        inventory_quantity: 3,
        reserved_quantity: 0,
        active: true,
      },
    ],
    status: "published",
    published_at: "2026-10-11T03:00:00.000Z",
    createdAt: "2026-10-10T03:00:00.000Z",
    updatedAt: "2026-10-27T02:00:00.000Z",
  },
  {
    ...base,
    _id: "665f0c0ffee00000000000e2",
    title: "Cotton tote bag",
    slug: "cotton-tote-bag",
    brand_id: "cs2",
    shop_slug: "stylemart",
    default_sku: "SM-TOTE-002",
    price_amount: 39000,
    inventory_quantity: 0,
    reserved_quantity: 0,
    images: [],
    variants: [],
    status: "draft",
    createdAt: "2026-10-05T03:00:00.000Z",
    updatedAt: "2026-10-20T04:00:00.000Z",
  },
];

/** 1C Nothing sold out: every size still has available stock. */
export const FIXTURE_NOTHING_SOLD_OUT: AdminV2CatalogProduct[] = [
  {
    ...FIXTURE_INVENTORY[0]!,
    inventory_quantity: 20,
    reserved_quantity: 1,
    variants: [
      {
        ...FIXTURE_INVENTORY[0]!.variants[0]!,
        inventory_quantity: 20,
        reserved_quantity: 1,
      },
    ],
  },
  {
    ...FIXTURE_INVENTORY[1]!,
    inventory_quantity: 12,
    reserved_quantity: 0,
    variants: FIXTURE_INVENTORY[1]!.variants.map((variant) => ({
      ...variant,
      inventory_quantity: Math.max(variant.inventory_quantity, 5),
      reserved_quantity: 0,
    })),
  },
];

/** 1D: current stock the server returns when the save is refused. */
export const FIXTURE_STALE_CURRENT: AdminV2CatalogProductCurrentStock = {
  inventory_quantity: 40,
  variants: { "GH-EAR-001": 40 },
  updated_at: "2026-10-28T10:00:00.000Z",
};

export const FIXTURE_STALE_MESSAGE = ADMIN_V2_CATALOG_PRODUCT_CHANGED_MESSAGE;

export const FIXTURE_STALE_ERROR = {
  status: 409,
  data: {
    statusCode: 409,
    message: FIXTURE_STALE_MESSAGE,
    timestamp: "2026-10-28T10:00:00.000Z",
    path: "/admin/catalog/products/665f0c0ffee00000000000e1",
    code: "CATALOG_PRODUCT_CHANGED",
    current_stock: FIXTURE_STALE_CURRENT,
  },
};
