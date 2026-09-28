/**
 * READ-ONLY money precision audit for the MongoDB -> Postgres migration.
 *
 * WHY THIS EXISTS: the Postgres target stores money as integer minor units
 * with a per-asset scale (THB = 2; USD/USDT/USDC/cUSD = 6), points at their own
 * declared scale, and on-chain amounts as NUMERIC(78,0) base units. Mongo holds
 * the same values as IEEE-754 doubles (and, on a few legacy paths, strings).
 * Converting a value that carries MORE precision than its declared scale
 * silently changes money, so before any wave copies a money column this script
 * measures, per inventoried field, how many stored values would not survive
 * the conversion unchanged.
 *
 * WHAT IT REPORTS (counts only, per collection + field):
 *   rows / missing / null, BSON type split (number, string, numeric string,
 *   decimal, other), NaN / Infinity, negative, zero, exceeds declared scale
 *   and float drift (with the residue size bucketed), beyond
 *   Number.MAX_SAFE_INTEGER once scaled, beyond 78 digits (on-chain fields),
 *   and the observed decimal places bucketed 0 / 1 / 2 / 3-6 / >6. Array
 *   (`$[]`) fields also report containers that are missing, null or empty
 *   and, as a finding, containers that hold a non-array value. By-currency
 *   fields also report the per-currency split and rows whose currency is
 *   missing or unrecognised.
 *
 * TOLERANCE: with s = value * 10^d and r = |s - round(s)|, a numeric value is
 * off scale d when r > max(1e-7, |s| * 16 * Number.EPSILON).
 *   - 1e-7 minor units is the absolute noise floor: 0.1 + 0.2 at 2dp is
 *     3.6e-15 satang off an integer (in scale), 19.999999999 at 2dp is
 *     1.00000008e-7 satang off (off scale).
 *   - The relative term is 16 ULPs of s. Without it every large 6dp product is
 *     a false positive: 5e7 * 0.07 = 3500000.0000000005 sits 4.9e-4 micro-units
 *     off an integer purely from double rounding.
 *   An off-scale value with r <= 1e-6 minor units is 'float_drift', an
 *   observation (it rounds to the declared scale unchanged); only r > 1e-6 is
 *   an 'exceeds_scale' finding. A numeric string exceeds when it has more than
 *   d significant fraction digits. The decimal-places buckets use the noise
 *   tolerance expressed in value space (1e-7 minor units of the DECLARED
 *   scale), so for d in {0, 1, 2, 6} "exceeds_scale or float_drift" is
 *   exactly "bucket beyond d".
 *
 * READ-ONLY BY CONSTRUCTION: the audit only receives a facade exposing
 * listCollections (names only), countDocuments and aggregate, and every
 * pipeline is checked against a stage allowlist ($unwind, $project, $group)
 * before it is sent. There is no pipeline-output stage, no write method and
 * no --apply. Reads use readPreference secondaryPreferred.
 *
 * PDPA: all classification runs server-side and only per-field counters leave
 * the database, so no document value, id or member identifier ever enters
 * this process. Output is collection/field names, counts, and the target as
 * host + database name (credentials stripped). A failed aggregation is
 * reported by error code only, because server error text can quote values.
 *
 * Usage:
 *   MONGO_URI='<read-only uri>' npm run audit:money-precision
 *   npm run audit:money-precision -- --json
 *   npm run audit:money-precision -- --collection=withdraws,conversions
 *   npm run audit:money-precision -- --inventory   # print the inventory; no DB
 *   npm run audit:money-precision -- --fail-on-findings   # exit 3 on findings
 *     (observations such as float_drift never trip it)
 *
 * The database is whatever MONGO_URI names; with no path the driver default
 * ('test') applies, which is the real preview database name. The report says
 * which one it resolved to and whether it came from the URI.
 */

import 'dotenv/config';
import mongoose from 'mongoose';

// ---------------------------------------------------------------------------
// Inventory
// ---------------------------------------------------------------------------

export type AssetScale =
  | { kind: 'fixed'; decimals: number }
  | {
      kind: 'by-field';
      /** Path of the currency code; arrays use the same `$[]` notation. */
      currencyField: string;
      /** Currency code -> decimals. Matching is trimmed and case-insensitive. */
      scales: Readonly<Record<string, number>>;
    }
  | { kind: 'points'; decimals: number }
  | { kind: 'onchain-base-units' };

export interface MoneyFieldEntry {
  collection: string;
  /** Dot path; `$[]` marks an array whose elements are audited one by one. */
  field: string;
  assetScale: AssetScale;
  /** Schema file:line (relative to apps/api) that declares the field. */
  source: string;
  note: string;
}

/** The two ledger currencies (involve/conversion-currency-normalization.ts). */
const LEDGER_SCALES = { THB: 2, USD: 6 } as const;

/** Withdrawal currencies: THB bank rail, USD lane, and the MiniPay tokens. */
const WITHDRAW_SCALES = {
  THB: 2,
  USD: 6,
  USDT: 6,
  USDC: 6,
  cUSD: 6,
} as const;

/**
 * Catalogue / provider currencies. Ledger currencies keep the plan scale;
 * everything else uses its ISO 4217 minor-unit exponent (an assumption until
 * the migration fixes a scale for non-ledger currencies).
 */
const MARKET_SCALES = {
  ...LEDGER_SCALES,
  VND: 0,
  PHP: 2,
  LAK: 2,
  MYR: 2,
  IDR: 2,
  SGD: 2,
} as const;

const byCurrency = (
  currencyField: string,
  scales: Readonly<Record<string, number>>,
): AssetScale => ({ kind: 'by-field', currencyField, scales });
const fixed = (decimals: number): AssetScale => ({ kind: 'fixed', decimals });
const POINTS: AssetScale = { kind: 'points', decimals: 0 };
const ONCHAIN: AssetScale = { kind: 'onchain-base-units' };
const MINOR_UNITS = fixed(0);
/**
 * Amount whose currency lives on another document (or is applied in either
 * ledger currency): audited at the finest ledger scale so nothing valid is
 * flagged; the decimal-places buckets still show THB-style precision.
 */
const FINEST_LEDGER = fixed(6);

const WITHDRAW = 'src/withdraw/schemas/withdraw.schema.ts';
const CONVERSION = 'src/withdraw/schemas/conversion.schema.ts';
const FEE_RATE = 'src/withdraw/schemas/feeRate.schema.ts';
const FEE_COUPON = 'src/withdraw/schemas/withdraw-fee-coupon.schema.ts';
const FEE_COUPON_REDEMPTION =
  'src/withdraw/schemas/withdraw-fee-coupon-redemption.schema.ts';
const GOGOPASS_REDEMPTION =
  'src/withdraw/schemas/gogopass-benefit-redemption.schema.ts';
const QUEST = 'src/point/schemas/quest.schema.ts';
const REFERRAL_PAYOUT = 'src/point/schemas/referral-payout.schema.ts';
const COUPON = 'src/offer/schemas/coupon.schema.ts';
const OFFER = 'src/offer/schemas/offer.schema.ts';
const MISSION_ORDER = 'src/offer/schemas/missing-order.schema.ts';
const CART = 'src/catalog/schemas/cart.schema.ts';
const ORDER = 'src/catalog/schemas/order.schema.ts';
const PRODUCT = 'src/catalog/schemas/catalog-product.schema.ts';
const SPONSOR_CAMPAIGN = 'src/sponsor/schemas/sponsor-campaign.schema.ts';
const SPONSOR_INVOICE = 'src/sponsor/schemas/sponsor-invoice.schema.ts';
const QUEST_PROGRESS =
  'src/quest-task-engine/schemas/quest-task-progress.schema.ts';
const QUEST_CONTRIBUTION =
  'src/quest-task-engine/schemas/quest-contribution.schema.ts';
const QUEST_CONVERSION_STATE =
  'src/quest-task-engine/schemas/quest-conversion-state.schema.ts';
const REFERRAL_PROGRAMME = 'src/point/schemas/referral-programme.schema.ts';
const SPEND_IMPORT_JOB = 'src/spend/schemas/spend-import-job.schema.ts';
const GOTOTRACK_ACTIVATION =
  'src/gototrack/schemas/gototrack-activation-event.schema.ts';

/**
 * Every money-bearing field this audit measures. Each `source` is the schema
 * line that declares the field; the spec re-reads that line, so the citation
 * cannot drift silently. Collection names are the explicit `collection:`
 * option or Mongoose's pluralised model name.
 *
 * Deliberately excluded: percentages, basis points and FX rates
 * (percent_fee, rate, referral_bonus_percent, max_cap_percent,
 * cpa_percent_bps, ingest_fx_rate, fx_rate_to_thb, commission_store) — they
 * are ratios, not amounts, and get their own NUMERIC scale decision.
 */
