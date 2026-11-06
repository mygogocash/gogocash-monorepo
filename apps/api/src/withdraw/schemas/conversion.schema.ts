import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Schema as MongooseSchema, Types } from 'mongoose';

export type ConversionDocument = HydratedDocument<Conversion>;

// Provider identity changes require a controlled backfill/index swap. Never
// let application bootstrap race that migration via Mongoose auto-indexing.
@Schema({ timestamps: true, autoIndex: false })
export class Conversion {
  // Core IDs
  @Prop({ required: true, index: true })
  conversion_id: number;

  /** Provider-stable string form used with source + account as the identity. */
  @Prop({ type: String, required: false })
  provider_conversion_id?: string;

  /** Provider/publisher account namespace; legacy Involve rows use default. */
  @Prop({ type: String, required: false, default: 'default' })
  provider_account?: string;

  @Prop({ required: true, index: true })
  offer_id: number;

  /**
   * GoGoCash catalogue identity whose customer-facing financial policy applies
   * to this conversion. Manual offers keep the provider identity above for
   * reconciliation while these fields pin their curated `max_cap`.
   */
  @Prop({ type: Number, required: false })
  catalog_offer_id?: number;

  @Prop({ type: String, required: false, enum: ['manual'] })
  catalog_offer_source?: 'manual';

  /** Write-once financial policy disclosed when the manual click was issued. */
  @Prop({ type: Number, required: false, min: 0 })
  catalog_max_cap?: number;

  @Prop({
    type: String,
    required: false,
    uppercase: true,
    minlength: 3,
    maxlength: 8,
  })
  catalog_currency?: string;

  @Prop({ type: Number, required: false, min: 1 })
  catalog_policy_version?: number;

  @Prop({ required: true })
  offer_name: string;

  /**
   * #1890 — denormalised launch market (`TH | VN | PH | LA`), copied from
   * `user.market` at ingest.
   *
   * Denormalised for the same reason as `withdraws.market`: the value is
   * immutable per row and the admin ledger is an aggregation that would
   * otherwise need a `$lookup` into `users` before it could even `$match`.
   *
   * Optional with NO default on purpose — an unattributed conversion (no
   * `user_id` yet) genuinely has no market, and a default would assert TH for
   * rows that are simply unlinked. The read side folds missing into TH
   * (`marketListFilterMatch`).
   */
  @Prop({ required: false, type: String, uppercase: true, trim: true })
  market?: string;

  @Prop({ required: true, index: true })
  merchant_id: number;

  /**
   * Affiliate network of origin. `'involve'` default keeps every pre-existing
   * conversion valid without a backfill migration — the source-scoped balance
   * joins read a missing field as 'involve', so legacy money math is unchanged.
   * Optimise and AccessTrade rows store a numeric `conversion_id` derived from
   * the network's own order id (`networkConversionId`, #3110): 52 bits of
   * SHA-256 in a range no Involve, reward, synthetic or admin id uses. Rows
   * stored before #3110 keep the 31-bit id they were saved under, and
   * `provider_conversion_id` keeps the network's own id.
   */
  @Prop({
    default: 'involve',
    enum: ['involve', 'optimise', 'accesstrade', 'impact'],
  })
  source: string;

  /**
   * Optional network sub-account / publisher id this conversion was attributed
   * to (Optimise & Accesstrade support multiple accounts per network). No
   * default: absent for legacy Involve rows, set only by the new-network sync.
   */
  @Prop({ required: false })
  network_account?: string;

  // Affiliate subs
  @Prop({ required: false })
  aff_sub1: string; // "user_id:68bf99fed9667685c1637607"

  @Prop({ required: false })
  aff_sub2: string;

  @Prop({ required: false })
  aff_sub3: string;

  @Prop({ required: false })
  aff_sub4: string;

  @Prop({ required: false })
  aff_sub5: string;

  // #3109 — the tap this order came from (its `aff_sub3=t_<id>`), copied at
  // ingest so the chain survives the tap record's expiry. Tracing only: never
  // an attribution, hold or payout input. Ids, time, partner, flow and app
  // build; never a link.
  @Prop({ type: Types.ObjectId, required: false })
  tap_id?: Types.ObjectId;

  @Prop({ type: Date, required: false })
  tap_occurred_at?: Date;

  @Prop({ type: String, required: false })
  tap_partner?: string;

  @Prop({ type: String, required: false })
  tap_flow?: string;

  @Prop({ type: String, required: false })
  tap_client_platform?: string;

