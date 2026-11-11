import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Schema as MongooseSchema, Types } from 'mongoose';

import type {
  CompetitorPlatform,
  CompetitorRateCaveat,
} from '../competitor-rates';
import {
  CategoryMediaAsset,
  CategoryMediaAssetSchema,
} from './category.schema';

@Schema({ _id: false })
export class OfferCompetitorRate {
  @Prop({ required: true, type: String, enum: ['shopback', 'magpie'] })
  platform: CompetitorPlatform;

  @Prop({ required: true, type: Number })
  net_rate_percent: number;

  @Prop({ required: true, type: String })
  as_of: string;

  @Prop({
    required: true,
    type: String,
    enum: ['none', 'in_app_only', 'web_excluded'],
  })
  caveat: CompetitorRateCaveat;
}

export const OfferCompetitorRateSchema =
  SchemaFactory.createForClass(OfferCompetitorRate);

export type OfferDocument = HydratedDocument<Offer>;

/** Affiliate network the offer was ingested from (or `'manual'` for admin-created brands). */
export type OfferSource =
  'involve' | 'optimise' | 'manual' | 'accesstrade' | 'impact';

/** Sync behavior is metadata for the existing money-path Offer integration. */
export type OfferSyncMode = 'manual' | 'managed';
export type PartnerAvailability = 'unknown' | 'available' | 'unavailable';
export type PartnerSyncState = 'never' | 'succeeded' | 'failed';

/**
 * #3112 S1: why a programme was last hidden (`partner_availability` set to
 * `unavailable`). `partner_dropped`: the partner's list no longer has it.
 * `link_paused`: its link reaches a pause page instead of the shop.
 * `mint_failures`: the mint circuit tripped.
 */
export const PARTNER_HIDDEN_REASONS = [
  'partner_dropped',
  'link_paused',
  'mint_failures',
] as const;
export type PartnerHiddenReason = (typeof PARTNER_HIDDEN_REASONS)[number];

/** Admin curation state. `'approved'` is the default so legacy Involve offers stay visible. */
export type OfferStatus = 'pending_review' | 'approved' | 'rejected';

@Schema({ timestamps: true })
export class Offer {
  /**
   * Network-scoped identifier from the upstream affiliate provider.
   * Uniqueness is enforced by the compound index `{ source, offer_id }` below —
   * different networks may happen to use the same numeric id.
   */
  @Prop({ required: true })
  offer_id: number;

  @Prop({ required: true })
  merchant_id: number;

  @Prop({ required: true })
  offer_name: string;

  @Prop()
  description: string;

  @Prop()
  preview_url: string;

  /**
   * Reviewed merchant hostnames allowed for product-level affiliate redirects.
   * Required when a provider feed exposes only its own tracking endpoint rather
   * than the advertiser's public website.
   */
  @Prop({ type: [String], required: false })
  merchant_domains?: string[];

  /**
   * #3054: the Shop now page, an admin-set page on the offer's reviewed
   * merchant domains. Checked on save by checkShopNowUrl (shop-now-url.ts).
   * Never written by a partner sync (AFFILIATE_SYNC_FORBIDDEN_FIELDS). The mint
   * re-checks it at every mint and reads it only behind SHOP_NOW_PAGE_MINT_ENABLED.
   * Absent or null keeps the network default.
   */
  @Prop({ type: String, required: false })
  shop_now_url?: string | null;

  /** Whether upstream affiliate network supports product-level deep linking. */
  @Prop({ type: Boolean, required: false })
  allows_deep_linking?: boolean;

  @Prop({ default: 0 })
  is_require_approval: number;

  @Prop()
  currency: string;

  /**
   * #5438: the currency the Max cap and upsize Max cap were typed in, THB or
   * USD (`adminV2ProgramCapCurrency`), recorded by the partner sync guard
   * (cap-currency-guard.ts) once a sync keeps or moves a capped program's
   * currency between THB and another. Absent or null: the caps are in
   * `adminV2MaxCapCurrency(currency)`, as before. Cleared when the program
   * has no cap left. Declared because the schema is strict. No index.
   */
  @Prop({ type: String, required: false })
  cap_currency?: 'THB' | 'USD' | null;

  @Prop()
  logo: string;

  /** Exact durable owner proof for admin-uploaded logo aliases. */
  @Prop({ type: CategoryMediaAssetSchema, required: false })
  logo_asset?: CategoryMediaAsset;

  @Prop()
  lookup_value: string;

  @Prop()
  validation_terms: number;

