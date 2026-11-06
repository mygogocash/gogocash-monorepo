import { cutMoney2 } from '@gogocash/contracts';

import { networkConversionId } from 'src/affiliate/network-conversion-id';
import { stripCredentialFields } from 'src/common/strip-credential-fields';
import type { OfferStatus } from 'src/offer/schemas/offer.schema';

/**
 * Pure mapping helpers for the Accesstrade provider — the campaign-item ->
 * Offer translation, unit-tested away from HTTP/Mongo. Field names follow the
 * Accesstrade campaign item shape (affiliated + unaffiliated;
 * support.accesstrade.global/api). Live gurkha uses highestRewardSummaries.
 */

type AccesstradeItem = Record<string, unknown>;

function asString(value: unknown): string | undefined {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed === '' ? undefined : trimmed;
  }
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return undefined;
}

function asFiniteNumber(value: unknown): number | undefined {
  const n = Number(value);
  return Number.isFinite(n) ? n : undefined;
}

/**
 * Accesstrade campaign lifecycle -> internal Offer curation state. Synced
 * campaigns are unaffiliated, so a running campaign is `pending_review` (an
 * admin must affiliate it before it can earn); paused/terminated are dead.
 */
export function mapAccesstradeCampaignStatus(status: unknown): OfferStatus {
  switch (asString(status)?.toUpperCase()) {
    case 'PAUSED':
    case 'TERMINATED':
    case 'WONT_RUN':
      return 'rejected';
    default:
      return 'pending_review';
  }
}

/** #5541: the one AccessTrade reward type stored as a cash amount. */
const FIXED_CASH_REWARD_TYPE = 'CPA_FIXED';

/** A reward written as a plain number: digits and an optional fraction. */
const PLAIN_AMOUNT = /^\d+(?:\.\d+)?$/;

/** True when a campaign's `currency` names THB (any case, padded or not). */
export function isAccesstradeThbCampaign(currency: unknown): boolean {
  return asString(currency)?.toUpperCase() === 'THB';
}

/**
 * One AccessTrade reward value as GoGoCash stores it.
 *
 * #5541 (founder, 4 Nov 2026, batch 4 item 16): a CPA_FIXED reward on a THB
 * campaign is stored as a THB amount (`{ type: 'CPA_FIXED', reward: 50 }` is
 * `THB 50.00`), so the member-rate limit (member-rate-rule.ts) checks a
 * member cash plan against partner x (1 - fee) in THB instead of leaving it
 * to a check by hand. AccessTrade sends the reward with no currency; the
 * campaign's own `currency` says it is THB. The amount is cut to 2 decimals
 * with the shared money rule, never rounded, as the Impact catalogue refresh
 * writes its amounts.
 *
 * Every other value is kept as sent: CPC (a per-click reward never becomes
 * member cash), CPA_SALES (a percent) and every other type; any campaign that
 * is not THB or names no currency; and a CPA_FIXED value that is not a plain
 * number above 0 once cut (a percent, words, `0`).
 */
function accesstradeStoredReward(
  type: string,
  reward: string,
  campaignCurrency: unknown,
): string {
  if (type !== FIXED_CASH_REWARD_TYPE) return reward;
  if (!isAccesstradeThbCampaign(campaignCurrency)) return reward;
  if (!PLAIN_AMOUNT.test(reward)) return reward;
  const amount = cutMoney2(Number(reward));
  if (!(amount > 0)) return reward;
  return `THB ${amount.toFixed(2)}`;
}

/**
 * The same rule over a programme's stored partner rows (`commissions`), for
 * the backfill. Each CPA_FIXED value the rule changes is replaced; every
 * other row and value is kept as it is. `changed` counts the values replaced.
 */
export function accesstradeCommissionsWithFixedAmounts(
  commissions: unknown,
  campaignCurrency: unknown,
): { commissions: unknown[]; changed: number } {
  if (!Array.isArray(commissions)) return { commissions: [], changed: 0 };
  let changed = 0;
  const next = commissions.map((entry: unknown) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      return entry;
    }
    const row = entry as Record<string, unknown>;
    const sent = row[FIXED_CASH_REWARD_TYPE];
    const value = asString(sent);
    if (value === undefined) return entry;
    const stored = accesstradeStoredReward(
      FIXED_CASH_REWARD_TYPE,
      value,
      campaignCurrency,
    );
    if (stored === value) return entry;
    changed += 1;
    return { ...row, [FIXED_CASH_REWARD_TYPE]: stored };
  });
  return { commissions: next, changed };
}