  @Prop({ type: String, required: false })
  tap_client_version?: string;

  // Parsed user reference (recommended)
  @Prop({ type: Types.ObjectId, required: false, index: true })
  user_id?: Types.ObjectId;

  /**
   * #4336 review round 1 money M3: the account whose tag or click made this
   * order, when a member merge moved it (or ingest forwarded it) to the kept
   * account. Written only by `mergedConversionAttribution`; read by the
   * inviter bonus (`referralFriendOf`), so a merge pays or takes back no
   * referral bonus. Declared because the schema is strict.
   */
  @Prop({ type: MongooseSchema.Types.ObjectId, required: false })
  merged_from_user_id?: Types.ObjectId;

  /** Verified click receipt linkage used to establish catalogue attribution. */
  @Prop({ type: String, required: false })
  attribution_source?: string;

  @Prop({ type: Types.ObjectId, required: false })
  activation_event_id?: Types.ObjectId;

  // Advertiser subs (Shopee)
  @Prop({ required: false })
  adv_sub1: string;

  @Prop({ required: false })
  adv_sub2: string;

  @Prop({ required: false })
  adv_sub3: string;

  @Prop({ required: false })
  adv_sub4: string;

  @Prop({ required: false })
  adv_sub5: string;

  /**
   * #3132: every order-number key this partner row names, upper case, from the
   * key builder the compensation hold and claim-attach share
   * (`orderNumberKeysOf`, admin/rewards/compensation-order.ts). The admin
   * universal search finds an order by number through it. Ours: set by the
   * ingest on every write (an empty list when the row names no order) and on
   * older rows by `backfill:conversion-order-number-keys`; no feed may set it.
   * Absent means not keyed yet. `default: undefined`, so Mongoose stamps no
   * `[]` on a row it did not key.
   */
  @Prop({ type: [String], required: false, default: undefined })
  order_number_keys?: string[];

  /*
   * #2835 — Shopee's own shop on an Involve Shopee TH order, read from
   * `adv_sub5` (`<shop id> | <shop type> | <attribution>`) by
   * `stampProviderShop` and the `backfill:provider-shop` script. Written once
   * (only while the shop id is absent or null) and never changed or cleared;
   * a feed cannot set them. Bookkeeping: no status, hold, payout, rate or
   * withdrawal path reads them; the admin Shops page counts orders per shop.
   * No index.
   */

  /** Shopee's shop id, digits only, e.g. `123456789`. */
  @Prop({ type: String, required: false })
  provider_shop_id?: string;

  /** Shopee's shop type word, e.g. `PREFERRED_CB`. */
  @Prop({ type: String, required: false })
  provider_shop_type?: string;

  /**
   * True for `ORDERED_IN_SAME_SHOP`, false for `ORDERED_IN_DIFFERENT_SHOP`,
   * absent for any other word.
   */
  @Prop({ type: Boolean, required: false })
  provider_same_shop?: boolean;

  // Status & time
  @Prop({ required: true, index: true })
  conversion_status: string; // approved | pending | rejected | paid

  /**
   * #3484: the partner's own status word, trimmed and lower-cased, as it arrived
   * BEFORE the paid -> approved fold, so `paid` survives in a row whose
   * `conversion_status` reads `approved`. It is the LAST word the ingest
   * accepted, not the latest: an out-of-order `approved` can follow `paid` and
   * replace it. The paid signal is `partner_paid_at`, which never moves. Written
   * by ingest only; a feed cannot set it. Declared because the schema is strict:
   * without a @Prop the write is dropped silently. No index.
   */
  @Prop({ type: String, required: false })
  partner_status?: string;

  /**
   * #3484: when an Involve partner word first read `paid`. Set once by a guarded
   * write (only while absent or null), so a later read never clears or moves it.
   * Read through `isPartnerPaidConversion`. No index.
   */
  @Prop({ type: Date, required: false })
  partner_paid_at?: Date;

  /**
   * #3107 D3: when a partner ingest first moved this row into approved (or paid).
   * Set once by a guarded write (only while absent or null) after a lifecycle
   * write that changed the status into approved, never on a duplicate notice. A
   * v2 write names its prior status only once the row's lifecycle is initialized,
   * so a write that names none stamps only a row this ingest first stored. A row
   * with no stamp is judged by its purchase time instead. Written by ingest only;
   * a feed cannot set it. Read through `isConfirmedConversion`. No index.
   */
  @Prop({ type: Date, required: false })
  partner_approved_at?: Date;

