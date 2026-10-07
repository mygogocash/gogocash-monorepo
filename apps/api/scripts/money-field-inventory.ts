/**
 * The money-field inventory: every money-bearing field the precision audit
 * measures, with its asset scale and the schema line that declares it.
 *
 * It lives apart from audit-money-precision.ts so that code which only needs
 * the inventory (the #3044 data-contract generator) does not load the audit's
 * `dotenv/config` and Mongo client. audit-money-precision.ts re-exports it.
 */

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
  {
    collection: 'withdraws',
    field: 'solana_amount_atomic',
    assetScale: ONCHAIN,
    source: `${WITHDRAW}:441`,
    note: 'Solana rail USDC payout in base units, u64 decimal string (#2986).',
  },
  // Contract §6.7 says these go in "with the THB scale": that is 1 THB = 100
  // satang, and the stored value is the integer satang count, so the stored
  // scale is MINOR_UNITS (0 decimals), as for tasks.$[].target_thb_minor.
  // Reading them as 2-decimal THB would overstate every amount 100 times.
  ...(
    [
      ['solana_requested_minor', 445, 'Gross THB the member asked for.'],
      ['solana_fee_minor', 448, 'Fee charged: max(policy fee, floor).'],
      ['solana_fee_policy_minor', 451, 'Policy fee before the floor.'],
      ['solana_fee_floor_minor', 454, 'Fee floor covering SOL costs.'],
      ['solana_net_minor', 457, 'Requested minus fee: what converts.'],
      ['solana_value_minor', 460, 'THB value of the USDC sent.'],
      ['solana_deducted_minor', 463, 'THB deducted, fee included.'],
      ['solana_remainder_minor', 466, 'Remainder left in the balance.'],
    ] as const
  ).map(([field, line, note]): MoneyFieldEntry => ({
    collection: 'withdraws',
    field,
    assetScale: MINOR_UNITS,
    source: `${WITHDRAW}:${line}`,
    note: `${note} Solana rail THB satang, decimal string (#2986).`,
  })),

  // ── conversions (W7 money core; ledger currency THB or USD) ──────────────
  ...(
    [
      // Lines shift when #3109 tap_* and #3131 rejection_reason_type land above the money block.
      ['sale_amount', 221, 'Order value reported by the network.'],
      ['payout', 224, 'Cashback credited to the member.'],
      ['base_payout', 227, 'Base component of payout.'],
      ['bonus_payout', 230, 'Bonus component of payout.'],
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
    source: `${CONVERSION}:177`,
    note: 'Upsize-event Max cap saved at intake (#2845), in the catalogue currency like catalog_max_cap.',
  },
  {
    collection: 'conversions',
    field: 'terms_max_cap',
    assetScale: byCurrency('currency', LEDGER_SCALES),
    source: `${CONVERSION}:195`,
    note: 'Purchase-time Max cap snapshot (#3106). Omitted when the purchase was fee-only.',
  },
  ...(
    [
      ['original_sale_amount', 242],
      ['original_payout', 245],
      ['original_base_payout', 248],
      ['original_bonus_payout', 251],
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
    // Line moves when #3106 terms_*, #3109 tap_*, and #3131 rejection_reason_type land above it.
    source: `${CONVERSION}:459`,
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
    source: `${REFERRAL_PROGRAMME}:161`,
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
    source: `${OFFER}:272`,
    note: 'Per-offer Max cap, in the offer currency.',
  },
  {
    collection: 'offers',
    field: 'upsize_max_cap',
    assetScale: byCurrency('currency', MARKET_SCALES),
    source: `${OFFER}:319`,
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
