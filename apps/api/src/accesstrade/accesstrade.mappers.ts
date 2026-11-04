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
 * #5491 review: one reward as the partner-rate text the member-rate limit and
 * Get best rate read (`parsePartnerRate`, offer/member-rate-rule.ts).
 * AccessTrade states a percent reward with its sign (`'5%'`) and a fixed
 * reward as a plain number (`{ type: 'CPC', reward: 100 }`, the live item in
 * accesstrade.mappers.spec.ts). Written bare (`'100'`), a fixed reward read as
 * 100%, so a plain number is written as an amount in the campaign's currency
 * (`'THB 100'`). Text with words or a sign is kept as the partner wrote it,
 * and so is a number on an item with no currency code; the reading never takes
 * a value without `%` on an AccessTrade row as a percent either way.
 */
function rewardText(
  reward: unknown,
  currency: string | undefined,
): string | undefined {
  const text = asString(reward);
  if (!text || !/^\d+(?:\.\d+)?$/.test(text)) return text;
  const code = currency?.toUpperCase();
  return code && /^[A-Z]{3}$/.test(code) ? `${code} ${text}` : text;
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

  const currency = asString(item.currency);
  const commissions: { [key: string]: string }[] = [];
  const rewardRows = Array.isArray(item.defaultRewards)
    ? item.defaultRewards
    : Array.isArray(item.highestRewardSummaries)
      ? item.highestRewardSummaries
      : [];
  for (const raw of rewardRows) {
    const reward = raw && typeof raw === 'object' ? raw : {};
    const type = asString((reward as Record<string, unknown>).type);
    const value = rewardText(
      (reward as Record<string, unknown>).reward,
      currency,
    );
    if (type && value) commissions.push({ [type]: value });
  }
  if (commissions.length > 0) {
    offer.commissions = commissions;
    const firstType = asString(
      (rewardRows as Record<string, unknown>[])[0]?.type,
    );
    if (firstType) offer.commission_tracking = firstType;
  }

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