  /**
   * #3107 D3-B: when the open take-back line for a partner reversal after
   * Confirmed was written (`applyPartnerReversal`); removed when the partner
   * confirms the order again and the restore line is written. The order keeps
   * its status and amounts. Written by ingest only; a feed cannot set it. No
   * index.
   */
  @Prop({ type: Date, required: false })
  partner_reversal_open_at?: Date;

  /**
   * #3107 D3-B: take-back lines written for this order so far; never goes
   * down. Numbers the lines' idempotency keys. Written by ingest only.
   */
  @Prop({ type: Number, required: false, min: 1 })
  partner_reversal_count?: number;

  @Prop({ required: true, index: true })
  datetime_conversion: Date;

  /**
   * #2845 — upsize Max cap decision, written ONCE at first ingest while
   * UPSIZE_MAX_CAP_ENFORCE_FROM is set (`stampUpsizeMaxCapSnapshot`). True
   * means the purchase fell inside the offer's upsize window and is capped at
   * `upsize_max_cap_snapshot`; false means it did not. Absent (rows ingested
   * before the snapshot existed) falls back to the live offer. Later edits to
   * the offer's upsize fields never change a row that has it.
   */
  @Prop({ type: Boolean, required: false })
  upsize_window_matched?: boolean;

  @Prop({ type: Number, required: false })
  upsize_max_cap_snapshot?: number;

  @Prop({ type: Date, required: false })
  upsize_snapshot_at?: Date;

  /*
   * #3106 — the brand terms in force when this purchase was first stored,
   * written ONCE by `stampPurchaseTermsSnapshot` and never changed, so a later
   * Fee Structure or Max cap edit cannot re-price it. The wallet, the
   * withdrawal gate and the referral bonus pay a purchase that has them on
   * these terms, cut to 2 decimals. A purchase stored before #3106 has none
   * and keeps the live terms, uncut, exactly as before.
   */

  /** Fee Structure `system` % GoGoCash kept on this purchase. */
  @Prop({ type: Number, required: false })
  terms_fee_percent?: number;

  /**
   * The Max cap this purchase was paid under. Absent when it had no cap
   * (bought before the cap was shown). A cap of 0 or below is Off (#2837 / D1):
   * it pays the global safety limit, or 0 when that limit is not readable.
   */
  @Prop({ type: Number, required: false })
  terms_max_cap?: number;

  /** The member-facing cashback rate (%) shown for the offer, when known. */
  @Prop({ type: Number, required: false })
  terms_member_rate?: number;

  @Prop({ type: Date, required: false })
  terms_snapshot_at?: Date;

  /*
   * #3106 — the member cashback locked when this order became Confirmed (the
   * #3107 rule, `isConfirmedConversion`), written ONCE by
   * `lockConfirmedCashback` while CASHBACK_LOCK_ENABLED is `1` and never
   * changed. While the switch is on the wallet, the withdrawal gate, the
   * referral friend net and the missing-order claim panel pay
   * `locked_cashback`; `payout` keeps the partner's latest amount, so a later
   * partner change is recorded but no longer re-prices the order. Written by
   * ingest only; a feed cannot set them. No index.
   */

  /** The member cashback, cut to 2 decimals (`purchaseTermsNet`). */
  @Prop({ type: Number, required: false })
  locked_cashback?: number;

  /** The partner payout the locked cashback was worked out from. */
  @Prop({ type: Number, required: false })
  locked_payout?: number;

  @Prop({ type: Date, required: false })
  locked_at?: Date;

  @Prop({ required: false })
  affiliate_remarks: string;

  /**
   * #3131 — why the store turned the order down, as one of
   * `CONVERSION_REJECTION_REASON_TYPES` (src/common/conversion-rejection-reason.ts).
   * Set at ingest on rejected orders only, by RejectionReasonService; a feed
   * can never set it. Bookkeeping: no status, amount or payout reads it. The
   * partner's own note stays in `affiliate_remarks` (admin only).
   */
  @Prop({ type: String, required: false })
  rejection_reason_type?: string;

  // Financial
  @Prop({ required: true, default: 'THB' })
  currency: string;

  @Prop({ type: Number, required: true })
  sale_amount: number;

  @Prop({ type: Number, required: true })
  payout: number;

  @Prop({ type: Number, required: false, default: 0 })
  base_payout: number;

  @Prop({ type: Number, required: false, default: 0 })
  bonus_payout: number;