export const MONEY_FIELD_INVENTORY: readonly MoneyFieldEntry[] = [
  // ── withdraws (W7 money core) ────────────────────────────────────────────
  ...(
    [
      ['amount_total', 38, 'Gross withdrawal amount.'],
      ['amount_net', 41, 'Amount paid out after fees.'],
      [
        'mycashback_companion_amount',
        139,
        'MyCashback half booked with a parent withdrawal (#2766).',
      ],
      ['withdraw_fee_base', 341, 'Server-computed flat fee before coupons.'],
      ['withdraw_fee_discount', 344, 'Coupon discount applied to the fee.'],
      ['withdraw_fee_final', 347, 'Fee actually charged.'],
      ['gogopass_fee_waiver', 351, 'GoGoPass fee benefit snapshot.'],
    ] as const
  ).map(([field, line, note]): MoneyFieldEntry => ({
    collection: 'withdraws',
    field,
    assetScale: byCurrency('currency', WITHDRAW_SCALES),
    source: `${WITHDRAW}:${line}`,
    note: `${note} Scale follows withdrawCurrencyScale (THB=2, else 6).`,
  })),
  {
    collection: 'withdraws',
    field: 'authorization_amount_atomic',
    assetScale: ONCHAIN,
    source: `${WITHDRAW}:307`,
    note: 'EIP-712 authorization amount in token base units (string).',
  },

  // ── conversions (W7 money core; ledger currency THB or USD) ──────────────
  ...(
    [
      ['sale_amount', 171, 'Order value reported by the network.'],
      ['payout', 174, 'Cashback credited to the member.'],
      ['base_payout', 177, 'Base component of payout.'],
      ['bonus_payout', 180, 'Bonus component of payout.'],
    ] as const
  ).map(([field, line, note]): MoneyFieldEntry => ({
    collection: 'conversions',
    field,
    assetScale: byCurrency('currency', LEDGER_SCALES),
    source: `${CONVERSION}:${line}`,
    note: `${note} Denominated in the ledger currency.`,
  })),
  {
    collection: 'conversions',
    field: 'catalog_max_cap',
    assetScale: byCurrency('catalog_currency', MARKET_SCALES),
    source: `${CONVERSION}:38`,
    note: 'Pinned per-offer Max cap snapshot, in the catalogue currency stored beside it (catalog_currency).',
  },
  {
    collection: 'conversions',
    field: 'upsize_max_cap_snapshot',
    assetScale: byCurrency('catalog_currency', MARKET_SCALES),
    source: `${CONVERSION}:158`,
    note: 'Upsize-event Max cap saved at intake (#2845), in the catalogue currency like catalog_max_cap.',
  },
  ...(
    [
      ['original_sale_amount', 192],
      ['original_payout', 195],
      ['original_base_payout', 198],
      ['original_bonus_payout', 201],
    ] as const
  ).map(([field, line]): MoneyFieldEntry => ({
    collection: 'conversions',
    field,
    assetScale: byCurrency('original_currency', MARKET_SCALES),
    source: `${CONVERSION}:${line}`,
    note: 'Pre-FX provider amount (M0.2 audit trail), in original_currency; non-ledger scales are ISO 4217.',
  })),
  {
    collection: 'conversions',
    field: 'legacy_point_amount',
    assetScale: POINTS,
    source: `${CONVERSION}:400`,
    note: 'Legacy purchase points pinned by the reconciliation writer.',
  },

  // ── points ledger ────────────────────────────────────────────────────────
  {
    collection: 'points',
    field: 'point',
    assetScale: POINTS,
    source: 'src/point/schemas/point.schema.ts:18',
    note: 'Point ledger delta; writers require safe integers.',
  },

  // ── Daily Rewards (points snapshots beside the ledger) ───────────────────
  {
    collection: 'daily_checkins',
    field: 'points',
    assetScale: POINTS,
    source: 'src/daily-checkin/schemas/daily-checkin.schema.ts:43',
    note: 'Base points one check-in granted (schema min 1, max 50); must equal the points row keyed point_idempotency_key.',
  },
  {
    collection: 'rewarded_ad_permits',
    field: 'boost_points',
    assetScale: POINTS,
    source: 'src/ads/schemas/rewarded-ad-permit.schema.ts:69',
    note: 'Daily Rewards ad boost snapshotted at permit issue; the SSV callback mints exactly this value (schema validator: integer).',
  },

  // ── usermycashbacks (legacy MyCashback wallet) ───────────────────────────
  {
    collection: 'usermycashbacks',
    field: 'balance.$[].amount',
    assetScale: byCurrency('balance.$[].currency', LEDGER_SCALES),
    source: 'src/user/schemas/user-my-cashback.schema.ts:10',
    note: 'Per-currency balance rows; runtime reads a missing currency as THB, reported here as currency.missing.',
  },
  {
    collection: 'usermycashbacks',
    field: 'metadata.firstTimeBonusAmount',
    assetScale: fixed(2),
    source: 'src/user/schemas/user-my-cashback.schema.ts:34',
    note: 'Legacy first-time bonus; no currency on the row, THB assumed.',
  },

  // ── walletadjustments ────────────────────────────────────────────────────
  {
    collection: 'walletadjustments',
    field: 'amount',
    assetScale: byCurrency('currency', LEDGER_SCALES),
    source: 'src/admin/wallets/schemas/wallet-adjustment.schema.ts:15',
    note: 'Admin credit/debit; schema enum THB|USD, min 0.000001.',
  },

  // ── feerates (withdraw fee policy) ───────────────────────────────────────
  {
    collection: 'feerates',
    field: 'minimum_withdraw',
    assetScale: fixed(2),
    source: `${FEE_RATE}:59`,
    note: 'Legacy scalar minimum; THB assumed.',
  },
  {
    collection: 'feerates',
    field: 'minimum_withdraw_thb',
    assetScale: fixed(2),
    source: `${FEE_RATE}:62`,
    note: 'THB minimum withdrawal.',
  },
  {
    collection: 'feerates',
    field: 'minimum_withdraw_usd',
    assetScale: fixed(6),
    source: `${FEE_RATE}:65`,
    note: 'USD minimum withdrawal.',
  },
  {
    collection: 'feerates',
    field: 'fee_withdraw_thb',
    assetScale: fixed(2),
    source: `${FEE_RATE}:68`,
    note: 'THB flat withdrawal fee.',
  },
  {
    collection: 'feerates',
    field: 'fee_withdraw_usd',
    assetScale: fixed(6),
    source: `${FEE_RATE}:71`,
    note: 'USD flat withdrawal fee.',
  },
  {
    collection: 'feerates',
    field: 'max_cap',
    assetScale: FINEST_LEDGER,
    source: `${FEE_RATE}:74`,
    note: 'Global per-conversion Max cap, applied in the conversion currency (cappedConversionNet).',
  },
  {
    collection: 'feerates',
    field: 'global_max_cap_amount',
    assetScale: byCurrency('global_max_cap_currency', WITHDRAW_SCALES),
    source: `${FEE_RATE}:86`,
    note: 'Global fixed Max cap.',
  },
  {
    collection: 'feerates',
    field: 'global_withdraw_fee',
    assetScale: byCurrency('global_withdraw_currency', WITHDRAW_SCALES),
    source: `${FEE_RATE}:98`,
    note: 'Global fee override.',
  },
  {
    collection: 'feerates',
    field: 'global_minimum_withdraw',
    assetScale: byCurrency('global_withdraw_currency', WITHDRAW_SCALES),
    source: `${FEE_RATE}:101`,
    note: 'Global minimum override.',
  },
  {
    collection: 'feerates',
    field: 'withdraw_regions.$[].feeWithdraw',
    assetScale: byCurrency('withdraw_regions.$[].currency', WITHDRAW_SCALES),
    source: `${FEE_RATE}:30`,
    note: 'Per-region fee rule.',
  },
  {
    collection: 'feerates',
    field: 'withdraw_regions.$[].minimumWithdraw',
    assetScale: byCurrency('withdraw_regions.$[].currency', WITHDRAW_SCALES),
    source: `${FEE_RATE}:33`,
    note: 'Per-region minimum.',
  },
  {
    collection: 'feerates',
    field: 'withdraw_regions.$[].max_cap_amount',
    assetScale: byCurrency(
      'withdraw_regions.$[].max_cap_currency',
      WITHDRAW_SCALES,
    ),
    source: `${FEE_RATE}:42`,
    note: 'Per-region fixed Max cap.',
  },

  // ── withdraw fee coupons and benefit ledgers ─────────────────────────────
  {
    collection: 'withdraw_fee_coupons',
    field: 'discount_value',
    assetScale: byCurrency('currency', WITHDRAW_SCALES),
    source: `${FEE_COUPON}:47`,
    note: 'Amount when discount_mode is an amount; a percentage otherwise (then the scale check is conservative).',
  },
  {
    collection: 'withdraw_fee_coupons',
    field: 'min_withdraw_amount',
    assetScale: byCurrency('currency', WITHDRAW_SCALES),
    source: `${FEE_COUPON}:101`,
    note: 'Minimum withdrawal for the coupon to apply.',
  },
  ...(
    [
      ['base_fee', 27],
      ['discount_amount', 30],
      ['final_fee', 33],
    ] as const
  ).map(([field, line]): MoneyFieldEntry => ({
    collection: 'withdraw_fee_coupon_redemptions',
    field,
    assetScale: FINEST_LEDGER,
    source: `${FEE_COUPON_REDEMPTION}:${line}`,
    note: 'Fee snapshot; currency lives on the parent withdraw.',
  })),
  ...(
    [
      ['base_fee', 53],
      ['discount_amount', 56],
      ['final_fee', 59],
    ] as const
  ).map(([field, line]): MoneyFieldEntry => ({
    collection: 'gogopass_benefit_redemptions',
    field,
    assetScale: FINEST_LEDGER,
    source: `${GOGOPASS_REDEMPTION}:${line}`,
    note: 'GoGoPass fee-waiver snapshot; currency lives on the parent withdraw.',
  })),

  // ── quests and reward ledgers ────────────────────────────────────────────
  {
    collection: 'quests',
    field: 'rewards.$[].reward',
    assetScale: byCurrency('rewards.$[].currency', LEDGER_SCALES),
    source: `${QUEST}:107`,
    note: 'Rank reward amount.',
  },
  {
    collection: 'quests',
    field: 'tasks.$[].points',
    assetScale: POINTS,
    source: `${QUEST}:65`,
    note: 'Task points award.',
  },
  {
    collection: 'quests',
    field: 'tasks.$[].extra_point',
    assetScale: POINTS,
    source: `${QUEST}:62`,
    note: 'Legacy task points (read as points ?? extra_point). May instead be an offer-style multiplier (offers.extra_point defaults to 1): confirm before fixing its target type.',
  },
  {
    collection: 'quests',
    field: 'tasks.$[].target_thb_minor',
    assetScale: MINOR_UNITS,
    source: `${QUEST}:78`,
    note: 'Spend target already in THB minor units.',
  },
  {
    collection: 'quest_task_progress',
    field: 'active_awarded_points',
    assetScale: POINTS,
    source: `${QUEST_PROGRESS}:48`,
    note: 'Active base + GoGoPass award.',
  },
  {
    collection: 'quest_task_progress',
    field: 'active_gogopass_bonus_points',
    assetScale: POINTS,
    source: `${QUEST_PROGRESS}:52`,
    note: 'GoGoPass component of the active award.',
  },
  {
    collection: 'quest_task_conversion_state',
    field: 'active_thb_minor',
    assetScale: MINOR_UNITS,
    source: `${QUEST_CONVERSION_STATE}:39`,
    note: 'Active THB contribution of one conversion, in minor units (must be an integer).',
  },
  {
    collection: 'quest_task_contributions',
    field: 'original_amount_minor',
    assetScale: MINOR_UNITS,
    source: `${QUEST_CONTRIBUTION}:38`,
    note: 'Source amount already in minor units.',
  },
  {
    collection: 'quest_task_contributions',
    field: 'normalized_thb_minor',
    assetScale: MINOR_UNITS,
    source: `${QUEST_CONTRIBUTION}:53`,
    note: 'THB-normalised amount in minor units.',
  },
  {
    collection: 'referralpayouts',
    field: 'source_amount',
    assetScale: FINEST_LEDGER,
    source: `${REFERRAL_PAYOUT}:35`,
    note: "Referee's raw payout; ledger currency is not stored on the row.",
  },
  {
    collection: 'referralpayouts',
    field: 'source_net_cashback',
    assetScale: FINEST_LEDGER,
    source: `${REFERRAL_PAYOUT}:45`,
    note: "Referee's net cashback after fee and cap.",
  },
  {
    collection: 'referralpayouts',
    field: 'bonus_amount',
    assetScale: fixed(2),
    source: `${REFERRAL_PAYOUT}:53`,
    note: 'Writer rounds to 2dp (point/referral-bonus.ts), before the inviter cap.',
  },
  {
    collection: 'referralprogrammes',
    field: 'inviter_max_cap',
    assetScale: FINEST_LEDGER,
    source: `${REFERRAL_PROGRAMME}:75`,
    note: 'Ceiling on one inviter payout (0 = no ceiling); the schema stores no currency.',
  },
  {
    collection: 'referralprogrammes',
    field: 'bonus_period_max_cap',
    assetScale: FINEST_LEDGER,
    source: `${REFERRAL_PROGRAMME}:147`,
    note: 'Bonus-period payout ceiling (0 = no ceiling); the schema stores no currency.',
  },
  {
    collection: 'rewardlists',
    field: 'data.$[].reward',
    assetScale: byCurrency('data.$[].currency', MARKET_SCALES),
    source: 'src/withdraw/schemas/rewardList.schema.ts:20',
    note: 'Leaderboard reward table.',
  },
  {
    collection: 'legacyrewardmanifests',
    field: 'recipients.$[].amount',
    assetScale: byCurrency('recipients.$[].currency', LEDGER_SCALES),
    source: 'src/tasks/schemas/legacy-reward-manifest.schema.ts:16',
    note: 'Legacy reward manifest; currency is optional on the row.',
  },

  // ── membership / GoGoPass pricing ────────────────────────────────────────
  {
    collection: 'membershiptiers',
    field: 'price',
    assetScale: byCurrency('currency', MARKET_SCALES),
    source: 'src/admin/membership/schemas/membership-tier.schema.ts:12',
    note: 'Tier price (GoGoPass).',
  },
  {
    collection: 'subscriptionplans',
    field: 'price',
    assetScale: byCurrency('currency', MARKET_SCALES),
    source: 'src/admin/subscriptions/schemas/subscription-plan.schema.ts:15',
    note: 'Subscription plan price.',
  },

  // ── commerce (amounts are Stripe unit_amount minor units) ────────────────
  {
    collection: 'catalog_products',
    field: 'price_amount',
    assetScale: MINOR_UNITS,
    source: `${PRODUCT}:72`,
    note: 'Passed to Stripe as unit_amount (minor units); the DTO only enforces @IsNumber.',
  },
  {
    collection: 'catalog_products',
    field: 'variants.$[].price_amount',
    assetScale: MINOR_UNITS,
    source: `${PRODUCT}:19`,
    note: 'Variant price in minor units.',
  },
  {
    collection: 'commerce_carts',
    field: 'items.$[].unit_amount',
    assetScale: MINOR_UNITS,
    source: `${CART}:23`,
    note: 'Cart line unit price in minor units.',
  },
  {
    collection: 'commerce_carts',
    field: 'subtotal_amount',
    assetScale: MINOR_UNITS,
    source: `${CART}:53`,
    note: 'Cart subtotal in minor units.',
  },
  {
    collection: 'commerce_orders',
    field: 'items.$[].unit_amount',
    assetScale: MINOR_UNITS,
    source: `${ORDER}:31`,
    note: 'Order line unit price in minor units.',
  },
  {
    collection: 'commerce_orders',
    field: 'subtotal_amount',
    assetScale: MINOR_UNITS,
    source: `${ORDER}:64`,
    note: 'Order subtotal in minor units.',
  },
  {
    collection: 'commerce_orders',
    field: 'total_amount',
    assetScale: MINOR_UNITS,
    source: `${ORDER}:67`,
    note: 'Order total in minor units.',
  },
  {
    collection: 'commerce_payment_attempts',
    field: 'amount',
    assetScale: MINOR_UNITS,
    source: 'src/catalog/schemas/payment-attempt.schema.ts:42',
    note: 'Charged amount in minor units.',
  },

  // ── affiliate / commercial catalogue (W5) ────────────────────────────────
  {
    collection: 'coupons',
    field: 'min_spend',
    assetScale: byCurrency('min_spend_currency', MARKET_SCALES),
    source: `${COUPON}:39`,
    note: 'Stored as a string by schema.',
  },
  {
    collection: 'coupons',
    field: 'max_cap',
    assetScale: byCurrency('max_cap_currency', MARKET_SCALES),
    source: `${COUPON}:45`,
    note: 'Coupon Max cap.',
  },
  {
    collection: 'coupons',
    field: 'discount',
    assetScale: byCurrency('discount_currency', MARKET_SCALES),
    source: `${COUPON}:54`,
    note: 'Amount when discount_type is cash; a percentage otherwise.',
  },
  {
    collection: 'offers',
    field: 'max_cap',
    assetScale: byCurrency('currency', MARKET_SCALES),
    source: `${OFFER}:263`,
    note: 'Per-offer Max cap, in the offer currency.',
  },
  {
    collection: 'offers',
    field: 'upsize_max_cap',
    assetScale: byCurrency('currency', MARKET_SCALES),
    source: `${OFFER}:310`,
    note: 'Upsize-window Max cap, in the offer currency.',
  },
  {
    collection: 'gogosense_activation_events',
    field: 'catalog_max_cap',
    assetScale: byCurrency('catalog_currency', MARKET_SCALES),
    source: `${GOTOTRACK_ACTIVATION}:48`,
    note: 'GoGoTrack manual-offer Max cap snapshot, in catalog_currency.',
  },
  {
    collection: 'missionorders',
    field: 'order_amount',
    assetScale: byCurrency('currency', MARKET_SCALES),
    source: `${MISSION_ORDER}:84`,
    note: 'Member-claimed order amount.',
  },
  {
    collection: 'missionorders',
    field: 'amount',
    assetScale: byCurrency('currency', MARKET_SCALES),
    source: `${MISSION_ORDER}:163`,
    note: 'Legacy claim amount, stored as a string by schema.',
  },
  {
    collection: 'affiliate_product_imports',
    field: 'partner_price_amount',
    assetScale: byCurrency('partner_currency', MARKET_SCALES),
    source: 'src/brand/schemas/affiliate-product-import.schema.ts:49',
    note: 'Partner feed price (evidence only).',
  },
  {
    collection: 'sponsor_campaigns',
    field: 'slot_fee_satang',
    assetScale: MINOR_UNITS,
    source: `${SPONSOR_CAMPAIGN}:74`,
    note: 'Integer satang by contract.',
  },
  {
    collection: 'sponsor_campaigns',
    field: 'cpa_value_satang',
    assetScale: MINOR_UNITS,
    source: `${SPONSOR_CAMPAIGN}:88`,
    note: 'Integer satang by contract.',
  },
  {
    collection: 'sponsor_campaigns',
    field: 'paid_converted_kicker_satang',
    assetScale: MINOR_UNITS,
    source: `${SPONSOR_CAMPAIGN}:99`,
    note: 'Integer satang by contract.',
  },
  {
    collection: 'sponsor_invoices',
    field: 'amount_satang',
    assetScale: MINOR_UNITS,
    source: `${SPONSOR_INVOICE}:47`,
    note: 'Pre-VAT amount, integer satang.',
  },
  {
    collection: 'sponsor_invoices',
    field: 'vat_satang',
    assetScale: MINOR_UNITS,
    source: `${SPONSOR_INVOICE}:50`,
    note: 'VAT, integer satang.',
  },
  {
    collection: 'attribution_events',
    field: 'gmv_satang',
    assetScale: MINOR_UNITS,
    source: 'src/sponsor/schemas/attribution-event.schema.ts:68',
    note: 'Sponsor attribution GMV, integer satang.',
  },

  // ── partner and spend ledgers ────────────────────────────────────────────
  {
    collection: 'partner_chain_claims',
    field: 'amount_minor',
    assetScale: ONCHAIN,
    source: 'src/partner/schemas/partner-chain-claim.schema.ts:98',
    note: 'Decoded Transfer amount in token base units (string).',
  },
  {
    collection: 'partner_event_receipts',
    field: 'amount_minor',
    assetScale: MINOR_UNITS,
    source: 'src/partner/schemas/partner-event-receipt.schema.ts:193',
    note: 'Partner-reported amount in minor units.',
  },
  {
    collection: 'spend_txs',
    field: 'amount_minor',
    assetScale: MINOR_UNITS,
    source: 'src/spend/schemas/spend-tx.schema.ts:23',
    note: 'Separate personal-spend ledger, integer minor units.',
  },
  {
    collection: 'spend_import_jobs',
    field: 'parsed_sum_minor',
    assetScale: MINOR_UNITS,
    source: `${SPEND_IMPORT_JOB}:36`,
    note: 'Sum of the parsed import rows, integer minor units.',
  },
  {
    collection: 'spend_import_jobs',
    field: 'file_sum_minor',
    assetScale: MINOR_UNITS,
    source: `${SPEND_IMPORT_JOB}:39`,
    note: 'Sum the import file declares, integer minor units.',
  },
];

