/**
 * Read-only preflight for the Brand ownership migration.
 *
 * A partner campaign name is deliberately not a canonical identity. The only
 * automatic candidate is a legacy GoGo-owned lookup slug that resolves to one
 * existing Brand and has no cross-network or display-name collision.
 */
export type LegacyBrandLinkageOffer = {
  id: string;
  brandId?: string | null;
  source?: string | null;
  lookupValue?: string | null;
  partnerDisplayName?: string | null;
  offerId?: number | null;
  merchantId?: number | null;
};

export type CanonicalBrandLinkageBrand = {
  id: string;
  slug: string;
  name: string;
};

export type BrandLinkageReviewReason =
  | 'missing_legacy_slug'
  | 'cross_network_collision'
  | 'partner_name_collision'
  | 'missing_canonical_brand'
  | 'duplicate_canonical_brand';

export type BrandLinkageProposal = {
  offerId: string;
  brandId: string;
  slug: string;
  source: string;
};

export type BrandLinkageReviewCandidate = {
  offerId: string;
  slug: string | null;
  source: string;
  partnerDisplayName: string | null;
  reason: BrandLinkageReviewReason;
};

export type BrandLinkageAudit = {
  alreadyLinked: number;
  autoLink: BrandLinkageProposal[];
  review: BrandLinkageReviewCandidate[];
};

const COUNTRY_SUFFIX = /_(th|sg|id|my|ph|vn|us|uk|gb|au|jp|kr|tw|hk|in)$/i;

function normalizedText(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().replace(/\s+/g, ' ').toLocaleLowerCase();
  return normalized || null;
}

/** Legacy lookup values are GoGo-owned route keys, unlike partner names. */
export function legacyLookupSlug(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const candidate = value
    .trim()
    .toLocaleLowerCase()
    .replace(COUNTRY_SUFFIX, '');
  return /^[a-z0-9]+(?:_[a-z0-9]+)*$/.test(candidate) ? candidate : null;
}

function sourceOf(offer: LegacyBrandLinkageOffer): string {
  return normalizedText(offer.source) ?? 'legacy-unknown';
}

function reviewRows(
  rows: LegacyBrandLinkageOffer[],
  slug: string | null,
  reason: BrandLinkageReviewReason,
): BrandLinkageReviewCandidate[] {
  return rows.map((offer) => ({
    offerId: offer.id,
    slug,
    source: sourceOf(offer),
    partnerDisplayName: normalizedText(offer.partnerDisplayName),
    reason,
  }));
}

/**
 * Builds an auditable, non-mutating migration plan. A human mapping is
 * required for every entry in `review`; this function never converts a name
 * coincidence into a Brand relation.
 */
export function auditBrandLinkage(
  offers: LegacyBrandLinkageOffer[],
  brands: CanonicalBrandLinkageBrand[],
): BrandLinkageAudit {
  const brandBySlug = new Map<string, CanonicalBrandLinkageBrand[]>();
  for (const brand of brands) {
    const slug = legacyLookupSlug(brand.slug);
    if (!slug) continue;
    const existing = brandBySlug.get(slug) ?? [];
    existing.push(brand);
    brandBySlug.set(slug, existing);
  }

  const groups = new Map<string, LegacyBrandLinkageOffer[]>();
  const review: BrandLinkageReviewCandidate[] = [];
  let alreadyLinked = 0;
  for (const offer of offers) {
    if (offer.brandId) {
      alreadyLinked += 1;
      continue;
    }
    const slug = legacyLookupSlug(offer.lookupValue);
    if (!slug) {
      review.push(...reviewRows([offer], null, 'missing_legacy_slug'));
      continue;
    }
    const group = groups.get(slug) ?? [];
    group.push(offer);
    groups.set(slug, group);
  }

  const autoLink: BrandLinkageProposal[] = [];
  for (const [slug, rows] of groups) {
    const sources = new Set(rows.map(sourceOf));
    const names = new Set(
      rows
        .map((row) => normalizedText(row.partnerDisplayName))
        .filter((name): name is string => name !== null),
    );
    if (sources.size > 1) {
      review.push(...reviewRows(rows, slug, 'cross_network_collision'));
      continue;
    }
    if (names.size > 1) {
      review.push(...reviewRows(rows, slug, 'partner_name_collision'));
      continue;
    }
    const candidates = brandBySlug.get(slug) ?? [];
    if (candidates.length === 0) {
      review.push(...reviewRows(rows, slug, 'missing_canonical_brand'));
      continue;
    }
    if (candidates.length > 1) {
      review.push(...reviewRows(rows, slug, 'duplicate_canonical_brand'));
      continue;
    }
    const [brand] = candidates;
    for (const row of rows) {
      autoLink.push({
        offerId: row.id,
        brandId: brand.id,
        slug,
        source: sourceOf(row),
      });
    }
  }

  return {
    alreadyLinked,
    autoLink: autoLink.sort((left, right) =>
      left.offerId.localeCompare(right.offerId),
    ),
    review: review.sort((left, right) =>
      left.offerId.localeCompare(right.offerId),
    ),
  };
}
