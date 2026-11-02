/**
 * Drawn-state fixtures for Store › Products (#4259): 1A–1E.
 */

import type { AdminV2CatalogProduct } from "@gogocash/contracts";

import type { CatalogShop } from "@/types/catalog";

const base = {
  currency: "THB",
  tags: [] as string[],
  created_by: "admin@gogocash.co",
  updated_by: "admin@gogocash.co",
  __v: 0,
  createdAt: "2026-10-01T03:00:00.000Z",
  updatedAt: "2026-10-28T09:30:00.000Z",
};

export const FIXTURE_SHOPS: CatalogShop[] = [
  {
    _id: "cs1",
    brand_name: "GadgetHub",
    brand_slug: "gadgethub",
    shop_slug: "gadgethub",
    shop_status: "published",
    shop_visible: true,
  },
  {
    _id: "cs2",
    brand_name: "StyleMart",
    brand_slug: "stylemart",
    shop_slug: "stylemart",
    shop_status: "published",
    shop_visible: true,
  },
];

export const FIXTURE_PRODUCTS_1A: AdminV2CatalogProduct[] = [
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
    inventory_quantity: 14,
    reserved_quantity: 1,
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
    ],
    status: "published",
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
    updatedAt: "2026-10-20T04:00:00.000Z",
  },
];
