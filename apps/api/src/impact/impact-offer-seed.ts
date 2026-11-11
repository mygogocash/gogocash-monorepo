import mongoose from 'mongoose';
import { IMPACT_TRUSTED_TRACKING_HOSTS } from 'src/affiliate/tracking-link-authority';
import {
  DEFAULT_SYSTEM_FEE_PERCENT,
  memberCeiling,
  resolveMemberRateFeePercent,
} from 'src/offer/member-rate-rule';
import { safeTrackingUrlOrNull } from 'src/offer/safe-tracking-link';
import { isValidImpactTrackingLink } from './impact-tracking-link';

/**
 * Portal CSV → Offer seed for Impact Active contracts.
 *
 * Inserts are review candidates (`pending_review` + `disabled: true`), never
 * customer-Live. Tracking link and advertiser URL stay distinct: the Impact
 * hop is `tracking_link`; the merchant site is `preview_url` / merchant_domains.
 *
 * Rates (#3112): the partner's percent is kept as the partner's terms
 * (`commissions`, one `{ Commission }` row, as bulk attach stores it), so the
 * member-rate check can compare against it. The member
 * rate (`commission_store`) is the low end of the first percent (or range)
 * the payout text states, x (1 - Fee Structure system fee), cut to 2 decimals
 * by the one server rule (`memberCeiling`). For a single range, the low end
 * never promises more than the partner pays on any sale, and the check
 * compares against the top of the range. Two kinds of payout seed no member
 * rate, because the first percent is not the rate for every event: one that
 * states a later percent below the first (an event pays less), and one that
 * states a non-zero fixed amount before the first percent (that event pays a
 * fixed amount). An admin sets a rate from the Impact terms before go-live. A
 * rate that cuts to 0, and a payout with no percent, seed no member rate
 * either.
 */

const IMPACT_TRACKING_HOST_SUFFIXES = IMPACT_TRUSTED_TRACKING_HOSTS;

export type ImpactCsvContract = {
  advertiserUrl: string;
  category: string;
  programId: number;
  programName: string;
  contractStatus: string;
  trackingLink: string;
  allowsDeepLinking: boolean;
  payout: string;
};

export type ImpactOfferSeedDoc = {
  offer_id: number;
  merchant_id: number;
  offer_name: string;
  source: 'impact';
  status: 'pending_review';
  disabled: true;
  sync_mode: 'managed';
  partner_availability: 'available';
  affiliate_network_id: 'impact';
  tracking_link: string;
  preview_url?: string;
  merchant_domains?: string[];
  categories: string;
  allows_deep_linking: boolean;
  currency: string;
  commissions?: { Commission: string }[];
  commission_store?: number;
  partner_display_name: string;
};

export type ImpactIngestCliOptions = {
  apply: boolean;
  confirm: boolean;
  writeSeed: boolean;
};

export function parseImpactIngestCliOptions(
  argv: readonly string[],
): ImpactIngestCliOptions {
  const apply = argv.includes('--apply');
  const dryRun = argv.includes('--dry-run');
  return {
    apply: apply && !dryRun,
    confirm: argv.includes('--confirm'),
    writeSeed: argv.includes('--write-seed'),
  };
}

function hostnameOf(url: string): string | null {
  const safe = safeTrackingUrlOrNull(url);
  if (!safe) return null;
  try {
    return new URL(safe).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return null;
  }
}

function isImpactTrackingHost(host: string): boolean {
  return IMPACT_TRACKING_HOST_SUFFIXES.some(
    (suffix) => host === suffix || host.endsWith(`.${suffix}`),
  );
}

export function merchantDomainFromAdvertiserUrl(url: string): string | null {
  const host = hostnameOf(url);
  if (!host || isImpactTrackingHost(host)) return null;
  return host;
}

export function parseImpactPayoutRate(payoutText: string): {
  minRate: number;
  maxRate: number;
  rateLabel: string;
  /** #3112: true only when the payout states a percent, the one rate the seed stores. */
  isPercent: boolean;
} {
  if (!payoutText.trim()) {
    return { minRate: 0, maxRate: 0, rateLabel: '0%', isPercent: false };
  }
  const percentMatch = payoutText.match(
    /(\d+(?:\.\d+)?)\s*%\s*(?:-\s*(\d+(?:\.\d+)?)\s*%)?/,
  );
  if (percentMatch) {
    const min = Number.parseFloat(percentMatch[1]);
    const max = percentMatch[2] ? Number.parseFloat(percentMatch[2]) : min;
    return {
      minRate: min,
      maxRate: max,
      rateLabel: min === max ? `${min}%` : `${min}% - ${max}%`,
      isPercent: true,
    };
  }
  return {
    minRate: 0,
    maxRate: 0,
    rateLabel: payoutText.slice(0, 30),
    isPercent: false,
  };
}