  @Prop()
  payment_terms: number;

  /**
   * Cashback tracking-period config (customer "Tracking/Confirm within N day"
   * strip). Resolution lives in tracking-period.util.ts — these raw fields never
   * reach public payloads.
   *
   * LEGACY SHARED SWITCH. Superseded by the per-window `tracking_mode` /
   * `confirm_mode` below, and kept because every offer written before the split
   * carries it: each per-window mode falls back to this value when absent, so
   * those documents keep resolving exactly as their single switch said. Do not
   * remove it without backfilling the two fields first.
   */
  @Prop({ type: String, enum: ['auto', 'manual'], default: 'auto' })
  tracking_period_mode: 'auto' | 'manual';

  /**
   * Per-window modes. `auto` mirrors that window's partner field
   * (tracking <- validation_terms, confirm <- payment_terms); `manual` uses the
   * admin-entered day count below. Independent, so one window can be pinned by
   * hand while the other keeps following the feed.
   *
   * Intentionally NO schema default: an absent value means "inherit the legacy
   * shared switch". Defaulting them to 'auto' here would silently flip every
   * existing manual-mode offer to auto on its next write.
   */
  @Prop({ type: String, enum: ['auto', 'manual'], required: false })
  tracking_mode?: 'auto' | 'manual';

  @Prop({ type: String, enum: ['auto', 'manual'], required: false })
  confirm_mode?: 'auto' | 'manual';

  @Prop()
  tracking_days?: number;

  @Prop()
  confirm_days?: number;

  /**
   * Step-strip flow: 'three_step' (Purchase → Tracking → Confirm) or
   * 'two_step' (Purchase → combined "Tracking and confirm"). Subtitles are
   * the editable per-step captions; blank falls back to the defaults in
   * tracking-period.util.ts.
   */
  @Prop({
    type: String,
    enum: ['three_step', 'two_step'],
    default: 'three_step',
  })
  flow_type: 'three_step' | 'two_step';

  @Prop()
  tracking_subtitle?: string;

  @Prop()
  confirm_subtitle?: string;

  @Prop()
  datetime_updated: Date;

  @Prop()
  datetime_created: Date;

  @Prop({ default: false })
  marketplace_store_offer: boolean;

  @Prop()
  categories: string;

  /** Canonical NFKC identity for exact legacy category-reference scans. */
  @Prop({ type: String, required: false })
  categories_normalized?: string | null;

  @Prop()
  countries: string;

  /**
   * ISO-2 tokens derived from `countries` (M2, SEA expansion) — multikey
   * equality replacement for the `$regex` country filter, which the
   * `brand_country_lookup` equality index cannot serve and which turns the
   * hot browse path into a collection scan as the catalog multiplies.
   * `GLOBAL`/`INTERNATIONAL` markers survive as their own tokens. Dual-
   * written by every `countries` writer; backfilled by
   * `backfill-offer-countries-thailand.ts`. Reads switch to
   * `{ countries_iso: { $in: [...] } }` only after the production backfill
   * is verified (expand → backfill → switch).
   */
  @Prop({ type: [String], required: false })
  countries_iso?: string[];

  @Prop()
  commissions: { [key: string]: string }[];

  @Prop()
  special_commissions: any[]; // Adjust type if specific structure is known

  @Prop()
  tracking_link: string;

  /**
   * Explicit provider identity for an admin-created tracking link. Manual
   * catalogue ids are synthetic and must never be accepted as Involve ids.
   * Both fields are required by the manual activation path and are configured
   * only after the affiliate dashboard/link owner is verified.
   */
  @Prop({ required: false, type: Number })
  provider_offer_id?: number;

  @Prop({ required: false, type: Number })
  provider_merchant_id?: number;

  /**
   * Durable reservation on the Involve provider row. Catalogue sync must keep
   * this row disabled while its tuple is owned by a manual financial policy.
   */
  @Prop({ required: false, type: Number })
  manual_policy_reserved_by_offer_id?: number;

  @Prop()
  commission_tracking: string;

  @Prop()
  tracking_type: string;

  @Prop()
  directory_page: string;

  @Prop()
  logo_desktop: string;

  @Prop()
  logo_mobile: string;

  @Prop()
  offer_name_display: string;

  /** Optional hex brand color (e.g. #EE4D2D) for coupon cards (#3397). */
  @Prop({ type: String, required: false })
  brand_color?: string;

  @Prop()
  banner: string;