  // ── Ingest FX audit (M0.2, SEA expansion) ──
  // Present only on conversions that arrived in a non-ledger currency
  // (VND, PHP, ...) and were converted to USD at ingest. `ingest_fx_rate`
  // is pinned at first ingest and reused on every re-pull so credited
  // amounts never drift with the market — see
  // `involve/conversion-currency-normalization.ts`.
  @Prop({ type: String, required: false })
  original_currency?: string;

  @Prop({ type: Number, required: false })
  original_sale_amount?: number;

  @Prop({ type: Number, required: false })
  original_payout?: number;

  @Prop({ type: Number, required: false })
  original_base_payout?: number;

  @Prop({ type: Number, required: false })
  original_bonus_payout?: number;

  @Prop({ type: Number, required: false })
  ingest_fx_rate?: number;

  @Prop({ type: Date, required: false })
  ingest_fx_at?: Date;

  /**
   * #3097 — true while a partner order in a non-ledger currency is stored in
   * its original currency and amounts because no USD rate was available at
   * ingest. Such a row is never `approved` and is flagged. The write that
   * later pins `ingest_fx_rate` and rewrites the amounts in USD sets it false.
   * Not indexed: nothing queries by it yet.
   */
  @Prop({ type: Boolean, required: false })
  ingest_fx_pending?: boolean;

  /**
   * #3097 — which table priced `ingest_fx_rate`, written in the same write as
   * a fresh rate and never on a re-pull at the pinned rate (see
   * `involve/conversion-currency-normalization.ts`). The provider string is
   * the one `fx_rate_snapshots.source` stores: the Bank of Thailand daily
   * average or exchangerate-api.com. Null when the pricing call did not say.
   * Absent on every row priced before this field; never back-filled.
   */
  @Prop({ type: String, required: false })
  ingest_fx_source?: string | null;

  /** #3097 — the Bank of Thailand day (YYYY-MM-DD) whose rate priced the row; null for any other provider. */
  @Prop({ type: String, required: false })
  ingest_fx_bot_day?: string | null;

  /**
   * #3097 — true when a last-good table priced the row because the live
   * fetch failed or was backing off (process memory past its ten-minute
   * window, or the stored snapshot); false for a live fetch.
   */
  @Prop({ type: Boolean, required: false })
  ingest_fx_last_good?: boolean | null;

  // Optional: keep original payload for audit/debug
  @Prop({ type: Object, required: false })
  raw: Record<string, any>;

  @Prop({ type: Boolean, required: false })
  add_point: boolean;

  @Prop({ type: Boolean, default: false })
  flagged: boolean;

  @Prop({ type: String, required: false })
  flag_reason: string;

  /**
   * #1714 — admin-authored note, additive and separate on purpose.
   * `flag_reason` is machine-owned forensic data (quarantine causes like
   * amount_out_of_range): it is equality-matched by
   * applyPostbackIntegrityQuarantine and hashed into the provisional score's
   * source payload, so admin free text must never overwrite it.
   */
  @Prop({ type: String, required: false })
  admin_flag_reason: string;

  /**
   * #5305: who set the flag now on the row. `system`: every hold the system
   * sets writes it beside `flagged` and `flag_reason` (`systemFlag`).
   * `admin`: an admin's Flag on a row that was not flagged. An admin's Flag on
   * a flagged row leaves it as it is, and Remove flag clears it. A row flagged
   * before #5305 has none; `flagSourceOf` reads that flag from `flag_reason`.
   * Declared because the schema is strict: without a @Prop the write is
   * dropped silently. No index.
   */
  @Prop({ type: String, required: false })
  flag_source?: string;

  /**
   * #5305: the `flagged` value the admin sent with `admin_flag_reason`, so a
   * note the flag has since moved past is not sent as the row's note
   * (`adminNoteIsCurrent`). Written only by the admin flag route.
   */
  @Prop({ type: Boolean, required: false })
  admin_flag_reason_flagged?: boolean;

  /**
   * #3108: the reviewed release receipt for a held conversion: when it was
   * released, by whom (the reviewer, or `authoritative_pull` for a SEC-9
   * confirmation) and the reason released. Written only by the release, by the
   * authoritative pull's confirmation, and once, for a release made before
   * receipts existed, by `backfill:hold-release-receipts` (#3108 item 2), from
   * that release's audit entry. Partner payloads never carry it,
   * because ingest strips it first, and every decision reads this top-level
   * field, never `raw`. Declared because the schema is strict: without a @Prop
   * the write is dropped silently. No index.
   */
  @Prop({ type: Object, required: false })
  hold_release?: { at: Date; by: string; reason: string };