export function mapAccesstradeCampaignToOffer(
  item: AccesstradeItem,
): Record<string, unknown> {
  // Accesstrade has no merchant id distinct from the campaign id — reuse it.
  // Provider media is deliberately excluded: Offer media is owned by GoGoCash.
  const id = asFiniteNumber(item.id) ?? 0;

  const offer: Record<string, unknown> = {
    offer_id: id,
    merchant_id: id,
    offer_name: asString(item.name) ?? '',
    status: mapAccesstradeCampaignStatus(item.status ?? item.campaignStatus),
  };

  const url = asString(item.url);
  if (url) {
    offer.tracking_link = url;
  }

  const categories = Array.isArray(item.categories)
    ? item.categories
        .map((c) =>
          asString((c && typeof c === 'object' ? c : {})['name' as never]),
        )
        .filter((n): n is string => Boolean(n))
        .join(', ')
    : undefined;
  if (categories) offer.categories = categories;

  const commissions: { [key: string]: string }[] = [];
  const rewardRows = Array.isArray(item.defaultRewards)
    ? item.defaultRewards
    : Array.isArray(item.highestRewardSummaries)
      ? item.highestRewardSummaries
      : [];
  for (const raw of rewardRows) {
    const reward = raw && typeof raw === 'object' ? raw : {};
    const type = asString((reward as Record<string, unknown>).type);
    // #5491 review: kept as AccessTrade sends it. A percent comes with its
    // sign (`'5%'`) and a fixed reward as a plain number (`{ type: 'CPC',
    // reward: 100 }`), which the member-rate limit and Get best rate never
    // read as a percent on an AccessTrade row (member-rate-rule.ts). Written
    // as an amount (`'THB 100'`), a per-click reward would become a THB limit
    // for members' cash plans (review round 2). #5541: the one exception is
    // CPA_FIXED on a THB campaign (`accesstradeStoredReward`).
    const value = asString((reward as Record<string, unknown>).reward);
    if (type && value) {
      commissions.push({
        [type]: accesstradeStoredReward(type, value, item.currency),
      });
    }
  }
  if (commissions.length > 0) {
    offer.commissions = commissions;
    const firstType = asString(
      (rewardRows as Record<string, unknown>[])[0]?.type,
    );
    if (firstType) offer.commission_tracking = firstType;
  }

  const currency = asString(item.currency);
  if (currency) offer.currency = currency;

  return offer;
}

export function normalizeAccesstradeStatus(status: unknown): string {
  const s = asString(status)?.toLowerCase() ?? 'pending';
  if (s === 'approved' || s === 'success' || s === 'paid') return 'approved';
  if (s === 'rejected' || s === 'cancel' || s === 'failed') return 'rejected';
  return 'pending';
}

export function mapAccesstradeConversionToConversionPayload(
  raw: Record<string, unknown>,
): Record<string, unknown> | null {
  const providerConversionId =
    asString(raw.conversionId) ??
    asString(raw.orderId) ??
    asString(raw.id) ??
    asString(raw.rk);
  if (!providerConversionId) return null;

  const campaignId =
    asFiniteNumber(raw.campaignId) ??
    asFiniteNumber(raw.offer_id) ??
    asFiniteNumber(raw.siteId) ??
    0;

  let rawUid: string | undefined;
  if (Array.isArray(raw.subIds)) {
    for (const sub of raw.subIds) {
      if (sub && typeof sub === 'object') {
        const item = sub as Record<string, unknown>;
        if (asString(item.label) === 'uid' || asString(item.name) === 'uid') {
          rawUid = asString(item.value);
          if (rawUid) break;
        }
      }
    }
  }
  if (!rawUid && Array.isArray(raw.parameters)) {
    for (const param of raw.parameters) {
      if (param && typeof param === 'object') {
        const item = param as Record<string, unknown>;
        if (asString(item.name) === 'uid' || asString(item.label) === 'uid') {
          rawUid = asString(item.value);
          if (rawUid) break;
        }
      }
    }
  }
  if (!rawUid) {
    rawUid = asString(raw.uid) ?? asString(raw.aff_sub1);
  }

  let affSub1: string | undefined;
  if (rawUid) {
    affSub1 = rawUid.startsWith('user_id:') ? rawUid : `user_id:${rawUid}`;
  }

  const rawDate =
    asString(raw.conversionTime) ??
    asString(raw.created_at) ??
    asString(raw.datetime_conversion) ??
    asString(raw.date);
  const conversionDate = rawDate ? new Date(rawDate) : new Date();

  return {
    // #3110: a 52-bit id that cannot collide with an Involve id.
    conversion_id: networkConversionId('accesstrade', providerConversionId),
    provider_conversion_id: providerConversionId,
    source: 'accesstrade',
    offer_id: campaignId,
    offer_name:
      asString(raw.campaignName) ??
      asString(raw.name) ??
      `Accesstrade Offer ${campaignId}`,
    merchant_id: campaignId,
    aff_sub1: affSub1,
    conversion_status: normalizeAccesstradeStatus(
      raw.status ?? raw.conversion_status,
    ),
    datetime_conversion: Number.isNaN(conversionDate.getTime())
      ? new Date()
      : conversionDate,
    currency: asString(raw.currency) ?? 'THB',
    sale_amount:
      asFiniteNumber(raw.totalAmount) ??
      asFiniteNumber(raw.price) ??
      asFiniteNumber(raw.sale_amount) ??
      0,
    payout:
      asFiniteNumber(raw.reward) ??
      asFiniteNumber(raw.commission) ??
      asFiniteNumber(raw.payout) ??
      0,
    raw: { ...stripCredentialFields(raw), source: 'accesstrade_pull' },
  };
}