  /** Exact durable owner proof for admin-uploaded banner aliases. */
  @Prop({ type: CategoryMediaAssetSchema, required: false })
  banner_asset?: CategoryMediaAsset;

  @Prop()
  logo_circle: string;

  @Prop()
  disabled: boolean;

  @Prop()
  commission_store: number;

  /**
   * #4969 (BE-26 fee): the program's GoGoCash fee mode, saved with the admin
   * Cashback save. `auto`: the admin typed the partner's rate and members get
   * it after Fee Structure's fee. `manual`: members get exactly the rate the
   * admin typed (`commission_store`); with PROGRAM_MANUAL_FEE_ENABLED=1 no
   * partner resync writes it, and a resync whose new partner rate puts it
   * above the member-rate limit is flagged (`program-fee-mode.ts`).
   * Intentionally NO default: absent means `auto`, so no stored program
   * changes until an admin saves a mode. It never changes a payout.
   */
  @Prop({ type: String, enum: ['auto', 'manual'], required: false })
  fee_mode?: 'auto' | 'manual';

  /**
   * Admin-entered customer-facing competitor nets for GoGoCompare.
   * Compare-only — never projected on public GET /offer list or detail.
   */
  @Prop({ type: [OfferCompetitorRateSchema], required: false, default: [] })
  competitor_rates?: OfferCompetitorRate[];

  @Prop()
  max_cap: number;

  @Prop()
  banner_mobile: string;

  @Prop()
  type: string; // old / new

  @Prop()
  extra_store: boolean;

  @Prop()
  extra_store_sort: number;

  @Prop({ default: 1 })
  extra_point: number;

  @Prop()
  product_type: { [key: string]: string }[];

  /**
   * When true, admin treats this offer as covering all product lines (single
   * commission). When false, `product_type` rows are the source of truth for
   * the Cashback Management table. Optional for legacy documents.
   */
  @Prop({ required: false })
  all_product_types?: boolean;

  /** Upsize event window (YYYY-MM-DD); null/absent = open-ended on that side. */
  @Prop({ required: false, type: String, default: null })
  upsize_start_date?: string | null;

  @Prop({ required: false, type: String, default: null })
  upsize_end_date?: string | null;

  /** Optional HH:MM bounds for the upsize window. */
  @Prop({ required: false, type: String, default: null })
  upsize_start_time?: string | null;

  @Prop({ required: false, type: String, default: null })
  upsize_end_time?: string | null;

  /** All-product upsize headline commission (net, after platform fee). */
  @Prop({ required: false, type: Number, default: null })
  upsize_special_commission?: number | null;

  /**
   * #4365: its currency is not stored. The payout counts a THB purchase in
   * THB and converts any other to USD at ingest, so the cap is THB on a THB
   * program and USD on any other: `adminV2UpsizeMaxCapCurrencyOf` reads it
   * from `currency`, so a resync that changes `currency` moves it too.
   */
  @Prop({ required: false, type: Number, default: null })
  upsize_max_cap?: number | null;

  /**
   * #5438 slice 3: the partner currency a partner sync kept this capped
   * program out of (`settleCapCurrency`, cap-currency-guard.ts): the
   * partner's code, the program's own code it kept (both `''` when blank),
   * and when it was first kept. Written by the sync only; cleared when the
   * program takes the partner's currency or the partner sends one its caps
   * count the same way again, and by the program page's one-step accept
   * (`PATCH /admin/offer/:id/partner-currency`). Declared because the
   * schema is strict. No index.
   */
  @Prop({ required: false, type: Object })
  partner_currency_held?: { currency: string; kept: string; since: Date };

  /**
   * When true, upsize uses `upsize_special_commission` for all products.
   * When false, `upsize_product_types` rows drive the promo list.
   */
  @Prop({ required: false })
  upsize_all_product_types?: boolean;

  /** Per-product upsize cashback rows (same shape as `product_type`). */
  @Prop({ type: Array, required: false })
  upsize_product_types?: { [key: string]: string }[];

  /**
   * Affiliate network of origin. `'involve'` default keeps every pre-existing
   * document valid without a backfill migration.
   */
  // 'accesstrade' / 'impact' added ahead of (or with) their providers so sync
  // can write offers without a second schema migration; existing documents
  // keep the 'involve' default and stay valid. Impact mint/postback stay gated
  // until ≥1 Active Impact contract — see knowledge/cashback/impact-source.md.
  @Prop({
    type: String,
    default: 'involve',
    enum: ['involve', 'optimise', 'manual', 'accesstrade', 'impact'],
  })
  source: OfferSource;

