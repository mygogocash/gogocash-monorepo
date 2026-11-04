import {
  ADMIN_V2_FIND_CAMPAIGN_CASHBACK_UNAVAILABLE_MESSAGE,
  type AdminV2FindCampaignCashbackRule,
  type AdminV2FindCampaignFound,
  type AdminV2FindCampaignOwner,
} from '@gogocash/contracts';
import { formatPartnerRateLabels } from '../commission-management/commission-partner.util';
import {
  isWorldwideLink,
  linkCountries,
  type ProgrammeOffer,
} from '../brand-pages/brand-page.util';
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
  commission_tracking?: unknown;
  max_cap?: unknown;
  currency?: unknown;
  categories?: unknown;
};

/** A program row that already holds the link (#5486). */
export type OwnerRow = {
  _id?: unknown;
  offer_name?: unknown;
  offer_name_display?: unknown;
  countries?: string | null;
  countries_iso?: string[] | null;
  is_global?: boolean;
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

function storedText(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed || null;
}

/**
 * #5486: the partner's tracking model, max cap, currency and category, read
 * from the synced row. A value the row does not hold is left out, never filled
 * with 0, "" or a default currency (#3890 rule). The tracking model is
 * `commission_tracking`, the field every partner mapper fills (Involve,
 * AccessTrade, Optimise) and the one Get best rate already calls the tracking
 * model; a cap counts only above 0, as the program page reads it.
 */
function partnerFields(
  offer: OfferLean,
): Pick<
  AdminV2FindCampaignFound,
  'tracking_model' | 'max_cap' | 'currency' | 'category'
> {
  const trackingModel = storedText(offer.commission_tracking);
  const currency = storedText(offer.currency);
  const category = storedText(offer.categories);
  const maxCap =
    typeof offer.max_cap === 'number' &&
    Number.isFinite(offer.max_cap) &&
    offer.max_cap > 0
      ? offer.max_cap
      : null;
  return {
    ...(trackingModel !== null ? { tracking_model: trackingModel } : {}),
    ...(maxCap !== null ? { max_cap: maxCap } : {}),
    ...(currency !== null ? { currency } : {}),
    ...(category !== null ? { category } : {}),
  };
}

/**
 * #5486: who already holds the link. Inside the admin's markets the program
 * is named as the program page names it (`programmeView`: name, then display
 * name, then id), with its brand and countries; outside them the answer only
 * says the link is taken.
 */
export function presentOwner(
  row: OwnerRow,
  view:
    | { inYourMarkets: false }
    | {
        inYourMarkets: true;
        brand: { _id: unknown; brand_name?: unknown } | null;
      },
): AdminV2FindCampaignOwner {
  if (!view.inYourMarkets) return { in_your_markets: false };
  const programId = String(row._id ?? '');
  const programme = row as ProgrammeOffer;
  return {
    in_your_markets: true,
    program_id: programId,
    program_name:
      storedText(row.offer_name) ??
      storedText(row.offer_name_display) ??
      programId,
    brand: view.brand
      ? {
          id: String(view.brand._id),
          name: storedText(view.brand.brand_name) ?? '',
        }
      : null,
    countries: linkCountries(programme),
    is_worldwide: isWorldwideLink(programme),
  };
}

export function presentFoundCampaign(
  offer: OfferLean,
  options: {
    cashbackRule?: AdminV2FindCampaignCashbackRule | null;
    cashbackRuleNote?: string | null;
    cashbackFromOptimiseLive?: boolean;
    /** #5486: who already holds the link; left out when it is free. */
    owner?: AdminV2FindCampaignOwner;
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
    ...partnerFields(offer),
    ...(options.owner ? { owner: options.owner } : {}),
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
