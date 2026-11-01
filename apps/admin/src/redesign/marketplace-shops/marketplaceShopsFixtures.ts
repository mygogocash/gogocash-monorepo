/**
 * Drawn-state fixtures for Marketplace shops (#4227) render tests.
 */

import type {
  ShopLink,
  ShopLinksResponse,
  XtraImportPreview,
} from "@/types/shopLinks";

export const FIXTURE_SHOP_ON: ShopLink = {
  id: "sl-on-1",
  shop_name: "Xiaomi Thailand",
  marketplace: "shopee",
  country: "TH",
  shop_url: "https://shopee.co.th/xiaomi.thailand",
  cashback_rate: 2.5,
  logo_url: null,
  programme: {
    offer_id: "o-shopee-th-cps",
    name: "Shopee TH - CPS",
    partner: "Involve Asia",
  },
  source: "admin",
  xtra_valid_from: null,
  xtra_valid_until: null,
  enabled: true,
  created_at: "2026-09-01T08:00:00.000Z",
  updated_at: "2026-10-15T08:00:00.000Z",
  orders_30d: 42,
  same_shop_orders_30d: 38,
};

export const FIXTURE_SHOP_OFF: ShopLink = {
  id: "sl-off-1",
  shop_name: "Uniqlo Official",
  marketplace: "lazada",
  country: "TH",
  shop_url: "https://www.lazada.co.th/shop/uniqlo",
  cashback_rate: 3,
  logo_url: null,
  programme: {
    offer_id: "o-lazada-th-cps",
    name: "Lazada TH - CPS",
    partner: "Involve Asia",
  },
  source: "involve_xtra",
  xtra_valid_from: null,
  xtra_valid_until: null,
  enabled: false,
  created_at: "2026-10-01T08:00:00.000Z",
  updated_at: "2026-10-01T08:00:00.000Z",
};

export const FIXTURE_SHOP_EXTRA: ShopLink = {
  id: "sl-xtra-1",
  shop_name: "Samsung Official Store",
  marketplace: "shopee",
  country: "TH",
  shop_url: "https://shopee.co.th/samsung.official",
  cashback_rate: 4.5,
  logo_url: null,
  programme: {
    offer_id: "o-shopee-th-cps",
    name: "Shopee TH - CPS",
    partner: "Involve Asia",
  },
  source: "involve_xtra",
  xtra_valid_from: "2026-10-15T00:00:00.000Z",
  xtra_valid_until: "2026-11-30T00:00:00.000Z",
  enabled: true,
  created_at: "2026-10-10T08:00:00.000Z",
  updated_at: "2026-10-15T08:00:00.000Z",
};

export const FIXTURE_SHOPS_1A: ShopLink[] = [
  FIXTURE_SHOP_ON,
  FIXTURE_SHOP_OFF,
  FIXTURE_SHOP_EXTRA,
];

export function listOf(
  rows: ShopLink[],
  overrides: Partial<ShopLinksResponse> = {},
): ShopLinksResponse {
  const on = rows.filter((row) => row.enabled).length;
  return {
    data: rows,
    total: rows.length,
    on,
    page: 1,
    limit: 20,
    totalPages: 1,
    ...overrides,
  };
}

export const FIXTURE_PROGRAMMES = {
  data: [
    {
      offer_id: "o-shopee-th-cps",
      name: "Shopee TH - CPS",
      partner: "Involve Asia",
      state: "live" as const,
    },
    {
      offer_id: "o-lazada-th-cps",
      name: "Lazada TH - CPS",
      partner: "Involve Asia",
      state: "live" as const,
    },
  ],
};

export const FIXTURE_XTRA_PREVIEW: XtraImportPreview = {
  country: "TH",
  counts: { create: 1, update: 1, skip: 2 },
  skipped_by_reason: {
    unchanged: 1,
    admin_edited: 1,
  },
  create: [
    {
      involve_shop_id: 9001,
      shop_name: "New Xtra Shop",
      shop_url: "https://shopee.co.th/new.xtra.th",
      cashback_rate: 5,
      xtra_valid_until: "2026-12-31T00:00:00.000Z",
    },
  ],
  update: [
    {
      id: "sl-xtra-1",
      involve_shop_id: 8801,
      shop_name: "Samsung Official Store",
      fields: ["cashback_rate", "xtra_valid_until"],
    },
  ],
  skip: [
    {
      involve_shop_id: 7701,
      shop_name: "Already Current Shop",
      reason: "unchanged",
      detail: "Already up to date",
    },
    {
      involve_shop_id: 7702,
      shop_name: "Admin Touched Shop",
      reason: "admin_edited",
      detail: "Edited by an admin after import",
    },
  ],
  truncated: false,
  plan_hash: "a".repeat(64),
};