  /** Manual URLs never become a provider binding without explicit verification. */
  @Prop({ type: String, required: false, enum: ['manual', 'managed'] })
  sync_mode?: OfferSyncMode;

  /** Source-scoped external identity, distinct from the stable Offer id. */
  @Prop({ type: String, required: false, trim: true })
  provider_external_id?: string;

  /** Provider copy is private discovery metadata, never customer presentation. */
  @Prop({ type: String, required: false, trim: true, maxlength: 300 })
  partner_display_name?: string;

  @Prop({ type: String, required: false, trim: true, maxlength: 4000 })
  partner_description?: string;

  @Prop({
    type: String,
    required: false,
    enum: ['unknown', 'available', 'unavailable'],
    default: 'unknown',
  })
  partner_availability?: PartnerAvailability;

  @Prop({ type: Date, required: false })
  partner_last_synced_at?: Date;

  @Prop({
    type: String,
    required: false,
    enum: ['never', 'succeeded', 'failed'],
    default: 'never',
  })
  partner_last_sync_state?: PartnerSyncState;

  @Prop({ type: String, required: false, maxlength: 1000 })
  partner_last_sync_error?: string | null;

  /**
   * #3112 S1: who hid this programme, when and why. Every hide writes all
   * five fields in the same update that sets `partner_availability` to
   * `unavailable`, and only when the row was not already hidden, so they
   * describe the hide that is in force. They mean something only while the
   * row is `unavailable`; the #3112 S2 auto-return clears them. History lives
   * in `admin_activity_events` (`catalogue.brand_hidden` / `_returned`).
   */
  @Prop({ type: String, required: false, enum: [...PARTNER_HIDDEN_REASONS] })
  partner_hidden_reason?: PartnerHiddenReason | null;

  @Prop({ type: Date, required: false })
  partner_hidden_at?: Date | null;

  @Prop({ type: String, required: false, enum: ['admin', 'system'] })
  partner_hidden_by_type?: 'admin' | 'system' | null;

  @Prop({ type: String, required: false, maxlength: 128 })
  partner_hidden_by_id?: string | null;

  @Prop({ type: String, required: false, maxlength: 320 })
  partner_hidden_by_label?: string | null;

  /**
   * #4108 N1: whether the row was customer-live (`ACTIVE_OFFER_FILTER`) just
   * before its automatic hide. Every automatic hide writes it with the fields
   * above, and the un-hide clears it. The auto-return tolerates a missing rules
   * record and an unanswered cashback question only when this is `true`.
   */
  @Prop({ type: Boolean, required: false })
  partner_hidden_was_live?: boolean;

  @Prop({
    type: String,
    required: false,
    enum: ['merchant', 'paused_interstitial', 'identity_remap', 'unknown'],
  })
  tracking_hop_class?:
    'merchant' | 'paused_interstitial' | 'identity_remap' | 'unknown';

  @Prop({ type: Date, required: false })
  tracking_hop_probed_at?: Date;

  @Prop({ type: Number, required: false })
  tracking_hop_status?: number;

  @Prop({ type: String, required: false, maxlength: 253 })
  tracking_hop_host?: string | null;

  @Prop({ type: String, required: false, maxlength: 200 })
  tracking_hop_error?: string | null;

  @Prop({ type: Number, required: false })
  tracking_hop_remap_previous_offer_id?: number | null;

  @Prop({ type: Number, required: false })
  tracking_hop_remap_next_offer_id?: number | null;

  @Prop({ type: Date, required: false })
  tracking_relinked_at?: Date;

  @Prop({ type: Number, required: false })
  tracking_relink_from_offer_id?: number | null;

  @Prop({ type: Number, required: false })
  tracking_relink_to_offer_id?: number | null;

  @Prop({ type: String, required: false, enum: ['admin', 'system'] })
  tracking_liveness_applied_by_type?: 'admin' | 'system';

  @Prop({ type: String, required: false, maxlength: 128 })
  tracking_liveness_applied_by_id?: string;

  @Prop({ type: String, required: false, maxlength: 320 })
  tracking_liveness_applied_by_label?: string;

  @Prop({ type: Date, required: false })
  tracking_liveness_applied_at?: Date;

  @Prop({ type: String, required: false, maxlength: 500 })
  tracking_liveness_unhide_override_reason?: string | null;

  @Prop({ type: Boolean, required: false })
  tracking_liveness_skip_auto_hide?: boolean;