  /**
   * #5218: the Keep record for a held conversion: when an admin kept it on
   * hold, who (their label) and their reason. Written by `recordQuarantineKeep`
   * once; after that only `recordQuarantineKeepNote` writes it, and only
   * `note_change` (the latest note, who and when) and `version` (the count of
   * note changes, compared and set), founder option B (#5218 round 3). Keep
   * and a note change move no money and no status. Partner payloads never carry it, because ingest
   * strips it first (`INTERNAL_ATTRIBUTION_FIELDS`), so a postback replay,
   * which replaces `raw`, keeps it. A row kept before #5218 has only the
   * stamp in `raw.hold_kept_*`, which still counts (hold-keep-record.ts).
   * Declared because the schema is strict: without a @Prop the write is
   * dropped silently. No index.
   */
  @Prop({ type: Object, required: false })
  hold_keep?: {
    at: Date;
    by: string;
    note: string;
    note_change?: { note: string; by: string; at: Date };
    version?: number;
  };

  /**
   * #3118 item 5: when the ingest first held this order because its programme
   * is marked "Partner allows cashback: No". Written once, by the ingest only:
   * partner payloads never carry it (ingest strips it first), and while it is
   * set and PROGRAMME_NO_CASHBACK_HOLD_ENABLED is on, every later write keeps
   * the hold until a reviewed release. Declared because the schema is strict:
   * without a @Prop the write is dropped silently. No index.
   */
  @Prop({ type: Date, required: false })
  programme_cashback_held_at?: Date;

  /**
   * #5438 slice 2: when the ingest first held this purchase because its
   * currency is not the one its program's caps were typed in. Written once,
   * by the ingest only (partner payloads never carry it), and while it is set
   * and PROGRAM_CAP_CURRENCY_GUARD_ENABLED is `1`, every later write keeps
   * the hold. Declared because the schema is strict. No index.
   */
  @Prop({ type: Date, required: false })
  cap_currency_held_at?: Date;

  /** Current immutable lifecycle high-water projection. */
  @Prop({ type: Number, required: false, min: 0, default: 0 })
  lifecycle_transition_version?: number;

  @Prop({ type: String, required: false })
  lifecycle_transition_id?: string;

  @Prop({ type: Date, required: false })
  lifecycle_occurred_at?: Date;

  @Prop({ type: String, required: false })
  lifecycle_ordering_key?: string;

  @Prop({ type: String, required: false })
  lifecycle_payload_hash?: string;

  /** Synthetic quest-payout conversions are never affiliate quest inputs. */
  @Prop({ type: Boolean, required: false, default: false })
  quest_synthetic_reward?: boolean;

  /** Stable command identity for a targeted admin reward grant. */
  @Prop({ type: String, required: false })
  reward_idempotency_key?: string;

  /** SHA-256 binding of the normalized reward economics and resolved user. */
  @Prop({ type: String, required: false })
  reward_idempotency_effect_hash?: string;

  /** Authenticated admin who owns the durable reward command key. */
  @Prop({ type: String, required: false })
  reward_idempotency_actor_id?: string;

  /**
   * Write-once SHA-256 binding of a manual conversion's exact economic effect.
   * The provider identity is only merchant + order; this second identity stops
   * a concurrent authoritative replay from changing the pending money facts.
   */
  @Prop({ type: String, required: false })
  admin_manual_effect_hash?: string;

  /** Legacy rank payout effect identity owned by the keyed scheduler. */
  @Prop({ type: String, required: false })
  quest_payout_key?: string;

  /**
   * Referral bonus payout identity. Present only on the synthetic conversion
   * that pays an inviter their share, and unique so a retried conversion event
   * credits that wallet exactly once.
   */
  @Prop({ type: String, required: false })
  referral_bonus_payout_key?: string;

  /**
   * The referred friend's purchase that earned this bonus.
   *
   * The bonus row's own `conversion_id` is a negative deterministic hash, which
   * exists to keep the credit idempotent and matches nothing anyone can look
   * up. This is the real, positive network conversion id, and it is what the
   * wallet shows as the row's only reference — a transaction id, never a person.
   *
   * Declared because the schema is strict: without a @Prop the write is dropped
   * silently and the field never reaches the database.
   */
  @Prop({ type: Number, required: false })
  referral_bonus_source_conversion_id?: number;

  /**
   * #3484 S2a: when a minted bonus was promoted to withdrawable by the settle
   * step (`referral-bonus-settle.ts`). Written in the same compare-and-set that
   * moves the bonus from `pending` to `approved`. Declared because the schema is
   * strict: without a @Prop the write is dropped silently.
   */
  @Prop({ type: Date, required: false })
  referral_bonus_settled_at?: Date;

