import type {
  AppChromeMatrix,
  HomeLayoutModule,
  MarketAvailability,
} from "@gogocash/contracts";

/** One market's recorded row, with the provenance the panel displays. */
/** #2885 — `POST /involve/import-offer` result. Ids and names only. */
export type InvolveOfferImportResult = {
  outcome: "imported" | "already_in_admin";
  offer: {
    _id: string;
    offer_id: number;
    status: string | null;
    name: string | null;
  };
};

export type MarketAvailabilityRecord = {
  market: string;
  launched?: boolean;
  withdrawals_enabled?: boolean;
  hold_reason?: string;
  updated_at?: string;
  updated_by?: string;
};

/**
 * Resolved state of every known market plus the rows actually recorded.
 *
 * `availability` is what the gate will enforce; `recorded` is only what an
 * operator explicitly set, so the panel can distinguish a deliberate decision
 * from an unrecorded default.
 */
/**
 * Whether a market has the supporting config a launch needs.
 *
 * Launch stays advisory. Unpause is enforced: PATCH withdrawalsEnabled true
 * 409s when feeRule is missing.
 */
export type MarketReadiness = {
  market: string;
  /** `not-required` for the home market, whose fee comes from the global lane. */
  feeRule: "ready" | "lane-default" | "missing" | "not-required";
  feeRuleCurrency?: string;
  /** Zero means "using the shared base documents", not "missing". */
  legalVariants: number;
};

export type AppChromeRecord = {
  market: string;
  slot: string;
  destination: string;
  updated_at?: string;
  updated_by?: string;
};

export type AppChromeView = {
  chrome: AppChromeMatrix;
  recorded: AppChromeRecord[];
};

export type ProductAccessProduct = "spend" | "compare";
export type ProductAccessMode = "off" | "allowlist" | "everyone";

export type ProductAccessView = {
  spend: {
    product: "spend";
    mode: ProductAccessMode;
    grant_count: number;
  };
  compare: {
    product: "compare";
    mode: ProductAccessMode;
    grant_count: number;
    api_brake_on: boolean;
  };
};

export type ProductAccessGrantRow = {
  user_id: string;
  email: string | null;
  phone: string | null;
  granted_by: string;
  granted_at: string | null;
};

export type ProductAccessGrantsView = {
  grants: ProductAccessGrantRow[];
};

export type HomeLayoutView = {
  market: string | null;
  modules: HomeLayoutModule[];
  source: "compiled" | "recorded";
  updated_at?: string;
  updated_by?: string;
};

export type MarketAvailabilityView = {
  /**
   * The contract's own type, not a widened `Record<string, …>`. Keying by
   * `WithdrawMarket` is what lets the panel drop its `?? market` fallbacks —
   * those could never fire against a correct server, so they were untestable
   * branches the type deletes.
   */
  availability: MarketAvailability;
  recorded: MarketAvailabilityRecord[];
  readiness: MarketReadiness[];
};

export type CanonicalBrand = {
  _id: string;
  brand_name: string;
  brand_slug: string;
  default_country?: string;
  is_global?: boolean;
};

export type AffiliateIntegrationCandidate = {
  _id: string;
  source: "involve" | "optimise" | "accesstrade" | "impact";
  offer_id: number;
  merchant_id: number;
  provider_external_id?: string;
  partner_display_name?: string;
  partner_availability?: "available" | "unavailable" | "unknown";
  status: "pending_review" | "approved" | "rejected";
  disabled?: boolean;
  /**
   * #3112: "Partner allows cashback". `null` or missing = not answered yet;
   * attaching needs an answer, stored or sent with the attach.
   */
  cashback_allowed?: boolean | null;
};

export type AffiliateIntegrationSyncResult = {
  integration_id: string;
  source: "involve" | "optimise" | "accesstrade" | "impact";
  partner_availability: "unknown" | "available" | "unavailable";
  partner_last_synced_at: string;
  partner_last_sync_state: "succeeded" | "failed";
  partner_last_sync_error: string | null;
  commercial_fields_updated: string[];
};

export type AttachAffiliateIntegrationInput = {
  source: "involve" | "optimise" | "accesstrade" | "impact" | "manual";
  sync_mode: "manual" | "managed";
  integration_id?: string;
  tracking_link?: string;
  countries: string[];
  priority?: number;
  route_enabled?: boolean;
  currency?: string;
  commission_store?: number;
  max_cap?: number;
  affiliate_network_id?: string;
  /**
   * #3112: "Partner allows cashback" for a managed candidate that is not
   * answered yet. The API saves it only while the candidate is unanswered.
   */
  cashback_allowed?: boolean;
};