// ---------------------------------------------------------------------------
// Classification math (pure; mirrored exactly by the aggregation below)
// ---------------------------------------------------------------------------

/** Absolute noise floor, in minor units of the declared scale. */
export const RESIDUE_ABS_TOLERANCE_MINOR = 1e-7;
/** Relative noise allowance: 16 ULPs of the scaled value. */
export const RESIDUE_REL_TOLERANCE = 16 * Number.EPSILON;
/** Decimal places probed for the observed-precision buckets. */
const DECIMAL_PROBES = [0, 1, 2, 6] as const;
const NUMERIC_78_DIGITS = 78;
const NUMERIC_78_LIMIT = 1e78;
const MAX_DECIMALS = 18;
const RESIDUE_LE_1E_6 = 1e-6;
const RESIDUE_LE_1E_3 = 1e-3;
/**
 * Largest residue (minor units of the declared scale) still read as float
 * drift: a numeric value off-scale by at most this much is an observation
 * ('float_drift'), and only a larger residue is an 'exceeds_scale' finding.
 */
export const FLOAT_DRIFT_MAX_RESIDUE_MINOR = RESIDUE_LE_1E_6;

/** Plain decimal only: optional sign, digits, optional fraction. No exponent. */
const NUMERIC_STRING_PATTERN = '^[+-]?([0-9]+([.][0-9]*)?|[.][0-9]+)$';
const ZERO_STRING_PATTERN = '^[+-]?0*([.]0*)?$';
const NEGATIVE_STRING_PATTERN = '^-';
const NUMERIC_TYPES = ['int', 'long', 'double'];
const KNOWN_TYPES = [
  'missing',
  'null',
  'int',
  'long',
  'double',
  'string',
  'decimal',
];

const POW10: readonly number[] = Array.from({ length: 23 }, (_, k) =>
  Number(`1e${k}`),
);

/** Exact 10^k for 0 <= k <= 22 (every such power is a double). */
export function pow10(k: number): number {
  if (!Number.isInteger(k) || k < 0 || k >= POW10.length) {
    throw new RangeError(`pow10 needs an integer 0..22, got ${k}`);
  }
  return POW10[k];
}

/**
 * Distance of value * 10^k from the nearest integer, and the tolerance it is
 * judged against: max(1e-7 * 10^(k - declaredDecimals), |value * 10^k| * REL).
 * At k === declaredDecimals the floor is exactly 1e-7 minor units.
 */
export function scaledResidue(
  value: number,
  k: number,
  declaredDecimals: number,
): { residue: number; tolerance: number; integral: boolean } {
  const pk = pow10(k);
  const scaled = value * pk;
  const residue = Math.abs(scaled - Math.round(scaled));
  const tolerance = Math.max(
    RESIDUE_ABS_TOLERANCE_MINOR * (pk / pow10(declaredDecimals)),
    Math.abs(scaled) * RESIDUE_REL_TOLERANCE,
  );
  return { residue, tolerance, integral: residue <= tolerance };
}