  /**
   * #3484 S2a: why a pending bonus was voided. The settle step writes it with the
   * compare-and-set to `rejected`, and the value is the friend's own rejected
   * status word (`source_rejected`, `source_reversed`, and so on). Declared
   * because the schema is strict.
   */
  @Prop({ type: String, required: false })
  referral_bonus_void_reason?: string;

  /**
   * #3484 S2b: when a void freed the friend's payout slot. The settle step writes
   * it after freeing the slot, and the start-of-run repair skips a bonus that
   * carries it, so the repair's cost follows the crash leftovers. Declared
   * because the schema is strict.
   */
  @Prop({ type: Date, required: false })
  referral_bonus_slot_freed_at?: Date;

  /**
   * 18B (#4812): set while this paid bonus is taken back
   * (`point/referral-bonus-clawback.ts`): when its take-back line was written.
   * Removed when the bonus is given back; the bonus keeps its status. Feeds
   * cannot set it (the ingest strips every `referral_bonus_*` field). No index.
   */
  @Prop({ type: Date, required: false })
  referral_bonus_reversal_open_at?: Date;

  /**
   * 18B (#4812): take-backs written for this bonus so far; never goes down. It
   * numbers the lines' keys (`referral-bonus-reversal:<bonus _id>:<n>:...`).
   */
  @Prop({ type: Number, required: false, min: 1 })
  referral_bonus_reversal_count?: number;

  /**
   * 18B (#4812): when the take-back turned final, because the friend's order
   * ended rejected. Set once, with the marker or by the give-back pass. A final
   * take-back is never given back ("A final rejection has no restore") and its
   * marker stays open. Feeds cannot set it (the ingest strips every
   * `referral_bonus_*` field). No index.
   */
  @Prop({ type: Date, required: false })
  referral_bonus_reversal_final_at?: Date;

  /**
   * Whether this purchase still owes its buyer's INVITER a referral bonus.
   *
   * Set to 'pending' in the same write that completes the purchase, BEFORE the
   * bonus is attempted, so that a killed process, an evicted pod or a throwing
   * failure handler all still leave something to come back to. Without this the
   * conversion is stamped `add_point: true`, drops out of the payout scan
   * forever, and a bonus that failed to pay is lost with no trace — which is
   * exactly how it went unnoticed for months.
   *
   * Declared because the schema is strict: without a @Prop the write is dropped
   * silently and the mark never reaches the database, which would restore the
   * very bug it was added to fix while every unit test kept passing.
   */
  @Prop({
    type: String,
    required: false,
    enum: ['pending', 'settled', 'failed', 'exhausted'],
  })
  referral_bonus_dispatch_status?:
    'pending' | 'settled' | 'failed' | 'exhausted';

  /**
   * WHY the dispatch settled, straight from the bonus writer's own result:
   * paid, no_referrer, self_referral, zero_bonus, friend_limit_reached,
   * before_launch or ineligible (the friend was stamped not eligible at
   * sign-up, #3101). 'disabled' and 'awaiting_stamp' never settle; they keep
   * the purchase pending.
   *
   * Step 2 must count by THIS, never by counting rows. A conversion that failed
   * once and then settled is not money owed, and a settled 'zero_bonus' is not
   * a missed payment — reading the mark alone cannot tell those apart, and
   * guessing at it is how the original problem stayed invisible.
   *
   * Free-form string rather than an enum: the writer's result union is allowed
   * to grow, and a schema that rejects a new reason would drop the record and
   * make the conversion look permanently unsettled.
   */
  @Prop({ type: String, required: false })
  referral_bonus_dispatch_outcome?: string;

  /** When the dispatch reached a final answer, paid or not. */
  @Prop({ type: Date, required: false })
  referral_bonus_dispatch_settled_at?: Date;

  /**
   * How many times paying this inviter has been attempted.
   *
   * Incremented atomically ($inc), never recomputed, so two writers cannot
   * agree on a stale count. The sweep stops at a ceiling and marks the row
   * 'exhausted' rather than retrying a poisoned record forever.
   *
   * A payout PAUSE must never consume this budget: when the bonus comes back
   * 'disabled' the retry is pushed out without incrementing, or an operator
   * switching payouts off for a week silently turns a temporary stop into
   * permanent non-payment.
   */
  @Prop({ type: Number, required: false, min: 0 })
  referral_bonus_dispatch_attempts?: number;

