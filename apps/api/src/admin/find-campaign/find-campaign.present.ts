import {
  ADMIN_V2_FIND_CAMPAIGN_CASHBACK_UNAVAILABLE_MESSAGE,
  type AdminV2FindCampaignCashbackRule,
  type AdminV2FindCampaignFound,
  type AdminV2FindCampaignOwner,
  type AdminV2FindCampaignOwnerInYourMarkets,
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
 * stays empty (owner rule: never guess). `partnerOnly` (#5486) skips
 * `description`, which Attach overwrites with the brand's own text.
 */
function involveCashbackRule(
  offer: OfferLean,
  partnerOnly = false,
): AdminV2FindCampaignCashbackRule | null {
  const raw =
    (typeof offer.partner_description === 'string' &&
    offer.partner_description.trim()
      ? offer.partner_description
      : null) ??
    (!partnerOnly &&
    typeof offer.description === 'string' &&
    offer.description.trim()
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
 * #5486: the tracking model, max cap, currency and category stored on the
 * matched row. A value the row does not hold is left out, never filled with
 * 0, "" or a default currency (#3890 rule).
 *
 * - Tracking model (`commission_tracking`) and currency are partner data:
 *   every partner sync writes them. `commission_tracking` is the field every
 *   partner mapper fills (Involve, AccessTrade, Optimise) and the one Get best
 *   rate already calls the tracking model.
 * - Category (`categories`) and max cap (`max_cap`) are stored on our program
 *   row, not read from the partner's feed: no sync writes `categories`
 *   (`AFFILIATE_SYNC_FORBIDDEN_FIELDS`, not seeded on insert; Attach sets it
 *   to the brand's), and `max_cap` is the admin's cap once set (the daily run
 *   keeps it). A cap counts only above 0, as the program page reads it.
 *   `partnerOnly` leaves both out.
 */
function partnerFields(
  offer: OfferLean,
  partnerOnly: boolean,
): Pick<
  AdminV2FindCampaignFound,
  'tracking_model' | 'max_cap' | 'currency' | 'category'
> {
  const trackingModel = storedText(offer.commission_tracking);
  const currency = storedText(offer.currency);
  const category = partnerOnly ? null : storedText(offer.categories);
  const maxCap =
    !partnerOnly &&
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
 * #5486: a holder in the admin's markets, named as the program page names it
 * (`programmeView`: name, then display name, then id), with its brand (null
 * when it no longer exists or was deleted) and countries. A holder outside
 * the admin's markets is `{ in_your_markets: false }` and names nothing.
 */
export function presentOwnerInYourMarkets(
  row: OwnerRow,
  brand: { _id: unknown; brand_name?: unknown } | null,
): AdminV2FindCampaignOwnerInYourMarkets {
  const programId = String(row._id ?? '');
  const programme = row as ProgrammeOffer;
  return {
    in_your_markets: true,
    program_id: programId,
    program_name:
      storedText(row.offer_name) ??
      storedText(row.offer_name_display) ??
      programId,
    brand: brand
      ? { id: String(brand._id), name: storedText(brand.brand_name) ?? '' }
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
    /**
     * #5486 review: the row belongs to a program outside the admin's markets
     * and no free row matched. Attach wrote our brand's data over it
     * (`offer_name`, `offer_name_display`, `description`, `categories`,
     * `countries`), and `max_cap`, `tracking_days` and `confirm_days` are the
     * admin's once set. Only what the partner gave is presented: the name
     * from `partner_display_name` alone ("" without it), no countries, the
     * days from `validation_terms` and `payment_terms`, the cashback rule from
     * `partner_description` alone, and no category or cap.
     */
    partnerOnly?: boolean;
  } = {},
): AdminV2FindCampaignFound {
  const source = offer.source;
  const partnerOnly = options.partnerOnly === true;
  let cashbackRule: AdminV2FindCampaignCashbackRule | null = null;
  let cashbackRuleNote: string | null = null;

  if (options.cashbackFromOptimiseLive) {
    cashbackRule = options.cashbackRule ?? null;
    cashbackRuleNote = options.cashbackRuleNote ?? null;
  } else if (source === 'involve' || source === null || source === undefined) {
    cashbackRule = involveCashbackRule(offer, partnerOnly);
  }

  return {
    status: 'found',
    name: partnerOnly
      ? (storedText(offer.partner_display_name) ?? '')
      : nameOf(offer),
    campaign_id: campaignIdOf(offer),
    rate: rateOf(offer.commissions),
    countries: partnerOnly ? [] : countriesOf(offer.countries),
    approved: approvedOf(source),
    tracking_days: partnerOnly
      ? finiteDay(offer.validation_terms)
      : (finiteDay(offer.tracking_days) ?? finiteDay(offer.validation_terms)),
    confirm_days: partnerOnly
      ? finiteDay(offer.payment_terms)
      : (finiteDay(offer.confirm_days) ?? finiteDay(offer.payment_terms)),
    cashback_rule: cashbackRule,
    cashback_rule_note: cashbackRuleNote,
    ...partnerFields(offer, partnerOnly),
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
