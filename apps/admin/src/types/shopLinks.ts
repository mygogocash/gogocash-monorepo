/** #2835 — shops inside Shopee / Lazada (`/admin/shop-links`). */

export type ShopMarketplace = "shopee" | "lazada";

export type ShopLinkSource = "admin" | "involve_xtra";

export type ShopLinkProgramme = {
  offer_id: string;
  name: string;
  partner: string;
};

export type ShopLink = {
  id: string;
  shop_name: string;
  marketplace: ShopMarketplace;
  country: string;
  shop_url: string;
  /** Percent shown to customers, e.g. 2.5. */
  cashback_rate: number;
  logo_url: string | null;
  programme: ShopLinkProgramme | null;
  source: ShopLinkSource;
  xtra_valid_from: string | null;
  xtra_valid_until: string | null;
  enabled: boolean;
  created_at: string | null;
  updated_at: string | null;
  /**
   * List rows only (#2835): Shopee TH orders of the last 30 days, any status,
   * through a link that names Shopee's shop number, and how many Shopee
   * counted as same-shop. Null for a username link; absent on single-shop
   * reads and from an API without counts.
   */
  orders_30d?: number | null;
  same_shop_orders_30d?: number | null;
};

export type ShopLinksQuery = {
  marketplace?: ShopMarketplace;
  country?: string;
  search?: string;
  enabled?: "true" | "false";
  page?: number;
  limit?: number;
};

export type ShopLinksResponse = {
  data: ShopLink[];
  total: number;
  /** Of `total`, how many are switched on (ignores the name search). */
  on: number;
  page: number;
  limit: number;
  totalPages: number;
};

export type ShopLinkProgrammeOption = ShopLinkProgramme & {
  state:
    | "live"
    | "inactive"
    | "hidden_by_partner"
    | "pending_review"
    | "rejected"
    | "cashback_not_allowed";
};

export type ShopLinkInput = {
  shop_name: string;
  marketplace: ShopMarketplace;
  country: string;
  shop_url: string;
  cashback_rate: number;
  offer_id: string;
  logo_url?: string | null;
  xtra_valid_from?: string | null;
  xtra_valid_until?: string | null;
  enabled?: boolean;
};

export type ShopLinkPatch = Partial<ShopLinkInput>;

/** Why the Xtra import leaves a Commissions Xtra shop out. */
export type XtraImportSkipReason =
  | "unchanged"
  | "admin_added"
  | "admin_edited"
  | "duplicate_shop"
  | "invalid_link"
  | "no_programme"
  | "programme_not_live"
  | "programme_does_not_cover"
  | "invalid_rate"
  | "invalid_xtra_dates"
  | "xtra_expired";

/** `POST /admin/shop-links/xtra-import/preview` — writes nothing. */
export type XtraImportPreview = {
  country: string;
  counts: { create: number; update: number; skip: number };
  skipped_by_reason: Partial<Record<XtraImportSkipReason, number>>;
  create: Array<{
    involve_shop_id: number;
    shop_name: string;
    shop_url: string;
    cashback_rate: number;
    xtra_valid_until: string | null;
  }>;
  update: Array<{
    id: string;
    involve_shop_id: number;
    shop_name: string;
    fields: string[];
  }>;
  skip: Array<{
    involve_shop_id: number;
    shop_name: string;
    reason: XtraImportSkipReason;
    detail: string;
  }>;
  truncated: boolean;
  plan_hash: string;
};

/** `POST /admin/shop-links/xtra-import`. */
export type XtraImportResult = {
  country: string;
  created: number;
  updated: number;
  skipped: number;
  plan_hash: string;
};