/** True when a finite value carries precision beyond `decimals`. */
export function exceedsDeclaredScale(value: number, decimals: number): boolean {
  if (!Number.isFinite(value)) return false;
  return !scaledResidue(value, decimals, decimals).integral;
}

export type DecimalPlacesBucket = '0' | '1' | '2' | '3-6' | '>6';
const BUCKET_FLAG: Record<DecimalPlacesBucket, FlagKey> = {
  '0': 'dp_0',
  '1': 'dp_1',
  '2': 'dp_2',
  '3-6': 'dp_3_6',
  '>6': 'dp_gt_6',
};

/** Smallest probed k at which the value is integral, with the declared floor. */
export function numberDecimalPlacesBucket(
  value: number,
  declaredDecimals: number,
): DecimalPlacesBucket {
  const at = (k: number) => scaledResidue(value, k, declaredDecimals).integral;
  if (at(0)) return '0';
  if (at(1)) return '1';
  if (at(2)) return '2';
  if (at(6)) return '3-6';
  return '>6';
}

export function fractionDigitsBucket(digits: number): DecimalPlacesBucket {
  if (digits <= 2) return String(digits) as DecimalPlacesBucket;
  return digits <= 6 ? '3-6' : '>6';
}

/** How far below one minor unit an out-of-scale value sits. */
export function residueBucket(
  residueMinor: number,
): 'le_1e_6' | 'le_1e_3' | 'gt_1e_3' {
  if (residueMinor <= RESIDUE_LE_1E_6) return 'le_1e_6';
  return residueMinor <= RESIDUE_LE_1E_3 ? 'le_1e_3' : 'gt_1e_3';
}

export interface NumericStringFacts {
  negative: boolean;
  zero: boolean;
  /** Significant fraction digits (trailing zeros trimmed). */
  fractionDigits: number;
  /** Integer digits without sign and leading zeros. */
  integerDigits: number;
}

/** Exact textual precision of a plain decimal string; null otherwise. */
export function parseNumericString(text: string): NumericStringFacts | null {
  if (!new RegExp(NUMERIC_STRING_PATTERN).test(text)) return null;
  const dot = text.indexOf('.');
  const fraction = dot < 0 ? '' : text.slice(dot + 1).replace(/0+$/, '');
  const integer = (dot < 0 ? text : text.slice(0, dot)).replace(/^[+\-0]+/, '');
  const zero = new RegExp(ZERO_STRING_PATTERN).test(text);
  return {
    negative: !zero && new RegExp(NEGATIVE_STRING_PATTERN).test(text),
    zero,
    fractionDigits: fraction.length,
    integerDigits: integer.length,
  };
}

/** The BSON `$type` name a JS value is stored as by the Node driver. */
export function bsonTypeOf(value: unknown): string {
  if (value === undefined) return 'missing';
  if (value === null) return 'null';
  if (typeof value === 'number') {
    return Number.isInteger(value) &&
      !Object.is(value, -0) &&
      value >= -2147483648 &&
      value <= 2147483647
      ? 'int'
      : 'double';
  }
  if (typeof value === 'bigint') return 'long';
  if (typeof value === 'string') return 'string';
  if (typeof value === 'boolean') return 'bool';
  if (value instanceof Date) return 'date';
  if (Array.isArray(value)) return 'array';
  const tag = (value as { _bsontype?: unknown })._bsontype;
  if (tag === 'Decimal128') return 'decimal';
  if (tag === 'Long') return 'long';
  if (tag === 'Double') return 'double';
  if (tag === 'Int32') return 'int';
  if (tag === 'ObjectId') return 'objectId';
  return 'object';
}

function toDouble(value: unknown): number {
  if (typeof value === 'number') return value;
  if (typeof value === 'bigint') return Number(value);
  const tag = (value as { _bsontype?: unknown })._bsontype;
  if (tag === 'Long') return (value as { toNumber(): number }).toNumber();
  return Number((value as { valueOf(): unknown }).valueOf());
}

const COMMON_FLAGS = [
  'rows',
  'container_empty',
  'container_not_array',
  'missing',
  'null',
  'number',
  'nan',
  'infinity',
  'string',
  'numeric_string',
  'decimal',
  'other',
  'negative',
  'zero',
  'exceeds_scale',
  'float_drift',
  'residue_le_1e_6',
  'residue_le_1e_3',
  'residue_gt_1e_3',
  'beyond_safe_integer',
  'exceeds_numeric_78',
  'dp_0',
  'dp_1',
  'dp_2',
  'dp_3_6',
  'dp_gt_6',
] as const;
type FlagKey = (typeof COMMON_FLAGS)[number];

export type MoneyRowFlags = Record<string, 0 | 1> & Record<FlagKey, 0 | 1>;

function currencyCodes(scale: AssetScale): string[] {
  return scale.kind === 'by-field' ? Object.keys(scale.scales) : [];
}

/** Counter names for an asset scale; by-field adds the currency split. */
export function flagKeysFor(scale: AssetScale): string[] {
  const keys: string[] = [...COMMON_FLAGS];
  if (scale.kind === 'by-field') {
    keys.push('currency_missing', 'currency_unrecognized');
    currencyCodes(scale).forEach((_, i) => {
      keys.push(`cur${i}_rows`, `cur${i}_exceeds`);
    });
  }
  return keys;
}

function declaredDecimals(scale: AssetScale): number {
  if (scale.kind === 'by-field')
    return Math.max(...Object.values(scale.scales));
  return scale.kind === 'onchain-base-units' ? 0 : scale.decimals;
}

/** -1 missing currency, -2 unrecognised, else index into the declared codes. */
function currencyIndex(scale: AssetScale, currency: unknown): number {
  if (scale.kind !== 'by-field') return 0;
  if (currency === undefined || currency === null) return -1;
  if (typeof currency !== 'string') return -2;
  const normalized = currency.trim().toUpperCase();
  if (normalized === '') return -1;
  const index = currencyCodes(scale).findIndex(
    (code) => code.toUpperCase() === normalized,
  );
  return index >= 0 ? index : -2;
}

export interface MoneyRow {
  value?: unknown;
  currency?: unknown;
  /**
   * False for a document whose audited array is missing, null, empty or not
   * an array at all.
   */
  containerPresent?: boolean;
  /**
   * With containerPresent false: the container holds a non-null value that
   * is not an array (a scalar or an object), which $unwind would otherwise
   * pass through as a single pseudo-element.
   */
  containerNotArray?: boolean;
}

/**
 * Classify one value (a document field, or one array element). This is the
 * specification the server-side pipeline implements; the spec proves both
 * compute identical counters.
 */
export function classifyMoneyRow(
  row: MoneyRow,
  scale: AssetScale,
): MoneyRowFlags {
  const flags = Object.fromEntries(
    flagKeysFor(scale).map((key) => [key, 0]),
  ) as MoneyRowFlags;
  flags.rows = 1;
  if (row.containerPresent === false) {
    if (row.containerNotArray === true) flags.container_not_array = 1;
    else flags.container_empty = 1;
    return flags;
  }

  const type = bsonTypeOf(row.value);
  const isNumber = NUMERIC_TYPES.includes(type);
  if (type === 'missing') flags.missing = 1;
  else if (type === 'null') flags.null = 1;
  else if (isNumber) flags.number = 1;
  else if (type === 'string') flags.string = 1;
  else if (type === 'decimal') flags.decimal = 1;
  else flags.other = 1;

  const numberValue = isNumber ? toDouble(row.value) : 0;
  const finite = isNumber && numberValue - numberValue === 0;
  if (isNumber && !finite) {
    if (Math.abs(numberValue) === Infinity) flags.infinity = 1;
    else flags.nan = 1;
  }
  const facts =
    type === 'string' ? parseNumericString(row.value as string) : null;
  if (facts) flags.numeric_string = 1;
  if (!finite && !facts) return flags;

  const index = currencyIndex(scale, row.currency);
  const known = index >= 0;
  const decimals =
    scale.kind === 'by-field' && known
      ? scale.scales[currencyCodes(scale)[index]]
      : declaredDecimals(scale);
  const onchain = scale.kind === 'onchain-base-units';

  let exceeds = false;
  if (finite) {
    flags.negative = numberValue < 0 ? 1 : 0;
    flags.zero = numberValue === 0 ? 1 : 0;
    const atScale = scaledResidue(numberValue, decimals, decimals);
    const offScale = known && !atScale.integral;
    if (offScale) flags[`residue_${residueBucket(atScale.residue)}`] = 1;
    const drift = offScale && atScale.residue <= FLOAT_DRIFT_MAX_RESIDUE_MINOR;
    flags.float_drift = drift ? 1 : 0;
    exceeds = offScale && !drift;
    flags.beyond_safe_integer =
      Math.abs(numberValue * pow10(decimals)) > Number.MAX_SAFE_INTEGER ? 1 : 0;
    flags.exceeds_numeric_78 =
      onchain && Math.abs(numberValue) >= NUMERIC_78_LIMIT ? 1 : 0;
    flags[BUCKET_FLAG[numberDecimalPlacesBucket(numberValue, decimals)]] = 1;
  } else {
    flags.negative = facts.negative ? 1 : 0;
    flags.zero = facts.zero ? 1 : 0;
    exceeds = known && facts.fractionDigits > decimals;
    flags.exceeds_numeric_78 =
      onchain && facts.integerDigits > NUMERIC_78_DIGITS ? 1 : 0;
    flags[BUCKET_FLAG[fractionDigitsBucket(facts.fractionDigits)]] = 1;
  }
  flags.exceeds_scale = exceeds ? 1 : 0;

  if (scale.kind === 'by-field') {
    if (index === -1) flags.currency_missing = 1;
    else if (index === -2) flags.currency_unrecognized = 1;
    else {
      flags[`cur${index}_rows`] = 1;
      flags[`cur${index}_exceeds`] = exceeds ? 1 : 0;
    }
  }
  return flags;
}

// ---------------------------------------------------------------------------
// Inventory validation and batching
// ---------------------------------------------------------------------------

const ARRAY_TOKEN = '$[]';

/** `a.$[].b.$[].c` -> unwind `a`, then `a.b`; read `a.b.c` afterwards. */
export function splitArrayPath(field: string): {
  unwindPrefixes: string[];
  path: string;
} {
  const plain: string[] = [];
  const unwindPrefixes: string[] = [];
  for (const segment of field.split('.')) {
    if (segment === ARRAY_TOKEN) unwindPrefixes.push(plain.join('.'));
    else plain.push(segment);
  }
  return { unwindPrefixes, path: plain.join('.') };
}

function pathErrors(label: string, value: string): string[] {
  if (!value) return [`${label}: empty path`];
  const segments = value.split('.');
  const errors: string[] = [];
  segments.forEach((segment, index) => {
    if (segment === ARRAY_TOKEN) {
      if (index === 0 || index === segments.length - 1) {
        errors.push(`${label}: ${ARRAY_TOKEN} must sit between segments`);
      }
    } else if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(segment)) {
      errors.push(`${label}: invalid segment "${segment}"`);
    }
  });
  return errors;
}