  /**
   * #2874 / #3118 — `false` when the partner does not allow cashback on this
   * programme (e.g. Involve 5030 Shopee TH KOL: Social Media only). Absent or
   * `true` means allowed. `ACTIVE_OFFER_FILTER`, the customer catalogue rule
   * and the Involve mint lookups exclude `false`, independently of the Live
   * switch. #3112 — `null` means nobody has answered "Partner allows cashback"
   * yet: new partner-sync rows are born null (and pending_review + switched
   * off). Serving treats `null` like absent (allowed); only the admin approve
   * and switch-on writes refuse until it is answered Yes or No. See
   * `offer/cashback-allowed.ts`.
   */
  @Prop({ type: Boolean, required: false })
  cashback_allowed?: boolean | null;

  /**
   * #2162 — consecutive Involve mint failures for this brand. Reaches the
   * circuit threshold in `brand-mint-circuit.ts`, then mint refuses until a
   * success or the half-open cooldown. Absent on legacy rows (= 0).
   */
  @Prop({ type: Number, required: false })
  consecutive_mint_failures?: number;

  @Prop({ type: Date, required: false })
  mint_circuit_last_failure_at?: Date | null;

  @Prop({ type: Date, required: false })
  mint_circuit_updated_at?: Date | null;

  /**
   * Affiliate network this brand line belongs to (`involve_asia`, `optimise`,
   * `accesstrade`). Distinct from `source`, which records where the row was
   * imported from — they usually agree, but an offer can be re-homed to a
   * different network without rewriting its import provenance.
   *
   * Absent on legacy rows; the admin falls back to deriving it from `source`
   * (#517/#518). Previously the admin submitted this key and nothing persisted
   * it, so `forbidNonWhitelisted` rejected the whole partner-info save (#516).
   */
  @Prop({ required: false, type: String, default: null })
  affiliate_network_id?: string | null;

  /**
   * Selected advertiser line within the network (e.g. `shopee_cps` vs
   * `shopee_cps_new`), emitted as `store=` on the generated app deeplink.
   * `global` / absent means no specific line.
   */
  @Prop({ required: false, type: String, default: null })
  deeplink_store_id?: string | null;

  /**
   * Admin curation state. `'approved'` default preserves visibility of every
   * legacy Involve offer after this schema change — no migration needed.
   * Optimise sync writes `'pending_review'` on newly-seen offers.
   */
  @Prop({
    type: String,
    default: 'approved',
    enum: ['pending_review', 'approved', 'rejected'],
  })
  status: OfferStatus;

  /** Admin user id of the last reviewer (approve/reject). */
  @Prop()
  reviewed_by?: string;

  /** Timestamp of the last review action. */
  @Prop()
  reviewed_at?: Date;

  /** Reason provided when rejecting; cleared on approve. */
  @Prop()
  rejection_reason?: string;

  /**
   * When this offer was included in an ops "awaiting review" alert.
   *
   * Absent means "not yet announced". The catalogue sync upserts with
   * `$setOnInsert: { status }` and discards which rows were genuinely inserted,
   * so there is no return value to alert from; a post-sync sweep for
   * `{ status: 'pending_review', ops_alerted_at: { $exists: false } }` recovers
   * that set instead. Stamped only after the alert is actually sent, which makes
   * a run that dies between insert and send self-healing on the next pass.
   *
   * Backfill `scripts/backfill-offer-ops-alerted.ts` BEFORE enabling the sweep,
   * or the first alert announces the entire pre-existing backlog.
   */
  @Prop({ type: Date, required: false })
  ops_alerted_at?: Date;

