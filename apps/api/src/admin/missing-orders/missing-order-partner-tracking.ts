import type {
  MissingOrderPartnerTap,
  MissingOrderPartnerTracking,
} from '@gogocash/contracts';

/**
 * Which partner and programme a missing-conversion claim was tracked through.
 *
 * A customer files a claim against a shop NAME ("Shopee"), but a partner's
 * Missing Conversion Tool needs the exact programme ("Shopee TH - CPS" vs
 * "Shopee TH (KOL) - CPS") and each partner runs its own tool. The customer's
 * own taps before the purchase already record that: this module turns them
 * into the answer admin copies into the partner's tool. Pure — the lookup of
 * the taps themselves lives in the tracer service.
 */

export interface TapOffer {
  offer_id?: number;
  source?: string;
  offer_name?: string;
  offer_name_display?: string;
  provider_offer_id?: number;
  affiliate_network_id?: string | null;
}

export interface ClaimTap {
  at: Date;
  offer: TapOffer;
}

/** #3096 — a Shop Now tap on the claimed shop whose link was never made. */
export interface ClaimFailedTap {
  at: Date;
  code: string | null;
}

/** At most this many distinct failure codes travel to admin. */
export const MAX_FAILURE_CODES = 3;

/** A code reaches admin only when it is a plain machine token, never text. */
const SAFE_FAILURE_CODE = /^[A-Za-z0-9_.-]{1,64}$/;

const MILLISECONDS_PER_DAY = 24 * 60 * 60 * 1000;
/** Asia/Bangkok is UTC+7 year-round; Thailand observes no DST. */
const BANGKOK_UTC_OFFSET_MS = 7 * 60 * 60 * 1000;

const PARTNER_LABELS: Record<string, string> = {
  involve: 'Involve Asia',
  involve_asia: 'Involve Asia',
  optimise: 'Optimise',
  accesstrade: 'AccessTrade',
  impact: 'Impact',
};

/** Manual offers activate an Involve Asia link (see activateManualOffer). */
const MANUAL_OFFER_PARTNER = 'Involve Asia';

export function partnerLabel(offer: TapOffer): string {
  const network = offer.affiliate_network_id?.trim().toLowerCase();
  if (network && PARTNER_LABELS[network]) return PARTNER_LABELS[network];
  const source = offer.source?.trim().toLowerCase() ?? '';
  if (source === 'manual') return MANUAL_OFFER_PARTNER;
  return PARTNER_LABELS[source] ?? MANUAL_OFFER_PARTNER;
}

/** The id the partner's own dashboard knows the programme by. */
export function partnerOfferId(offer: TapOffer): number | null {
  const id =
    offer.source === 'manual' ? offer.provider_offer_id : offer.offer_id;
  return Number.isInteger(id) && Number(id) > 0 ? Number(id) : null;
}

/** The partner's name for the programme — what its tool calls the advertiser. */
function programmeName(offer: TapOffer): string {
  return (
    offer.offer_name?.trim() || offer.offer_name_display?.trim() || 'Unknown'
  );
}

/**
 * The shop a programme belongs to, from its first word ("Shopee TH (KOL) -
 * CPS" and "Shopee" are both `shopee`). A stand-in until every programme is
 * grouped under a Brand; callers prefer brand_id whenever both sides have one.
 */
export function shopKey(offer: TapOffer): string {
  const name = offer.offer_name_display?.trim() || offer.offer_name?.trim();
  const firstWord = name?.toLowerCase().match(/[\p{L}\p{N}]+/u)?.[0];
  return firstWord ?? '';
}

/**
 * Taps that can have tracked a purchase: the lookback window before the
 * purchase day, through the end of that day. Claims store the purchase as the
 * calendar date the customer picked (UTC midnight of it), so the whole day
 * counts — read as a Bangkok day, the business timezone.
 */
export function claimTapWindow(
  purchaseDate: Date,
  lookbackDays: number,
): { from: Date; to: Date } {
  const dayStart =
    Date.UTC(
      purchaseDate.getUTCFullYear(),
      purchaseDate.getUTCMonth(),
      purchaseDate.getUTCDate(),
    ) - BANGKOK_UTC_OFFSET_MS;
  return {
    from: new Date(dayStart - lookbackDays * MILLISECONDS_PER_DAY),
    to: new Date(dayStart + MILLISECONDS_PER_DAY),
  };
}

function programmeIdentity(offer: TapOffer): string {
  return `${partnerLabel(offer)}|${programmeName(offer)}`;
}

export function resolvePartnerTracking(
  taps: readonly ClaimTap[],
): MissingOrderPartnerTracking {
  const newestFirst = [...taps].sort(
    (left, right) => right.at.getTime() - left.at.getTime(),
  );
  const last = newestFirst[0];
  if (!last) {
    return {
      found: false,
      partnerFrom: null,
      partner: null,
      partnerSource: null,
      programme: null,
      providerOfferId: null,
      lastTapAt: null,
      tapCount: 0,
      programmeTaps: [],
    };
  }

  const latestPerProgramme = new Map<string, MissingOrderPartnerTap>();
  for (const tap of newestFirst) {
    const key = programmeIdentity(tap.offer);
    if (latestPerProgramme.has(key)) continue;
    latestPerProgramme.set(key, {
      partner: partnerLabel(tap.offer),
      programme: programmeName(tap.offer),
      lastTapAt: tap.at.toISOString(),
    });
  }

  return {
    found: true,
    partnerFrom: 'last_tap',
    partner: partnerLabel(last.offer),
    partnerSource: last.offer.source ?? null,
    programme: programmeName(last.offer),
    providerOfferId: partnerOfferId(last.offer),
    lastTapAt: last.at.toISOString(),
    tapCount: taps.length,
    programmeTaps: [...latestPerProgramme.values()].reverse(),
  };
}

/**
 * With no tap to go on, the programme the customer picked in the claim form
 * still names the partner and the partner's own programme name, which is all
 * the partner's claim tool needs. A tap, when there is one, always wins.
 */
export function fillFromCustomerPick(
  tracking: MissingOrderPartnerTracking,
  picked: TapOffer | null,
): MissingOrderPartnerTracking {
  if (tracking.found || !picked) return tracking;
  return {
    ...tracking,
    partnerFrom: 'customer_pick',
    partner: partnerLabel(picked),
    partnerSource: picked.source ?? null,
    programme: programmeName(picked),
    providerOfferId: partnerOfferId(picked),
  };
}

type FailedTapSummary = Required<
  Pick<
    MissingOrderPartnerTracking,
    'failedTapCount' | 'lastFailedTapAt' | 'failureCodes'
  >
>;

/**
 * #3096 — the customer's failed Shop Now taps on the claimed shop: how many,
 * the latest, and its distinct failure codes (newest first, at most three).
 * Codes only: never the link, the destination or the error text. Kept apart
 * from `found` and `lastTapAt`, which stay about links that were made.
 */
export function summariseFailedTaps(
  failed: readonly ClaimFailedTap[],
): FailedTapSummary {
  const newestFirst = [...failed].sort(
    (left, right) => right.at.getTime() - left.at.getTime(),
  );
  const codes: string[] = [];
  for (const tap of newestFirst) {
    if (codes.length >= MAX_FAILURE_CODES) break;
    const code = tap.code?.trim();
    if (code && SAFE_FAILURE_CODE.test(code) && !codes.includes(code)) {
      codes.push(code);
    }
  }
  return {
    failedTapCount: newestFirst.length,
    lastFailedTapAt: newestFirst[0]?.at.toISOString() ?? null,
    failureCodes: codes,
  };
}
