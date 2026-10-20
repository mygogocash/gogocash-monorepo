import type { ProgrammeState } from "./brandPages";

/**
 * Group links into a brand (#2875). Mirrors the API's `/admin/brand-grouping`
 * responses.
 */
export type BrandGroupingInput = {
  /** ISO-2 market, e.g. TH. */
  country: string;
  offer_ids: string[];
  /** Join this existing brand… */
  brand_id?: string;
  /** …or create a new brand with this name (one of the two). */
  brand_name?: string;
  logo_offer_id?: string;
  cover_offer_id?: string;
};

export type ShownCard = { name: string; logo: string; cover: string };

export type BrandGroupingLinkPreview = {
  offer_id: string;
  name: string;
  partner: string;
  state: ProgrammeState;
  highest_rate: number | null;
  is_worldwide: boolean;
  countries: string[];
  top_brands: boolean;
  already_in_brand: boolean;
  before: ShownCard & { brand_id: string | null; brand_name: string | null };
  after: ShownCard;
};

export type BrandGroupingMainLink = {
  country: string;
  offer_id: string | null;
  name: string | null;
  customer_rate: number | null;
  live_links: number;
  needs_choice: boolean;
};

export type BrandGroupingPreview = {
  country: string;
  brand: {
    _id: string | null;
    is_new: boolean;
    name: string;
    slug: string;
    logo: string;
    cover: string;
    logo_offer_id: string | null;
    cover_offer_id: string | null;
  };
  links: BrandGroupingLinkPreview[];
  markets: { before: string[]; after: string[] };
  main_links: BrandGroupingMainLink[];
  logo_choices: Array<{ offer_id: string; name: string; url: string }>;
  cover_choices: Array<{ offer_id: string; name: string; url: string }>;
  unchanged: string[];
  warnings: string[];
  blockers: string[];
  /** The new name is already this brand's: offer to join it instead. */
  join_brand: { _id: string; name: string } | null;
  /** Sent back on Apply; the API refuses if the plan changed since. */
  plan_hash: string;
};

export type BrandGroupingUndoResult = {
  reverted: string[];
  skipped: string[];
  brand_removed: boolean;
  media_restored: boolean;
  notes: string[];
};

export type BrandGroupingRecord = {
  _id: string;
  request_id: string;
  country: string;
  brand_id: string;
  brand_name: string;
  brand_created: boolean;
  links: Array<{ offer_id: string; before_brand_id: string | null }>;
  status: "applied" | "undone";
  applied_by: { id: string; label: string };
  applied_at: string;
  undone_by: { id: string; label: string } | null;
  undone_at: string | null;
  undo_result: BrandGroupingUndoResult | null;
};

export type BrandGroupingApplyResult = {
  grouping: BrandGroupingRecord;
  replayed?: boolean;
};