/**
 * #3112: true when a percent later in the payout is below the first one. The
 * seed stores the low end of the first percent as the member rate, so a payout
 * whose later event pays less gets no member rate.
 */
function laterPercentBelow(payoutText: string, firstPercent: number): boolean {
  const percents = payoutText.match(/\d+(?:\.\d+)?\s*%/g) ?? [];
  return percents.some((percent) => Number.parseFloat(percent) < firstPercent);
}

/**
 * #3112: true when the payout states a non-zero currency amount before its
 * first percent, for example "Online Sale: EUR30.00,5%-8%". That event pays a
 * fixed amount, so the first percent is not the rate for every event and the
 * seed stores no member rate. A zero amount ("Sign Up: USD0.00") pays nothing
 * and does not count.
 */
function amountBeforeFirstPercent(payoutText: string): boolean {
  const firstPercentAt = payoutText.search(/\d+(?:\.\d+)?\s*%/);
  if (firstPercentAt < 0) return false;
  const amounts =
    payoutText
      .slice(0, firstPercentAt)
      .match(/(?:\b[A-Z]{3}|[$€£¥฿])\s?\d+(?:\.\d+)?/g) ?? [];
  return amounts.some(
    (amount) => Number.parseFloat(amount.replace(/^\D+/, '')) > 0,
  );
}

export function buildImpactOfferSeed(
  input: ImpactCsvContract,
  feePercent: number = DEFAULT_SYSTEM_FEE_PERCENT,
): { ok: true; offer: ImpactOfferSeedDoc } | { ok: false; reason: string } {
  if (input.contractStatus !== 'Active') {
    return { ok: false, reason: 'not_active' };
  }
  if (!Number.isFinite(input.programId) || input.programId <= 0) {
    return { ok: false, reason: 'invalid_program_id' };
  }
  const name = input.programName.trim();
  if (!name) return { ok: false, reason: 'missing_name' };

  const tracking = safeTrackingUrlOrNull(input.trackingLink);
  if (!tracking) return { ok: false, reason: 'unsafe_tracking_link' };
  if (!isValidImpactTrackingLink(tracking)) {
    return { ok: false, reason: 'untrusted_tracking_host' };
  }

  const advertiser = safeTrackingUrlOrNull(input.advertiserUrl);
  const merchantDomain = advertiser
    ? merchantDomainFromAdvertiserUrl(advertiser)
    : null;
  const rate = parseImpactPayoutRate(input.payout);

  const offer: ImpactOfferSeedDoc = {
    offer_id: input.programId,
    merchant_id: input.programId,
    offer_name: name,
    source: 'impact',
    status: 'pending_review',
    disabled: true,
    sync_mode: 'managed',
    partner_availability: 'available',
    affiliate_network_id: 'impact',
    tracking_link: tracking,
    categories: input.category.trim() || 'General',
    allows_deep_linking: input.allowsDeepLinking,
    currency: 'USD',
    partner_display_name: name,
  };
  if (advertiser && merchantDomain) {
    offer.preview_url = advertiser;
    offer.merchant_domains = [merchantDomain];
  }
  // #3112: keep the partner's percent so the member-rate check can compare
  // against it. The member rate is the low end of the first percent, so it is
  // seeded only when no later percent is lower and no fixed amount comes first
  // (module comment).
  if (rate.isPercent) {
    offer.commissions = [{ Commission: rate.rateLabel }];
    const member = memberCeiling(rate.minRate, feePercent);
    if (
      member > 0 &&
      !laterPercentBelow(input.payout, rate.minRate) &&
      !amountBeforeFirstPercent(input.payout)
    ) {
      offer.commission_store = member;
    }
  }
  return { ok: true, offer };
}

/**
 * #3112: the upsert the ingest script sends for one seed row. Everything a
 * reviewer decides (status, the live switch, "Partner allows cashback",
 * both rates and the link) is written on insert only, so a re-run never
 * replaces a reviewed value; a re-run refreshes only the sync stamp and the
 * managed-source markers (`source`, `sync_mode`, `affiliate_network_id`).
 */
