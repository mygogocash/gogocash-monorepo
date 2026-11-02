import {
  ADMIN_V2_FIND_CAMPAIGN_CASHBACK_UNAVAILABLE_MESSAGE,
  type AdminV2FindCampaignCashbackRule,
  type AdminV2FindCampaignFound,
} from '@gogocash/contracts';
import { formatPartnerRateLabels } from '../commission-management/commission-partner.util';
import { parsePartnerTerms } from 'src/programme-rules/programme-rules.terms';

type OfferLean = {
  offer_id?: unknown;
  offer_name?: unknown;
  partner_display_name?: unknown;
  commissions?: unknown;
  countries?: unknown;
  tracking_days?: unknown;
  confirm_days?: unknown;
  validation_terms?: unknown;
  payment_terms?: unknown;
  partner_description?: unknown;
  description?: unknown;
  source?: unknown;
};

function finiteDay(value: unknown): number | null {
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function countriesOf(raw: unknown): string[] {
  if (typeof raw !== 'string' || !raw.trim()) return [];
  return raw
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
}

function rateOf(commissions: unknown): string {
  if (!Array.isArray(commissions)) return '';
  return formatPartnerRateLabels(
    commissions as Array<Record<string, unknown> | string | number | null>,
  ).join(', ');
}

function nameOf(offer: OfferLean): string {
  const display =
    typeof offer.partner_display_name === 'string'
      ? offer.partner_display_name.trim()
      : '';
  if (display) return display;
  const name =
    typeof offer.offer_name === 'string' ? offer.offer_name.trim() : '';
  return name;
}

function campaignIdOf(offer: OfferLean): string {
  if (typeof offer.offer_id === 'number' && Number.isFinite(offer.offer_id)) {
    return String(offer.offer_id);
  }
  if (typeof offer.offer_id === 'string' && offer.offer_id.trim()) {
    return offer.offer_id.trim();
  }
  return '';
}

/**
 * Involve: only Approved rows are synced, so a match is approved.
 * AccessTrade: a stored tracking link comes from the affiliated list.
 * Optimise / others: no durable approval field — leave empty.
 */
function approvedOf(source: unknown): boolean | null {
  if (source === 'involve' || source === null || source === undefined) {
    return true;
  }
  if (source === 'accesstrade') return true;
  return null;
}

/**
 * Involve may spell the cashback rule in partner terms text. Anything unclear
 * stays empty (owner rule: never guess).
 */
function involveCashbackRule(
  offer: OfferLean,
): AdminV2FindCampaignCashbackRule | null {
  const raw =
    (typeof offer.partner_description === 'string' &&
    offer.partner_description.trim()
      ? offer.partner_description
      : null) ??
    (typeof offer.description === 'string' && offer.description.trim()
      ? offer.description
      : null);
  if (!raw) return null;
  const parsed = parsePartnerTerms(raw);
  if (parsed.cashback === 'allowed' || parsed.cashback === 'prohibited') {
    return parsed.cashback;
  }
  return null;
}

export function presentFoundCampaign(
  offer: OfferLean,
  options: {
    cashbackRule?: AdminV2FindCampaignCashbackRule | null;
    cashbackRuleNote?: string | null;
    cashbackFromOptimiseLive?: boolean;
  } = {},
): AdminV2FindCampaignFound {
  const source = offer.source;
  let cashbackRule: AdminV2FindCampaignCashbackRule | null = null;
  let cashbackRuleNote: string | null = null;

  if (options.cashbackFromOptimiseLive) {
    cashbackRule = options.cashbackRule ?? null;
    cashbackRuleNote = options.cashbackRuleNote ?? null;
  } else if (source === 'involve' || source === null || source === undefined) {
    cashbackRule = involveCashbackRule(offer);
  }

  return {
    status: 'found',
    name: nameOf(offer),
    campaign_id: campaignIdOf(offer),
    rate: rateOf(offer.commissions),
    countries: countriesOf(offer.countries),
    approved: approvedOf(source),
    tracking_days:
      finiteDay(offer.tracking_days) ?? finiteDay(offer.validation_terms),
    confirm_days:
      finiteDay(offer.confirm_days) ?? finiteDay(offer.payment_terms),
    cashback_rule: cashbackRule,
    cashback_rule_note: cashbackRuleNote,
  };
}

export function optimiseCashbackFromLive(
  live: Record<string, unknown> | null,
): {
  cashbackRule: AdminV2FindCampaignCashbackRule | null;
  cashbackRuleNote: string | null;
} {
  if (!live) {
    return {
      cashbackRule: null,
      cashbackRuleNote: ADMIN_V2_FIND_CAMPAIGN_CASHBACK_UNAVAILABLE_MESSAGE,
    };
  }
  if (live.cashback === true) {
    return { cashbackRule: 'allowed', cashbackRuleNote: null };
  }
  if (live.cashback === false) {
    return { cashbackRule: 'prohibited', cashbackRuleNote: null };
  }
  return {
    cashbackRule: null,
    cashbackRuleNote: ADMIN_V2_FIND_CAMPAIGN_CASHBACK_UNAVAILABLE_MESSAGE,
  };
}
