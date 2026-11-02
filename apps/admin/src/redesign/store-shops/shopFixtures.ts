import type { CatalogProduct, CatalogShop } from "@/types/catalog";

/** 1A list: one Shown+Live, one Hidden+Draft. */
export const FIXTURE_LIST: CatalogShop[] = [
  {
    _id: "cs1",
    brand_name: "GadgetHub TH",
    brand_slug: "gadgethub-th",
    logo: "https://placehold.co/80x80/e2e8f0/64748b.png?text=GH",
    shop_slug: "gadgethub",
    shop_status: "published",
    shop_visible: true,
    fulfillment_owner: "gogocash",
    support_email: "support@gogocash.co",
    support_url: "https://www.gogocash.co/help",
    updatedAt: "2026-10-27T08:30:00.000Z",
  } as CatalogShop & { updatedAt: string },
  {
    _id: "cs2",
    brand_name: "StyleMart ID",
    brand_slug: "stylemart-id",
    logo: "https://placehold.co/80x80/e2e8f0/64748b.png?text=SM",
    shop_slug: "stylemart",
    shop_status: "draft",
    shop_visible: false,
    fulfillment_owner: "gogocash",
  },
];

/** Brand without a shop yet — Make a shop brand picker. */
export const FIXTURE_BRAND_FOR_MAKE: CatalogShop = {
  _id: "cs3",
  brand_name: "FreshBite VN",
  brand_slug: "freshbite-vn",
  logo: "https://placehold.co/80x80/e2e8f0/64748b.png?text=FB",
};

/** Full shops response including a brand that is not a shop yet. */
export const FIXTURE_SHOPS_RESPONSE: CatalogShop[] = [
  ...FIXTURE_LIST,
  FIXTURE_BRAND_FOR_MAKE,
];

/** Products for hide confirm (GadgetHub has one). */
export const FIXTURE_PRODUCTS: CatalogProduct[] = [
  {
    _id: "cp_sku1",
    title: "Wireless earbuds",
    slug: "wireless-earbuds",
    brand_id: "cs1",
    shop_slug: "gadgethub",
    default_sku: "GH-EAR-001",
    price_amount: 149000,
    currency: "THB",
    inventory_quantity: 42,
    status: "published",
  },
  {
    _id: "cp_sku2",
    title: "Cotton tote bag",
    slug: "cotton-tote-bag",
    brand_id: "cs2",
    shop_slug: "stylemart",
    default_sku: "SM-TOTE-002",
    price_amount: 39000,
    currency: "THB",
    inventory_quantity: 0,
    status: "draft",
  },
];

/** 1E: server refusal when the link name is taken. */
export const FIXTURE_COULD_NOT_SAVE = "Shop slug already exists";