export function impactSeedUpsert(
  offer: ImpactOfferSeedDoc,
  now: Date,
): {
  filter: { source: 'impact'; offer_id: number };
  update: {
    $set: Record<string, unknown>;
    $setOnInsert: Record<string, unknown>;
  };
} {
  return {
    filter: { source: 'impact', offer_id: offer.offer_id },
    update: mongoose.trusted({
      $set: {
        source: 'impact',
        sync_mode: 'managed',
        partner_last_synced_at: now,
        partner_last_sync_state: 'succeeded',
        partner_last_sync_error: null,
        affiliate_network_id: 'impact',
      },
      $setOnInsert: {
        offer_id: offer.offer_id,
        merchant_id: offer.merchant_id,
        offer_name: offer.offer_name,
        provider_external_id: String(offer.offer_id),
        status: 'pending_review',
        disabled: true,
        // Seeded on insert only, so a re-run never revives a hidden programme.
        partner_availability: 'available',
        // #3112: "Partner allows cashback" starts unanswered.
        cashback_allowed: null,
        tracking_link: offer.tracking_link,
        ...(offer.preview_url ? { preview_url: offer.preview_url } : {}),
        ...(offer.merchant_domains
          ? { merchant_domains: offer.merchant_domains }
          : {}),
        categories: offer.categories,
        allows_deep_linking: offer.allows_deep_linking,
        currency: offer.currency,
        partner_display_name: offer.partner_display_name,
        ...(offer.commissions ? { commissions: offer.commissions } : {}),
        ...(offer.commission_store != null
          ? { commission_store: offer.commission_store }
          : {}),
      },
    }),
  };
}

/** RFC-style CSV parser that keeps quoted newlines inside a field. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    const next = text[i + 1];
    if (char === '"' && inQuotes && next === '"') {
      field += '"';
      i++;
    } else if (char === '"') {
      inQuotes = !inQuotes;
    } else if (char === ',' && !inQuotes) {
      row.push(field.trim());
      field = '';
    } else if ((char === '\r' || char === '\n') && !inQuotes) {
      if (char === '\r' && next === '\n') i++;
      row.push(field.trim());
      field = '';
      if (row.length > 1) rows.push(row);
      row = [];
    } else {
      field += char;
    }
  }
  if (field || row.length) {
    row.push(field.trim());
    if (row.length > 1) rows.push(row);
  }
  return rows;
}

function impactContractsFromCsv(text: string): ImpactCsvContract[] {
  const parsed = parseCsv(text);
  if (parsed.length < 2) return [];
  const rows = parsed.slice(1);
  const contracts: ImpactCsvContract[] = [];
  for (const r of rows) {
    const [
      advertiserUrl,
      category,
      programIdStr,
      programName,
      contractStatus,
      trackingLink,
      allowsDeepLinkingStr,
      payout,
    ] = r;
    const programId = Number.parseInt(programIdStr ?? '', 10);
    contracts.push({
      advertiserUrl: advertiserUrl ?? '',
      category: category ?? '',
      programId,
      programName: programName ?? '',
      contractStatus: contractStatus ?? '',
      trackingLink: trackingLink ?? '',
      allowsDeepLinking: (allowsDeepLinkingStr ?? '').toLowerCase() === 'true',
      payout: payout ?? '',
    });
  }
  return contracts;
}

export function seedImpactOffersFromCsv(
  text: string,
  feePercent: number = DEFAULT_SYSTEM_FEE_PERCENT,
): {
  offers: ImpactOfferSeedDoc[];
  skipped: { programId: number; reason: string }[];
} {
  const offers: ImpactOfferSeedDoc[] = [];
  const skipped: { programId: number; reason: string }[] = [];
  for (const contract of impactContractsFromCsv(text)) {
    const built = buildImpactOfferSeed(contract, feePercent);
    if ('reason' in built) {
      skipped.push({
        programId: Number.isFinite(contract.programId) ? contract.programId : 0,
        reason: built.reason,
      });
      continue;
    }
    offers.push(built.offer);
  }
  return { offers, skipped };
}

/**
 * #3112: the seeds `--apply` writes. The member rate uses Fee Structure's
 * stored system fee, as payouts do; a missing or unusable fee falls back to
 * the 30% default (`resolveMemberRateFeePercent`).
 */
export function impactSeedsAtStoredFee(
  csvText: string,
  feeDoc: { system?: unknown } | null,
): ReturnType<typeof seedImpactOffersFromCsv> & { feePercent: number } {
  const feePercent = resolveMemberRateFeePercent(feeDoc?.system);
  return { ...seedImpactOffersFromCsv(csvText, feePercent), feePercent };
}