  /**
   * The KIND of the last failure — an error name or code, never its message.
   * Messages on this path carry member ids and phone numbers, and this value is
   * shown to an operator.
   */
  @Prop({ type: String, required: false })
  referral_bonus_dispatch_last_error?: string;

  /** Not before this time. Grace after completion, backoff after a failure. */
  @Prop({ type: Date, required: false })
  referral_bonus_dispatch_next_attempt_at?: Date;

  /**
   * The referral rate, in percent, that applied when this purchase completed.
   *
   * The inviter earns this % of what their friend earned. The friend's side is
   * recomputed live, deliberately, using the very same calculation the wallet
   * uses — that is what keeps the bonus and the friend's own balance in step.
   *
   * The rate is the one thing that does NOT move: an operator edits it from the
   * admin Fee Structure screen, and that edit must never reach backwards into a
   * bonus somebody has already earned. Pinned at completion, so every attempt —
   * the first, and a retry eight nights later — pays the same rate.
   */
  @Prop({ type: Number, required: false, min: 0 })
  referral_bonus_dispatch_percent?: number;

  /** Durable authorization/state for the legacy purchase Point writer. */
  @Prop({
    type: String,
    required: false,
    enum: ['pending', 'ready', 'completed', 'quarantined'],
  })
  legacy_point_reconciliation_status?:
    'pending' | 'ready' | 'completed' | 'quarantined';

  @Prop({ type: Number, required: false, min: 1 })
  legacy_point_reconciliation_version?: number;

  @Prop({ type: String, required: false })
  legacy_point_payout_key?: string;

  /** Frozen before ledger mutation so USD retries cannot observe a new rate. */
  @Prop({ type: Number, required: false, min: 0 })
  legacy_point_amount?: number;

  @Prop({ type: Date, required: false })
  legacy_point_reconciled_at?: Date;

  @Prop({ type: Date, required: false })
  legacy_point_completed_at?: Date;

  /** Reversal effect identity; set when a completed payout is clawed back. */
  @Prop({ type: String, required: false })
  legacy_point_reversal_key?: string;

  @Prop({ type: Date, required: false })
  legacy_point_reversed_at?: Date;

  /**
   * #3100 slice 3: set by the nightly payout repair together with its `ready`
   * stamp. The writer then credits this purchase's GGQ points under
   * `purchase_balance_only`, which raises the balance and no leaderboard month.
   * Declared because the schema is strict: without a @Prop the stamp would drop
   * it silently and the purchase would be paid as a normal, leaderboard-counted
   * credit.
   */
  @Prop({ type: Boolean, required: false })
  legacy_point_balance_only?: boolean;

  /**
   * #5602 (founder answer A, 6 Nov 2026): when the purchase writer first held
   * this purchase because its member was closed, disabled or frozen. Every
   * automatic payout scan matches it whatever its window, so the purchase is
   * paid once the member is open again. Left in place after that payment, as
   * a record; the scans also require `add_point` not true. Declared because
   * the schema is strict: without a @Prop the stamp is dropped silently and a
   * held purchase falls out of the window unpaid. No index: the scans OR it
   * with their date window, so the planner uses `conversion_status_1` over
   * the approved rows instead of `datetime_conversion_1` (about 21 ms at 50k
   * rows, once a night). Add a partial index on this field through the
   * controlled migration if that scan grows slow.
   */
  @Prop({ type: Date, required: false })
  purchase_points_held_at?: Date;

  /** #5602: why the purchase was last held: `closed`, `disabled` or `frozen`. */
  @Prop({ type: String, required: false })
  purchase_points_hold_reason?: string;
}

export const ConversionSchema = SchemaFactory.createForClass(Conversion);

export const REWARD_CONVERSION_IDEMPOTENCY_INDEX = {
  collection: 'conversions',
  name: 'uniq_conversion_reward_idempotency_key',
  key: { reward_idempotency_key: 1 },
  partialFilterExpression: {
    reward_idempotency_key: { $type: 'string', $gt: '' },
  },
} as const;

/**
 * Operator attestation that the exact unique index above was audited, applied,
 * and verified in this database. The schema declaration is not proof because
 * this schema sets `autoIndex: false`, so a declaration here never creates
 * anything on its own — the 2026-08-16 production listIndexes attestation
 * proved exactly that for the compound index declared below. Comments are not
 * attestation either; docs/mongo-index-baseline.md and a live listIndexes are.
 */
export const REWARD_CONVERSION_IDEMPOTENCY_INDEX_READY_FLAG =
  'REWARD_CONVERSION_IDEMPOTENCY_INDEX_READY';