function decimalsErrors(label: string, decimals: number): string[] {
  return Number.isInteger(decimals) && decimals >= 0 && decimals <= MAX_DECIMALS
    ? []
    : [`${label}: decimals must be an integer 0..${MAX_DECIMALS}`];
}

/** Structural problems in an inventory; empty when it is usable. */
export function validateInventory(
  inventory: readonly MoneyFieldEntry[],
): string[] {
  const errors: string[] = [];
  const seen = new Set<string>();
  for (const item of inventory) {
    const label = `${item.collection}.${item.field}`;
    if (!/^[A-Za-z0-9_.-]+$/.test(item.collection)) {
      errors.push(`${label}: invalid collection name`);
    }
    errors.push(...pathErrors(label, item.field));
    if (!/^src\/[A-Za-z0-9_./-]+\.schema\.ts:\d+$/.test(item.source)) {
      errors.push(`${label}: source must be src/...schema.ts:<line>`);
    }
    const key = `${item.collection}\u0000${item.field}`;
    if (seen.has(key)) errors.push(`${label}: duplicate entry`);
    seen.add(key);

    const scale = item.assetScale;
    if (scale.kind === 'fixed' || scale.kind === 'points') {
      errors.push(...decimalsErrors(label, scale.decimals));
    } else if (scale.kind === 'by-field') {
      errors.push(...pathErrors(`${label} currencyField`, scale.currencyField));
      const fieldPrefixes = splitArrayPath(item.field).unwindPrefixes;
      const currencyPrefixes = splitArrayPath(
        scale.currencyField,
      ).unwindPrefixes;
      if (currencyPrefixes.some((prefix, i) => fieldPrefixes[i] !== prefix)) {
        errors.push(
          `${label}: currencyField arrays must be the field's own arrays`,
        );
      }
      const codes = Object.keys(scale.scales);
      if (codes.length === 0) errors.push(`${label}: scales is empty`);
      const upper = new Set<string>();
      for (const code of codes) {
        if (!/^[A-Za-z0-9]+$/.test(code)) {
          errors.push(`${label}: invalid currency code "${code}"`);
        }
        if (upper.has(code.toUpperCase())) {
          errors.push(`${label}: duplicate currency code "${code}"`);
        }
        upper.add(code.toUpperCase());
        errors.push(...decimalsErrors(`${label} ${code}`, scale.scales[code]));
      }
    }
  }
  return errors;
}

export interface AuditBatch {
  collection: string;
  unwindPrefixes: string[];
  entries: MoneyFieldEntry[];
}

/** One aggregation per (collection, array shape): one scan, many fields. */
export function planAuditBatches(
  inventory: readonly MoneyFieldEntry[],
): AuditBatch[] {
  const batches = new Map<string, AuditBatch>();
  for (const item of inventory) {
    const { unwindPrefixes } = splitArrayPath(item.field);
    const key = `${item.collection}\u0000${unwindPrefixes.join('\u0000')}`;
    const batch = batches.get(key) ?? {
      collection: item.collection,
      unwindPrefixes,
      entries: [],
    };
    batch.entries.push(item);
    batches.set(key, batch);
  }
  return [...batches.values()];
}

// ---------------------------------------------------------------------------
// Aggregation pipeline (server-side mirror of classifyMoneyRow)
// ---------------------------------------------------------------------------

type Expr = unknown;
type Stage = Record<string, unknown>;

const INDEX_FIELD = '__money_audit_i';
/** Per unwind prefix: true when the container is non-null but not an array. */
const NON_ARRAY_FIELD = '__money_audit_n';
const NON_STRING_CURRENCY = '#non-string';
const ALLOWED_STAGES = new Set(['$unwind', '$project', '$group']);

const lit = (value: unknown): Expr => ({ $literal: value });
const cond = (ifExpr: Expr, thenExpr: Expr, elseExpr: Expr): Expr => ({
  $cond: [ifExpr, thenExpr, elseExpr],
});
const flag = (expr: Expr): Expr => cond(expr, 1, 0);
const and = (...items: Expr[]): Expr => ({ $and: items });
const or = (...items: Expr[]): Expr => ({ $or: items });
const not = (expr: Expr): Expr => ({ $not: [expr] });
const eq = (a: Expr, b: Expr): Expr => ({ $eq: [a, b] });
const regex = (input: Expr, pattern: string): Expr => ({
  $regexMatch: { input, regex: pattern },
});

/** Nest $let layers; each layer may read the variables of earlier ones. */
function letLayers(layers: Array<Record<string, Expr>>, body: Expr): Expr {
  return layers.reduceRight<Expr>(
    (inner, vars) => ({ $let: { vars, in: inner } }),
    body,
  );
}

/** |s - round(s)| <= max(ABS * (pk / peff), |s| * REL) — see scaledResidue. */
function integralAt(scaled: Expr, pk: Expr): Expr {
  return {
    $lte: [
      { $abs: { $subtract: [scaled, { $round: [scaled, 0] }] } },
      {
        $max: [
          {
            $multiply: [
              RESIDUE_ABS_TOLERANCE_MINOR,
              { $divide: [pk, '$$peff'] },
            ],
          },
          { $multiply: [{ $abs: scaled }, RESIDUE_REL_TOLERANCE] },
        ],
      },
    ],
  };
}

function entryExpression(item: MoneyFieldEntry, unwindCount: number): Expr {
  const scale = item.assetScale;
  const byField = scale.kind === 'by-field';
  const codes = currencyCodes(scale);
  const valuePath = `$${splitArrayPath(item.field).path}`;
  const containerPresent =
    unwindCount === 0
      ? lit(true)
      : and(
          ...Array.from({ length: unwindCount }, (_, i) => ({
            $ne: [`$${INDEX_FIELD}${i}`, null],
          })),
        );
  const containerNotArray =
    unwindCount === 0
      ? lit(false)
      : or(
          ...Array.from(
            { length: unwindCount },
            (_, i) => `$${NON_ARRAY_FIELD}${i}`,
          ),
        );
  const decimalsOf = (fallback: number): Expr =>
    byField
      ? {
          $switch: {
            branches: codes.map((code, i) => ({
              case: eq('$$cs', i),
              then: scale.scales[code],
            })),
            default: fallback,
          },
        }
      : lit(fallback);
  const finest = declaredDecimals(scale);

  const layers: Array<Record<string, Expr>> = [
    {
      t: { $type: valuePath },
      v: valuePath,
      c: byField ? `$${splitArrayPath(scale.currencyField).path}` : lit(null),
      x: containerPresent,
      na: containerNotArray,
    },
    {
      isNum: { $in: ['$$t', NUMERIC_TYPES] },
      isStr: eq('$$t', 'string'),
      curU: byField
        ? {
            $switch: {
              branches: [
                {
                  case: { $in: [{ $type: '$$c' }, ['missing', 'null']] },
                  then: '',
                },
                {
                  case: eq({ $type: '$$c' }, 'string'),
                  then: { $toUpper: { $trim: { input: '$$c' } } },
                },
              ],
              default: NON_STRING_CURRENCY,
            },
          }
        : lit(''),
    },
    {
      dv: cond('$$isNum', { $toDouble: '$$v' }, 0),
      sv: cond('$$isStr', '$$v', ''),
      cs: byField
        ? {
            $switch: {
              branches: [
                { case: eq('$$curU', ''), then: -1 },
                ...codes.map((code, i) => ({
                  case: eq('$$curU', code.toUpperCase()),
                  then: i,
                })),
              ],
              default: -2,
            },
          }
        : lit(0),
    },
    {
      fin: and('$$isNum', eq({ $subtract: ['$$dv', '$$dv'] }, 0)),
      inf: and('$$isNum', eq({ $abs: '$$dv' }, Infinity)),
      ns: and('$$isStr', regex('$$sv', NUMERIC_STRING_PATTERN)),
      dot: { $indexOfCP: ['$$sv', '.'] },
      known: { $gte: ['$$cs', 0] },
      dec: decimalsOf(finest),
    },
    {
      // Non-finite values are replaced by 0 so no operator ever sees them.
      dvf: cond('$$fin', '$$dv', 0),
      peff: byField
        ? {
            $switch: {
              branches: codes.map((code, i) => ({
                case: eq('$$cs', i),
                then: pow10(scale.scales[code]),
              })),
              default: pow10(finest),
            },
          }
        : lit(pow10(finest)),
      frac: cond({ $lt: ['$$dot', 0] }, 0, {
        $strLenCP: {
          $rtrim: {
            input: {
              $substrCP: [
                '$$sv',
                { $add: ['$$dot', 1] },
                { $strLenCP: '$$sv' },
              ],
            },
            chars: '0',
          },
        },
      }),
      intd: {
        $strLenCP: {
          $ltrim: {
            input: cond({ $lt: ['$$dot', 0] }, '$$sv', {
              $substrCP: ['$$sv', 0, '$$dot'],
            }),
            chars: '+-0',
          },
        },
      },
      szero: regex('$$sv', ZERO_STRING_PATTERN),
      sneg: regex('$$sv', NEGATIVE_STRING_PATTERN),
    },
    {
      sd: { $multiply: ['$$dvf', '$$peff'] },
      s1: { $multiply: ['$$dvf', pow10(1)] },
      s2: { $multiply: ['$$dvf', pow10(2)] },
      s6: { $multiply: ['$$dvf', pow10(6)] },
    },
    {
      i0: integralAt('$$dvf', pow10(0)),
      i1: integralAt('$$s1', pow10(1)),
      i2: integralAt('$$s2', pow10(2)),
      i6: integralAt('$$s6', pow10(6)),
      iD: integralAt('$$sd', '$$peff'),
      rD: { $abs: { $subtract: ['$$sd', { $round: ['$$sd', 0] }] } },
    },
    {
      // Numeric and off the declared scale beyond the noise tolerance.
      off: and('$$x', '$$known', '$$fin', not('$$iD')),
      sexc: and('$$x', '$$known', '$$ns', { $gt: ['$$frac', '$$dec'] }),
      meas: and('$$x', or('$$fin', '$$ns')),
    },
    {
      drift: and('$$off', { $lte: ['$$rD', FLOAT_DRIFT_MAX_RESIDUE_MINOR] }),
      exc: or(
        and('$$off', { $gt: ['$$rD', FLOAT_DRIFT_MAX_RESIDUE_MINOR] }),
        '$$sexc',
      ),
    },
  ];

  const dpNumber = (k: number): Expr => {
    const probes = ['$$i0', '$$i1', '$$i2', '$$i6'];
    const index = DECIMAL_PROBES.indexOf(k as (typeof DECIMAL_PROBES)[number]);
    return and(
      '$$fin',
      ...probes.slice(0, index).map((probe) => not(probe)),
      probes[index],
    );
  };
  const flags: Record<string, Expr> = {
    rows: lit(1),
    container_empty: flag(and(not('$$x'), not('$$na'))),
    container_not_array: flag(and(not('$$x'), '$$na')),
    missing: flag(and('$$x', eq('$$t', 'missing'))),
    null: flag(and('$$x', eq('$$t', 'null'))),
    number: flag(and('$$x', '$$isNum')),
    nan: flag(and('$$x', '$$isNum', not('$$fin'), not('$$inf'))),
    infinity: flag(and('$$x', '$$inf')),
    string: flag(and('$$x', '$$isStr')),
    numeric_string: flag(and('$$x', '$$ns')),
    decimal: flag(and('$$x', eq('$$t', 'decimal'))),
    other: flag(and('$$x', not({ $in: ['$$t', KNOWN_TYPES] }))),
    negative: flag(
      and(
        '$$x',
        or(
          and('$$fin', { $lt: ['$$dv', 0] }),
          and('$$ns', '$$sneg', not('$$szero')),
        ),
      ),
    ),
    zero: flag(
      and('$$x', or(and('$$fin', eq('$$dv', 0)), and('$$ns', '$$szero'))),
    ),
    exceeds_scale: flag('$$exc'),
    float_drift: flag('$$drift'),
    residue_le_1e_6: flag(and('$$off', { $lte: ['$$rD', RESIDUE_LE_1E_6] })),
    residue_le_1e_3: flag(
      and(
        '$$off',
        { $gt: ['$$rD', RESIDUE_LE_1E_6] },
        { $lte: ['$$rD', RESIDUE_LE_1E_3] },
      ),
    ),
    residue_gt_1e_3: flag(and('$$off', { $gt: ['$$rD', RESIDUE_LE_1E_3] })),
    beyond_safe_integer: flag(
      and('$$x', '$$fin', { $gt: [{ $abs: '$$sd' }, Number.MAX_SAFE_INTEGER] }),
    ),
    exceeds_numeric_78:
      scale.kind === 'onchain-base-units'
        ? flag(
            and(
              '$$x',
              or(
                and('$$fin', { $gte: [{ $abs: '$$dv' }, NUMERIC_78_LIMIT] }),
                and('$$ns', { $gt: ['$$intd', NUMERIC_78_DIGITS] }),
              ),
            ),
          )
        : lit(0),
    dp_0: flag(and('$$x', or(dpNumber(0), and('$$ns', eq('$$frac', 0))))),
    dp_1: flag(and('$$x', or(dpNumber(1), and('$$ns', eq('$$frac', 1))))),
    dp_2: flag(and('$$x', or(dpNumber(2), and('$$ns', eq('$$frac', 2))))),
    dp_3_6: flag(
      and(
        '$$x',
        or(
          dpNumber(6),
          and('$$ns', { $gt: ['$$frac', 2] }, { $lte: ['$$frac', 6] }),
        ),
      ),
    ),
    dp_gt_6: flag(
      and(
        '$$x',
        or(
          and('$$fin', not('$$i0'), not('$$i1'), not('$$i2'), not('$$i6')),
          and('$$ns', { $gt: ['$$frac', 6] }),
        ),
      ),
    ),
  };
  if (byField) {
    flags.currency_missing = flag(and('$$meas', eq('$$cs', -1)));
    flags.currency_unrecognized = flag(and('$$meas', eq('$$cs', -2)));
    codes.forEach((_, i) => {
      flags[`cur${i}_rows`] = flag(and('$$meas', eq('$$cs', i)));
      flags[`cur${i}_exceeds`] = flag(and('$$exc', eq('$$cs', i)));
    });
  }
  return letLayers(layers, flags);
}

