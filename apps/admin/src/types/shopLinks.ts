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
    "live" | "inactive" | "hidden_by_partner" | "pending_review" | "rejected";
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