export function isRewardConversionIdempotencyIndexReady(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return env[REWARD_CONVERSION_IDEMPOTENCY_INDEX_READY_FLAG] === 'true';
}

/**
 * Hot path: checkWithdraw reads approved conversions by (user_id,
 * conversion_status).
 *
 * Declared here, but ABSENT in production as of the 2026-08-16 listIndexes
 * attestation (docs/mongo-index-baseline.md): `autoIndex: false` makes this
 * declaration inert, and prod carries only the single-field `user_id_1` and
 * `conversion_status_1` indexes. The compound is created only by the
 * controlled migration `npm run migrate:conversion-user-status-index`
 * (additive-only; it never drops the single-field indexes).
 */
ConversionSchema.index({ user_id: 1, conversion_status: 1 });
/**
 * The other half of the same wallet reads: `buildUserConversionScopeFilter`
 * and `buildApprovedUserConversionsFilter` give legacy rows an `aff_sub1`
 * branch of their own, and MongoDB plans an `$or` from indexes only when every
 * branch has one. Without this index each wallet read scans the collection.
 *
 * INERT like the rest of this file (`autoIndex: false`). Created only by the
 * controlled migration `npm run migrate:conversion-aff-sub1-status-index`
 * (dry-run default, additive-only).
 */
ConversionSchema.index({ aff_sub1: 1, conversion_status: 1 });
/**
 * #1890 — the market-scoped admin ledger. Like every declaration in this file
 * it is INERT (`autoIndex: false`): it documents the index the scoped `$match`
 * wants, but production only gains it through a controlled migration.
 *
 * That migration now exists (#1919 review): `migrate:money-collection-indexes`
 * owns THIS index on `conversions`, and `uniq_referral_bonus_payout` (#3484)
 * beside it. The compound `(user_id, conversion_status)` above has its own
 * audited rollout, and the other unique indexes below need duplicate audits of
 * their own. Until it is run the
 * scoped list is a collscan: acceptable for a paginated operator screen, and
 * never on a customer path. Its default dry run reports whether it has been.
 */
ConversionSchema.index({ market: 1, conversion_status: 1 });
ConversionSchema.index(
  { source: 1, provider_account: 1, provider_conversion_id: 1 },
  {
    name: 'uniq_conversion_provider_identity',
    unique: true,
    partialFilterExpression: {
      provider_account: { $type: 'string' },
      provider_conversion_id: { $type: 'string' },
    },
  },
);
ConversionSchema.index({
  legacy_point_reconciliation_status: 1,
  legacy_point_reconciliation_version: 1,
  conversion_status: 1,
  datetime_conversion: 1,
});
ConversionSchema.index(
  { quest_payout_key: 1 },
  {
    name: 'uniq_conversion_quest_payout_key',
    unique: true,
    partialFilterExpression: {
      quest_payout_key: { $type: 'string', $gt: '' },
    },
  },
);
// A database-level guard against a double referral bonus payout; built by migrate:money-collection-indexes.
export const REFERRAL_BONUS_PAYOUT_INDEX_NAME = 'uniq_referral_bonus_payout';
ConversionSchema.index(
  { referral_bonus_payout_key: 1 },
  {
    name: REFERRAL_BONUS_PAYOUT_INDEX_NAME,
    unique: true,
    partialFilterExpression: {
      referral_bonus_payout_key: { $type: 'string' },
    },
  },
);
ConversionSchema.index(REWARD_CONVERSION_IDEMPOTENCY_INDEX.key, {
  name: REWARD_CONVERSION_IDEMPOTENCY_INDEX.name,
  unique: true,
  partialFilterExpression:
    REWARD_CONVERSION_IDEMPOTENCY_INDEX.partialFilterExpression,
});

/** #3132: the field and index the admin search reads order numbers through. */
export const CONVERSION_ORDER_NUMBER_KEYS_FIELD = 'order_number_keys' as const;
export const CONVERSION_ORDER_NUMBER_KEYS_INDEX =
  'conversion_order_number_keys_v1';
/**
 * INERT like every declaration in this file (`autoIndex: false`). Created only
 * by `npm run migrate:conversion-order-number-keys-index` (dry run by
 * default). Until it exists, the search's hinted read fails closed: it scans
 * nothing and says the order key is unavailable.
 */
ConversionSchema.index(
  { order_number_keys: 1 },
  { name: CONVERSION_ORDER_NUMBER_KEYS_INDEX },
);