/** Top-level fields a batch reads: its value paths and currency paths. */
function batchRoots(batch: AuditBatch): string[] {
  const roots = new Set<string>();
  const add = (field: string) =>
    roots.add(splitArrayPath(field).path.split('.')[0]);
  for (const item of batch.entries) {
    add(item.field);
    if (item.assetScale.kind === 'by-field') {
      add(item.assetScale.currencyField);
    }
  }
  return [...roots];
}

/**
 * Per array prefix: [$project, $unwind] -> classify -> sum. Counters only.
 *
 * $unwind passes a non-null, non-array container (a scalar or an object)
 * through as one pseudo-element with a null index, which would otherwise be
 * indistinguishable from an empty array. So a $project before each $unwind
 * records $isArray for that prefix, keeping only the fields the batch reads.
 * A nested prefix gets its own $project after the outer $unwind, because
 * before it the path resolves across every outer element at once.
 */
export function buildBatchPipeline(batch: AuditBatch): Stage[] {
  const roots = batchRoots(batch);
  const unwinds: Stage[] = batch.unwindPrefixes.flatMap((prefix, i) => {
    const keep: Record<string, Expr> = { _id: 0 };
    for (const root of roots) keep[root] = 1;
    for (let j = 0; j < i; j += 1) {
      keep[`${INDEX_FIELD}${j}`] = 1;
      keep[`${NON_ARRAY_FIELD}${j}`] = 1;
    }
    keep[`${NON_ARRAY_FIELD}${i}`] = and(
      not({ $isArray: [`$${prefix}`] }),
      not({ $in: [{ $type: `$${prefix}` }, ['missing', 'null']] }),
    );
    return [
      { $project: keep },
      {
        $unwind: {
          path: `$${prefix}`,
          preserveNullAndEmptyArrays: true,
          includeArrayIndex: `${INDEX_FIELD}${i}`,
        },
      },
    ];
  });
  const project: Record<string, Expr> = { _id: 0 };
  const group: Record<string, Expr> = { _id: null };
  batch.entries.forEach((item, i) => {
    project[`e${i}`] = entryExpression(item, batch.unwindPrefixes.length);
    for (const key of flagKeysFor(item.assetScale)) {
      group[`e${i}__${key}`] = { $sum: `$e${i}.${key}` };
    }
  });
  return [...unwinds, { $project: project }, { $group: group }];
}

/** Throws unless every stage is one allowlisted, non-writing operator. */
export function assertReadOnlyPipeline(pipeline: readonly Stage[]): void {
  if (pipeline.length === 0) {
    throw new Error('Refusing an empty pipeline.');
  }
  for (const stage of pipeline) {
    const keys = Object.keys(stage);
    if (keys.length !== 1) {
      throw new Error('Each pipeline stage must hold exactly one operator.');
    }
    if (!ALLOWED_STAGES.has(keys[0])) {
      throw new Error(
        `Refusing stage ${keys[0]}: this audit is read-only (allowed: ${[
          ...ALLOWED_STAGES,
        ].join(', ')}).`,
      );
    }
  }
}

// ---------------------------------------------------------------------------
// Read-only database facade
// ---------------------------------------------------------------------------

export interface AuditReadOptions {
  maxTimeMS: number;
  comment: string;
}

export interface ReadOnlyAuditCollection {
  countDocuments(
    filter: Record<string, never>,
    options: AuditReadOptions,
  ): Promise<number>;
  aggregate(
    pipeline: Stage[],
    options: AuditReadOptions | Record<string, unknown>,
  ): { toArray(): Promise<Record<string, unknown>[]> };
}

export interface ReadOnlyAuditDb {
  listCollectionNames(): Promise<string[]>;
  collection(name: string): ReadOnlyAuditCollection;
}

/** The only DB surface the audit receives: names, counts, guarded aggregates. */
export function readOnlyAuditDb(db: mongoose.mongo.Db): ReadOnlyAuditDb {
  return {
    listCollectionNames: async () =>
      (await db.listCollections({}, { nameOnly: true }).toArray()).map(
        (info) => info.name,
      ),
    collection: (name: string) => {
      const collection = db.collection(name);
      return {
        countDocuments: (filter, options) =>
          collection.countDocuments(filter, options),
        aggregate: (pipeline, options) => {
          assertReadOnlyPipeline(pipeline);
          return collection.aggregate(pipeline, options);
        },
      };
    },
  };
}

// ---------------------------------------------------------------------------
// Audit runner and report
// ---------------------------------------------------------------------------

class MoneyAuditUsageError extends Error {
  override name = 'MoneyAuditUsageError';
}

export interface MoneyAuditTargetInput {
  hosts: string[];
  database: string;
  databaseSource: 'uri' | 'driver-default';
}

export interface MoneyPrecisionAuditOptions {
  inventory?: readonly MoneyFieldEntry[];
  collections?: readonly string[];
  maxTimeMS?: number;
  target?: MoneyAuditTargetInput;
  now?: () => Date;
  onProgress?: (message: string) => void;
}

const DEFAULT_MAX_TIME_MS = 120_000;
const QUERY_COMMENT = 'audit-money-precision';

export interface EntryCounts {
  docs_in_collection: number;
  rows: number;
  containers_without_elements: number;
  /** Non-null containers at a `$[]` path that are not arrays. */
  containers_not_array: number;
  present: number;
  missing: number;
  null: number;
  types: {
    number: number;
    string: number;
    numeric_string: number;
    decimal: number;
    other: number;
  };
  non_finite: { nan: number; infinity: number };
  negative: number;
  zero: number;
  /** Off-scale by more than FLOAT_DRIFT_MAX_RESIDUE_MINOR (or string digits). */
  exceeds_scale: number;
  /** Numeric, off-scale by at most FLOAT_DRIFT_MAX_RESIDUE_MINOR. */
  float_drift: number;
  /** Every numeric off-scale value; le_1e_6 is exactly float_drift. */
  exceeds_scale_residue_minor_units: {
    le_1e_6: number;
    le_1e_3: number;
    gt_1e_3: number;
  };
  beyond_safe_integer: number;
  exceeds_numeric_78_digits: number;
  decimal_places: Record<DecimalPlacesBucket, number>;
  currency?: {
    missing: number;
    unrecognized: number;
    by_code: Record<string, { rows: number; exceeds_scale: number }>;
  };
}

export interface EntryReport {
  collection: string;
  field: string;
  source: string;
  asset_scale: AssetScale;
  scale_label: string;
  unit: 'document' | 'array-element';
  note: string;
  status: 'ok' | 'collection-missing' | 'error';
  error?: {
    name: string;
    code: number | string | null;
    code_name: string | null;
  };
  counts?: EntryCounts;
  /** Values the migration cannot copy unchanged or cast as declared. */
  findings: string[];
  /** Shape facts that drive DDL (NOT NULL, CHECK >= 0), not defects. */
  observations: string[];
}

export interface MoneyPrecisionReport {
  audit: 'money-precision';
  mode: 'read-only';
  generated_at: string;
  target: {
    hosts: string[];
    database: string;
    database_source: 'uri' | 'driver-default';
  } | null;
  tolerance: {
    rule: string;
    residue_abs_minor_units: number;
    residue_rel: number;
    float_drift_max_residue_minor_units: number;
  };
  scope: { collections: string[]; entries: number; batches: number };
  entries: EntryReport[];
  summary: {
    entries: number;
    entries_scanned: number;
    entries_collection_missing: number;
    entries_error: number;
    entries_with_findings: number;
    finding_totals: Record<string, { entries: number; rows: number }>;
  };
}

function scaleLabel(scale: AssetScale): string {
  switch (scale.kind) {
    case 'fixed':
      return `fixed(${scale.decimals})`;
    case 'points':
      return `points(${scale.decimals})`;
    case 'onchain-base-units':
      return 'onchain-base-units(NUMERIC(78,0))';
    case 'by-field':
      return `by ${scale.currencyField}: ${Object.entries(scale.scales)
        .map(([code, decimals]) => `${code}=${decimals}`)
        .join(' ')}`;
  }
}