  /**
   * FK to the parent `brands` collection. Multiple offers (one per country variant)
   * point at the same brand id; the customer-app visibility filter and the admin
   * grouped table both rely on this for clean per-brand grouping.
   *
   * Optional during the migration window — legacy rows without `brand_id` keep
   * working via the customer-side dedupe heuristic (`merchant_id` then `lookup_value` stem).
   * The migration script `scripts/migrate-brands.ts` backfills this field.
   */
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'Brand' })
  brand_id?: Types.ObjectId;

  /**
   * Whether this brand is visible to customers in every country regardless of variant.
   * Denormalized from the parent `Brand.is_global` for fast filtering at the offer-list
   * query path (avoids a join on the hottest customer-facing endpoint). Kept in sync
   * by `BrandService.update`.
   */
  @Prop({ default: false })
  is_global: boolean;

  /**
   * #503 — whether this brand is a PLATFORM (e.g. Shopee/Lazada/TikTok Shop) that
   * owns shops/products, vs a single brand. Drives the customer brand-detail
   * suggestion rail (platform → "Explore more Shops"; single → "Explore more
   * brands"). Admin-set; absent on legacy rows → false.
   */
  @Prop({ default: false })
  is_platform: boolean;

  /**
   * Fallback country variant for global brands. Same denormalization rationale as
   * `is_global` — kept in sync by `BrandService.update`.
   */
  @Prop()
  default_country?: string;

  /** Category whose authored policy seeds T&C when custom_terms is empty. */
  @Prop()
  policy_category_id?: string;

  /** Merchant-specific terms shown on the shop detail page. */
  @Prop()
  custom_terms?: string;

  /** Optional note surfaced to end users on the shop detail page. */
  @Prop()
  note_to_user?: string;

  /** GoGoCash app tracking link (Commission Management / Create Brand). */
  @Prop()
  app_deeplink?: string;

  /** Admin-controlled offer card / listing tags (merchandising). */
  @Prop({ type: Object })
  offer_display_tags?: {
    brand_category_enabled: boolean;
    brand_category_label: string;
    extra_cashback_tag: boolean;
    grab_coupon_tag: boolean;
    expire_in_days_enabled: boolean;
    expire_in_days: number | null;
  };
}

export const OfferSchema = SchemaFactory.createForClass(Offer);

/**
 * Unique per (source, offer_id). Replaces the former single-field unique index on
 * `offer_id`, which would reject Optimise campaigns that happen to share a numeric
 * id with an Involve offer. Run-time migration is a sub-second re-index on the
 * current collection size.
 */
OfferSchema.index({ source: 1, offer_id: 1 }, { unique: true });
/**
 * Serves the conversion → offer `$lookup`, which matches
 * `$eq: ['$offer_id', '$$oid']` with `source` wrapped in `$ifNull` — so the
 * compound above can't. Explicitly named: OfferService drops any index called
 * `offer_id_1` on boot (the retired unique index).
 */
OfferSchema.index({ offer_id: 1 }, { name: 'offer_lookup_offer_id_v1' });

/** Fast lookups for admin Pending tab and customer-app visibility filter. */
OfferSchema.index({ status: 1 });
/**
 * Exact predicate of the post-sync ops-alert sweep
 * (`{ status: 'pending_review', ops_alerted_at: { $exists: false } }`). Without
 * it the sweep collscans the offer catalogue on every cron pass.
 */
OfferSchema.index({ status: 1, ops_alerted_at: 1 });
/** Newest-first pending list, used by the admin notification inbox. */
OfferSchema.index({ status: 1, createdAt: -1 });
OfferSchema.index({ source: 1, status: 1 });
OfferSchema.index(
  { source: 1, provider_external_id: 1 },
  {
    name: 'offer_source_provider_external_identity_unique',
    unique: true,
    partialFilterExpression: {
      provider_external_id: { $type: 'string' },
    },
  },
);
OfferSchema.index(
  { extra_point: -1, offer_name: 1, _id: 1 },
  { name: 'quest_legacy_catalog_order' },
);
OfferSchema.index({ policy_category_id: 1 });
OfferSchema.index({ categories_normalized: 1 });

/**
 * #1093 — the Missing Conversions claim form lists EVERY brand (live or not) in
 * name order, unpaginated. Without this the sort is a blocking in-memory sort of
 * the whole collection against Mongo's 32MB limit.
 */
OfferSchema.index(
  { offer_name_display: 1, offer_name: 1 },
  { name: 'claim_brand_options_order' },
);

/** Brand-grouping queries: list every variant of a brand, or filter by brand+country. */
OfferSchema.index({ brand_id: 1 });
OfferSchema.index(
  { brand_id: 1, countries: 1 },
  { name: 'brand_country_lookup' },
);
/** M2 — multikey ISO-2 country tokens; serves the post-backfill $in filter. */
OfferSchema.index({ countries_iso: 1 }, { name: 'countries_iso_multikey' });
/**
 * #2186 — the second arm of the country eligibility `$or`
 * (`globalOrCountryIsoClause`). Without it the worldwide arm is a COLLSCAN on
 * every country-filtered browse, which is what would make the expand phase a
 * latency regression instead of a no-op.
 */
OfferSchema.index({ is_global: 1 }, { name: 'is_global_flag' });
OfferSchema.index(
  { tracking_hop_class: 1, tracking_hop_probed_at: -1 },
  { name: 'tracking_hop_class_probed' },
);
