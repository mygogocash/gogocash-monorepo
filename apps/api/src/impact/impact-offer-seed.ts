import { isTrustedImpactTrackingLink } from 'src/affiliate/tracking-link-authority';
import { safeTrackingUrlOrNull } from 'src/offer/safe-tracking-link';

/**
 * Portal CSV → Offer seed for Impact Active contracts.
 *
 * Inserts are review candidates (`pending_review` + `disabled: true`), never
 * customer-Live. Tracking link and advertiser URL stay distinct: the Impact
 * hop is `tracking_link`; the merchant site is `preview_url` / merchant_domains.
 */

const IMPACT_TRACKING_HOST_SUFFIXES = [
  'sjv.io',
  'pxf.io',
  '7eer.net',
  'evyy.net',
  'impact.com',
] as const;

/** GOGO HOLDING partner id baked into every My Brands tracking URL. */
const IMPACT_PARTNER_ACCOUNT_SID = '6999675';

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

/**
 * Impact click URLs are `/c/{accountSid}/{adId}/{programId}` on either a
 * shared hop host or a brand vanity domain (zlvv.net, advertiser CNAMEs).
 * Portal CSV rows for this account carry that path; trusting it does not
 * widen mint to arbitrary hosts.
 */
function isImpactAccountClickUrl(url: string): boolean {
  const safe = safeTrackingUrlOrNull(url);
  if (!safe) return false;
  try {
    const parsed = new URL(safe);
    return new RegExp(`^/c/${IMPACT_PARTNER_ACCOUNT_SID}/\\d+/\\d+`).test(
      parsed.pathname,
    );
  } catch {
    return false;
  }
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
} {
  if (!payoutText.trim()) {
    return { minRate: 0, maxRate: 0, rateLabel: '0%' };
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
    };
  }
  return { minRate: 0, maxRate: 0, rateLabel: payoutText.slice(0, 30) };
}

export function buildImpactOfferSeed(
  input: ImpactCsvContract,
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
  if (
    !isTrustedImpactTrackingLink(tracking) &&
    !isImpactAccountClickUrl(tracking)
  ) {
    return { ok: false, reason: 'untrusted_tracking_host' };
  }

  const advertiser = safeTrackingUrlOrNull(input.advertiserUrl);
  const merchantDomain = advertiser
    ? merchantDomainFromAdvertiserUrl(advertiser)
    : null;
  const { minRate } = parseImpactPayoutRate(input.payout);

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
  if (minRate > 0) {
    offer.commission_store = minRate;
  }
  return { ok: true, offer };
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

export function seedImpactOffersFromCsv(text: string): {
  offers: ImpactOfferSeedDoc[];
  skipped: { programId: number; reason: string }[];
} {
  const offers: ImpactOfferSeedDoc[] = [];
  const skipped: { programId: number; reason: string }[] = [];
  for (const contract of impactContractsFromCsv(text)) {
    const built = buildImpactOfferSeed(contract);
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