/** Restrict the inventory to the requested collections (all when empty). */
function selectInventory(
  inventory: readonly MoneyFieldEntry[],
  collections: readonly string[] = [],
): MoneyFieldEntry[] {
  const known = new Set(inventory.map((item) => item.collection));
  const unknown = collections.filter((name) => !known.has(name));
  if (unknown.length > 0) {
    throw new MoneyAuditUsageError(
      `Unknown collection: ${unknown.join(', ')}. Known: ${[...known]
        .sort()
        .join(', ')}`,
    );
  }
  const wanted = new Set(collections);
  return inventory.filter(
    (item) => wanted.size === 0 || wanted.has(item.collection),
  );
}

function countsFrom(
  item: MoneyFieldEntry,
  sums: Record<string, number>,
  docs: number,
): EntryCounts {
  const n = (key: string) => sums[key] ?? 0;
  const counts: EntryCounts = {
    docs_in_collection: docs,
    rows: n('rows'),
    containers_without_elements: n('container_empty'),
    containers_not_array: n('container_not_array'),
    present:
      n('rows') -
      n('container_empty') -
      n('container_not_array') -
      n('missing'),
    missing: n('missing'),
    null: n('null'),
    types: {
      number: n('number'),
      string: n('string'),
      numeric_string: n('numeric_string'),
      decimal: n('decimal'),
      other: n('other'),
    },
    non_finite: { nan: n('nan'), infinity: n('infinity') },
    negative: n('negative'),
    zero: n('zero'),
    exceeds_scale: n('exceeds_scale'),
    float_drift: n('float_drift'),
    exceeds_scale_residue_minor_units: {
      le_1e_6: n('residue_le_1e_6'),
      le_1e_3: n('residue_le_1e_3'),
      gt_1e_3: n('residue_gt_1e_3'),
    },
    beyond_safe_integer: n('beyond_safe_integer'),
    exceeds_numeric_78_digits: n('exceeds_numeric_78'),
    decimal_places: {
      '0': n('dp_0'),
      '1': n('dp_1'),
      '2': n('dp_2'),
      '3-6': n('dp_3_6'),
      '>6': n('dp_gt_6'),
    },
  };
  if (item.assetScale.kind === 'by-field') {
    counts.currency = {
      missing: n('currency_missing'),
      unrecognized: n('currency_unrecognized'),
      by_code: Object.fromEntries(
        currencyCodes(item.assetScale).map((code, i) => [
          code,
          { rows: n(`cur${i}_rows`), exceeds_scale: n(`cur${i}_exceeds`) },
        ]),
      ),
    };
  }
  return counts;
}

function findingCounts(
  item: MoneyFieldEntry,
  c: EntryCounts,
): Record<string, number> {
  const onchain = item.assetScale.kind === 'onchain-base-units';
  return {
    // A string is the expected storage for base units; elsewhere it needs a cast.
    string: onchain ? c.types.string - c.types.numeric_string : c.types.string,
    decimal: c.types.decimal,
    other: c.types.other,
    nan: c.non_finite.nan,
    infinity: c.non_finite.infinity,
    exceeds_scale: c.exceeds_scale,
    beyond_safe_integer: c.beyond_safe_integer,
    exceeds_numeric_78_digits: c.exceeds_numeric_78_digits,
    currency_missing: c.currency?.missing ?? 0,
    currency_unrecognized: c.currency?.unrecognized ?? 0,
    // A scalar or object where an array belongs: the copy cannot unnest it.
    container_not_array: c.containers_not_array,
  };
}

function observationCounts(c: EntryCounts): Record<string, number> {
  return {
    missing: c.missing,
    null: c.null,
    negative: c.negative,
    containers_without_elements: c.containers_without_elements,
    // Sub-1e-6 minor-unit residue: rounds to the declared scale unchanged.
    float_drift: c.float_drift,
  };
}

const nonZero = (counts: Record<string, number>) =>
  Object.entries(counts)
    .filter(([, value]) => value > 0)
    .map(([key]) => key);

function safeError(error: unknown): EntryReport['error'] {
  const e = error as { name?: unknown; code?: unknown; codeName?: unknown };
  return {
    name: typeof e?.name === 'string' ? e.name : 'Error',
    code:
      typeof e?.code === 'number' || typeof e?.code === 'string'
        ? e.code
        : null,
    code_name: typeof e?.codeName === 'string' ? e.codeName : null,
  };
}

/** Run every batch (one aggregation each) and assemble the counts-only report. */
export async function runMoneyPrecisionAudit(
  db: ReadOnlyAuditDb,
  options: MoneyPrecisionAuditOptions = {},
): Promise<MoneyPrecisionReport> {
  const inventory = selectInventory(
    options.inventory ?? MONEY_FIELD_INVENTORY,
    options.collections,
  );
  const problems = validateInventory(inventory);
  if (problems.length > 0) {
    throw new MoneyAuditUsageError(
      `Invalid money inventory:\n${problems.join('\n')}`,
    );
  }
  const readOptions: AuditReadOptions = {
    maxTimeMS: options.maxTimeMS ?? DEFAULT_MAX_TIME_MS,
    comment: QUERY_COMMENT,
  };
  const progress = options.onProgress ?? (() => undefined);
  const existing = new Set(await db.listCollectionNames());
  const batches = planAuditBatches(inventory);
  const docCounts = new Map<string, Promise<number>>();
  const reports = new Map<MoneyFieldEntry, EntryReport>();

  for (const batch of batches) {
    const base = (item: MoneyFieldEntry): EntryReport => ({
      collection: item.collection,
      field: item.field,
      source: item.source,
      asset_scale: item.assetScale,
      scale_label: scaleLabel(item.assetScale),
      unit: batch.unwindPrefixes.length > 0 ? 'array-element' : 'document',
      note: item.note,
      status: 'ok',
      findings: [],
      observations: [],
    });
    if (!existing.has(batch.collection)) {
      for (const item of batch.entries) {
        reports.set(item, { ...base(item), status: 'collection-missing' });
      }
      continue;
    }
    progress(
      `scanning ${batch.collection}${
        batch.unwindPrefixes.length
          ? ` [${batch.unwindPrefixes.join(' > ')}]`
          : ''
      }: ${batch.entries.length} field(s)`,
    );
    try {
      const collection = db.collection(batch.collection);
      if (!docCounts.has(batch.collection)) {
        docCounts.set(
          batch.collection,
          collection.countDocuments({}, readOptions),
        );
      }
      const docs = await docCounts.get(batch.collection);
      const [grouped] = await collection
        .aggregate(buildBatchPipeline(batch), readOptions)
        .toArray();
      batch.entries.forEach((item, i) => {
        const sums: Record<string, number> = {};
        for (const key of flagKeysFor(item.assetScale)) {
          const value = grouped?.[`e${i}__${key}`];
          sums[key] = typeof value === 'number' ? value : Number(value ?? 0);
        }
        const counts = countsFrom(item, sums, docs);
        reports.set(item, {
          ...base(item),
          counts,
          findings: nonZero(findingCounts(item, counts)),
          observations: nonZero(observationCounts(counts)),
        });
      });
    } catch (error) {
      for (const item of batch.entries) {
        reports.set(item, {
          ...base(item),
          status: 'error',
          error: safeError(error),
        });
      }
    }
  }

  const entries = inventory.map((item) => reports.get(item));
  const findingTotals: Record<string, { entries: number; rows: number }> = {};
  inventory.forEach((item, index) => {
    const counts = entries[index].counts;
    if (!counts) return;
    for (const [key, rows] of Object.entries(findingCounts(item, counts))) {
      if (rows === 0) continue;
      findingTotals[key] ??= { entries: 0, rows: 0 };
      findingTotals[key].entries += 1;
      findingTotals[key].rows += rows;
    }
  });
  const target = options.target;
  return {
    audit: 'money-precision',
    mode: 'read-only',
    generated_at: (options.now ?? (() => new Date()))().toISOString(),
    target: target
      ? {
          hosts: target.hosts,
          database: target.database,
          database_source: target.databaseSource,
        }
      : null,
    tolerance: {
      rule: 'off scale when r = |v*10^d - round(v*10^d)| > max(1e-7, |v*10^d| * 16 * EPSILON); off scale with r <= 1e-6 is float_drift (observation), r > 1e-6 is exceeds_scale (finding); a numeric string exceeds when it has more than d fraction digits',
      residue_abs_minor_units: RESIDUE_ABS_TOLERANCE_MINOR,
      residue_rel: RESIDUE_REL_TOLERANCE,
      float_drift_max_residue_minor_units: FLOAT_DRIFT_MAX_RESIDUE_MINOR,
    },
    scope: {
      collections: [...new Set(inventory.map((item) => item.collection))],
      entries: inventory.length,
      batches: batches.length,
    },
    entries,
    summary: {
      entries: entries.length,
      entries_scanned: entries.filter((e) => e.status === 'ok').length,
      entries_collection_missing: entries.filter(
        (e) => e.status === 'collection-missing',
      ).length,
      entries_error: entries.filter((e) => e.status === 'error').length,
      entries_with_findings: entries.filter((e) => e.findings.length > 0)
        .length,
      finding_totals: findingTotals,
    },
  };
}

/**
 * CLI exit code for a finished report: 1 when any batch failed, 3 when
 * --fail-on-findings is set and any entry has findings, else 0. Observations
 * (float_drift, nulls, negatives, empty containers) never change it.
 */
export function moneyAuditExitCode(
  report: Pick<MoneyPrecisionReport, 'summary'>,
  failOnFindings: boolean,
): 0 | 1 | 3 {
  if (report.summary.entries_error > 0) return 1;
  return failOnFindings && report.summary.entries_with_findings > 0 ? 3 : 0;
}

const fmt = (value: number) => value.toLocaleString('en-US');

/** Human-readable rendering: names and counts only. */
export function formatMoneyPrecisionReport(
  report: MoneyPrecisionReport,
): string {
  const lines: string[] = [
    '=== Money precision audit (read-only) ===',
    report.target
      ? `Target: ${report.target.hosts.join(',')} / ${report.target.database} (database from ${
          report.target.database_source === 'uri' ? 'URI' : 'driver default'
        })`
      : 'Target: (not recorded)',
    `Tolerance: ${report.tolerance.rule}`,
    `Scope: ${report.scope.entries} field(s) in ${report.scope.collections.length} collection(s), ${report.scope.batches} scan(s)`,
    '',
  ];
  for (const entry of report.entries) {
    lines.push(
      `${entry.collection}.${entry.field}  [${entry.scale_label}]  ${entry.source}`,
    );
    if (entry.status === 'collection-missing') {
      lines.push('  collection not present in this database');
      continue;
    }
    if (entry.status === 'error') {
      lines.push(
        `  ERROR ${entry.error?.name ?? 'Error'} code=${entry.error?.code ?? 'n/a'} ${entry.error?.code_name ?? ''}`.trimEnd(),
      );
      continue;
    }
    const c = entry.counts;
    lines.push(
      `  ${entry.unit === 'array-element' ? 'elements' : 'docs'} ${fmt(c.rows - c.containers_without_elements - c.containers_not_array)} of ${fmt(c.docs_in_collection)} docs` +
        (entry.unit === 'array-element'
          ? `  (docs without elements ${fmt(c.containers_without_elements)}, non-array containers ${fmt(c.containers_not_array)})`
          : '') +
        `  missing ${fmt(c.missing)}  null ${fmt(c.null)}`,
    );
    lines.push(
      `  types: number ${fmt(c.types.number)}  string ${fmt(c.types.string)} (numeric ${fmt(c.types.numeric_string)})  decimal ${fmt(c.types.decimal)}  other ${fmt(c.types.other)}  NaN ${fmt(c.non_finite.nan)}  Infinity ${fmt(c.non_finite.infinity)}`,
    );
    lines.push(
      `  negative ${fmt(c.negative)}  zero ${fmt(c.zero)}  exceeds_scale ${fmt(c.exceeds_scale)}  float_drift ${fmt(c.float_drift)} (residue <=1e-6: ${fmt(c.exceeds_scale_residue_minor_units.le_1e_6)}, <=1e-3: ${fmt(c.exceeds_scale_residue_minor_units.le_1e_3)}, >1e-3: ${fmt(c.exceeds_scale_residue_minor_units.gt_1e_3)})  beyond_safe_integer ${fmt(c.beyond_safe_integer)}` +
        (entry.asset_scale.kind === 'onchain-base-units'
          ? `  >78 digits ${fmt(c.exceeds_numeric_78_digits)}`
          : ''),
    );
    lines.push(
      `  decimals: ${Object.entries(c.decimal_places)
        .map(([bucket, count]) => `${bucket}:${fmt(count)}`)
        .join('  ')}`,
    );
    if (c.currency) {
      lines.push(
        `  currency: missing ${fmt(c.currency.missing)}  unrecognized ${fmt(c.currency.unrecognized)}  ${Object.entries(
          c.currency.by_code,
        )
          .map(
            ([code, split]) =>
              `${code} ${fmt(split.rows)} (exceeds ${fmt(split.exceeds_scale)})`,
          )
          .join('  ')}`,
      );
    }
    lines.push(
      `  ${entry.findings.length ? `FINDINGS: ${entry.findings.join(', ')}` : 'findings: none'}` +
        (entry.observations.length
          ? `  observations: ${entry.observations.join(', ')}`
          : ''),
    );
  }
  const s = report.summary;
  lines.push(
    '',
    `Summary: ${s.entries_scanned} scanned, ${s.entries_collection_missing} collection-missing, ${s.entries_error} error(s), ${s.entries_with_findings} with findings`,
  );
  for (const [key, total] of Object.entries(s.finding_totals)) {
    lines.push(
      `  ${key}: ${fmt(total.rows)} value(s) across ${total.entries} field(s)`,
    );
  }
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// Target description, secret hygiene and CLI arguments
// ---------------------------------------------------------------------------

const HOST_PATTERN =
  /^(?:[a-z0-9_%-]+(?:\.[a-z0-9_%-]+)*|\[[0-9a-f:.]+\])(?::\d{1,5})?$/;

/**
 * Hosts and database name of a Mongo URI, never the credentials. Returns null
 * rather than guessing when the URI cannot be split safely — e.g. an unescaped
 * '/' or '?' in the password would otherwise leave part of it as the "host".
 */
export function describeMongoTarget(
  uri: string,
): { hosts: string[]; database: string | null } | null {
  const match = /^mongodb(?:\+srv)?:\/\/([\s\S]*)$/i.exec(uri.trim());
  if (!match) return null;
  const rest = match[1];
  const authorityEnd = rest.search(/[/?]/);
  const authority = authorityEnd === -1 ? rest : rest.slice(0, authorityEnd);
  const tail = authorityEnd === -1 ? '' : rest.slice(authorityEnd);
  if (tail.includes('@')) return null;
  const hostList = authority.slice(authority.lastIndexOf('@') + 1);
  const hosts = hostList.split(',').map((host) => host.trim().toLowerCase());
  if (hosts.some((host) => !HOST_PATTERN.test(host))) return null;
  const rawDatabase = tail.startsWith('/') ? tail.slice(1).split('?')[0] : '';
  if (!rawDatabase) return { hosts, database: null };
  try {
    return { hosts, database: decodeURIComponent(rawDatabase) };
  } catch {
    return null;
  }
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Strip a Mongo URI and its credentials (raw and decoded) from free text. */
export function redactSecrets(text: string, uri: string): string {
  let out = text;
  const secrets = new Set<string>();
  if (uri) secrets.add(uri);
  const userinfo = /^mongodb(?:\+srv)?:\/\/([^@]*)@/i.exec(uri ?? '')?.[1];
  if (userinfo) {
    for (const part of [userinfo, ...userinfo.split(':')]) {
      secrets.add(part);
      try {
        secrets.add(decodeURIComponent(part));
      } catch {
        // keep the raw form only
      }
    }
  }
  [...secrets]
    .filter((secret) => secret.length >= 3)
    .sort((a, b) => b.length - a.length)
    .forEach((secret) => {
      out = out.replace(new RegExp(escapeRegExp(secret), 'g'), '<redacted>');
    });
  return out.replace(/(mongodb(?:\+srv)?:\/\/)[^@\s/]+@/gi, '$1<redacted>@');
}

export interface MoneyPrecisionCliOptions {
  json: boolean;
  collections: string[];
  maxTimeMS: number;
  failOnFindings: boolean;
  inventoryOnly: boolean;
  help: boolean;
}

const WRITE_FLAG = /^--(apply|write|fix|execute|commit|migrate|repair)\b/;

export function parseMoneyPrecisionArgs(
  argv: readonly string[],
): MoneyPrecisionCliOptions {
  const options: MoneyPrecisionCliOptions = {
    json: false,
    collections: [],
    maxTimeMS: DEFAULT_MAX_TIME_MS,
    failOnFindings: false,
    inventoryOnly: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') options.json = true;
    else if (arg === '--fail-on-findings') options.failOnFindings = true;
    else if (arg === '--inventory') options.inventoryOnly = true;
    else if (arg === '--help' || arg === '-h') options.help = true;
    else if (arg === '--collection' || arg.startsWith('--collection=')) {
      const value = arg === '--collection' ? argv[(i += 1)] : arg.slice(13);
      if (!value || value.startsWith('--')) {
        throw new MoneyAuditUsageError('--collection requires a value.');
      }
      options.collections.push(
        ...value
          .split(',')
          .map((name) => name.trim())
          .filter(Boolean),
      );
    } else if (arg.startsWith('--max-time-ms=')) {
      const value = Number(arg.slice(14));
      if (!Number.isSafeInteger(value) || value <= 0) {
        throw new MoneyAuditUsageError(
          '--max-time-ms must be a positive integer.',
        );
      }
      options.maxTimeMS = value;
    } else if (WRITE_FLAG.test(arg)) {
      throw new MoneyAuditUsageError(
        `Unknown argument: ${arg}. This audit is read-only and has no apply mode.`,
      );
    } else {
      throw new MoneyAuditUsageError(`Unknown argument: ${arg}`);
    }
  }
  return options;
}

const USAGE = `Usage: npm run audit:money-precision -- [options]

Read-only. Counts, per inventoried money field, the stored values that would
not convert unchanged to integer minor units at the declared scale.

  --json                 JSON report on stdout
  --collection=<a,b>     limit to these collections (repeatable)
  --max-time-ms=<n>      per-query server time limit (default ${DEFAULT_MAX_TIME_MS})
  --fail-on-findings     exit 3 when any field has findings (observations
                         such as float_drift do not count)
  --inventory            print the field inventory and exit (no database)
  -h, --help             this help

Requires MONGO_URI. Exit codes: 0 ok, 1 runtime error, 2 usage/config, 3 findings.`;

async function main(): Promise<void> {
  let options: MoneyPrecisionCliOptions;
  let inventory: MoneyFieldEntry[];
  try {
    options = parseMoneyPrecisionArgs(process.argv.slice(2));
    inventory = selectInventory(MONEY_FIELD_INVENTORY, options.collections);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 2;
    return;
  }
  if (options.help) {
    console.log(USAGE);
    return;
  }
  if (options.inventoryOnly) {
    console.log(
      JSON.stringify(
        {
          audit: 'money-precision',
          tolerance: {
            residue_abs_minor_units: RESIDUE_ABS_TOLERANCE_MINOR,
            residue_rel: RESIDUE_REL_TOLERANCE,
            float_drift_max_residue_minor_units: FLOAT_DRIFT_MAX_RESIDUE_MINOR,
          },
          entries: inventory.map((item) => ({
            ...item,
            scale_label: scaleLabel(item.assetScale),
          })),
        },
        null,
        2,
      ),
    );
    return;
  }

  const uri = process.env.MONGO_URI;
  if (!uri) {
    console.error('MONGO_URI is required.');
    process.exitCode = 2;
    return;
  }
  const described = describeMongoTarget(uri);
  if (!described) {
    console.error(
      'MONGO_URI is not a mongodb:// or mongodb+srv:// URI this audit can describe safely (percent-encode reserved characters in credentials). Refusing to connect.',
    );
    process.exitCode = 2;
    return;
  }
  console.error(
    `audit-money-precision: target ${described.hosts.join(',')}/${
      described.database ?? '(driver default)'
    } (read-only)`,
  );

  let connection: mongoose.Connection | undefined;
  try {
    connection = await mongoose
      .createConnection(uri, {
        readPreference: 'secondaryPreferred',
        appName: QUERY_COMMENT,
      })
      .asPromise();
    const database = connection.db.databaseName;
    if (described.database !== null && described.database !== database) {
      throw new Error('Connected database does not match MONGO_URI.');
    }
    const report = await runMoneyPrecisionAudit(
      readOnlyAuditDb(connection.db),
      {
        inventory,
        maxTimeMS: options.maxTimeMS,
        target: {
          hosts: described.hosts,
          database,
          databaseSource:
            described.database === null ? 'driver-default' : 'uri',
        },
        onProgress: (message) =>
          console.error(`audit-money-precision: ${message}`),
      },
    );
    console.log(
      options.json
        ? JSON.stringify(report, null, 2)
        : formatMoneyPrecisionReport(report),
    );
    process.exitCode = moneyAuditExitCode(report, options.failOnFindings);
  } catch (error) {
    const e = error as { name?: string; message?: string; codeName?: string };
    // Server errors can quote document values; print their code only.
    const detail =
      typeof e?.codeName === 'string'
        ? `${e.name ?? 'Error'} ${e.codeName}`
        : `${e?.name ?? 'Error'}: ${e?.message ?? String(error)}`;
    console.error(
      `audit-money-precision failed: ${redactSecrets(detail, uri)}`,
    );
    process.exitCode = 1;
  } finally {
    await connection?.close().catch(() => undefined);
  }
}

if (require.main === module) {
  void main();
}
