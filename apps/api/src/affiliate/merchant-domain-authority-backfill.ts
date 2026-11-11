import mongoose from 'mongoose';
import { createHash } from 'node:crypto';
import { isIP } from 'node:net';
import { getDomain } from 'tldts';

import { ACTIVE_OFFER_FILTER } from 'src/offer/active-offer-filter';

export const MERCHANT_DOMAIN_AUTHORITY_MANIFEST_SCHEMA =
  'gogocash.merchant-domain-authority-manifest.v1';
const MERCHANT_DOMAIN_AUTHORITY_TARGET_PREFIX =
  'gogocash-mongo-target/v1:sha256:';
const MAX_REVIEW_REFERENCE_LENGTH = 512;
const REVIEW_REFERENCE_FINGERPRINT_CONTEXT =
  'gogocash/merchant-domain-authority/review-reference/v1\0';

type AuthoritySource = 'involve' | 'optimise' | 'accesstrade' | 'impact';
type CurrentDomainsState = 'absent' | 'empty';

export type MerchantDomainAuthorityManifest = {
  schema: typeof MERCHANT_DOMAIN_AUTHORITY_MANIFEST_SCHEMA;
  target_fingerprint: string;
  entries: Array<{
    _id: string;
    source: AuthoritySource;
    offer_id: number;
    merchant_id: number;
    merchant_domains: string[];
    expected_current_domains_state: CurrentDomainsState;
    expected_updated_at: string;
    review_reference: string;
  }>;
};

type InventoryRow = {
  _id: unknown;
  source?: unknown;
  offer_id?: unknown;
  merchant_id?: unknown;
  merchant_domains?: unknown;
  updatedAt?: unknown;
};

type AuthorityCollection = {
  find(
    filter: Record<string, unknown>,
    options: { projection: Record<string, 1> },
  ): { toArray(): Promise<InventoryRow[]> };
  findOne(filter: Record<string, unknown>): Promise<InventoryRow | null>;
  updateOne(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
  ): Promise<{ matchedCount?: number; modifiedCount?: number }>;
};

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

export function manifestChecksum(manifest: unknown): string {
  return createHash('sha256')
    .update(canonicalJson(manifest), 'utf8')
    .digest('hex');
}

/**
 * Review references remain inside the checksummed manifest but can be ticket
 * URLs or private evidence pointers. Receipts bind them without disclosing
 * their contents or any query-string credential.
 */
export function reviewReferenceFingerprint(reference: string): string {
  return createHash('sha256')
    .update(REVIEW_REFERENCE_FINGERPRINT_CONTEXT, 'utf8')
    .update(reference, 'utf8')
    .digest('hex');
}

/** Opaque, credential-free target binding for an operator-reviewed manifest. */
export async function mongoTargetFingerprint(database: {
  databaseName?: unknown;
  admin(): { command(command: { hello: 1 }): Promise<unknown> };
}): Promise<string> {
  const databaseName =
    typeof database.databaseName === 'string'
      ? database.databaseName.trim()
      : '';
  const hello = (await database.admin().command({ hello: 1 })) as {
    setName?: unknown;
    hosts?: unknown;
    passives?: unknown;
    arbiters?: unknown;
  };
  const setName = typeof hello.setName === 'string' ? hello.setName.trim() : '';
  const hosts = [hello.hosts, hello.passives, hello.arbiters]
    .flatMap((value) => (Array.isArray(value) ? value : []))
    .filter(
      (value): value is string =>
        typeof value === 'string' && Boolean(value.trim()),
    )
    .map((value) => value.trim().toLowerCase())
    .sort();
  const uniqueHosts = [...new Set(hosts)];
  if (!databaseName || !setName || uniqueHosts.length === 0) {
    throw new Error(
      'Mongo target topology and explicit database are required.',
    );
  }
  const digest = createHash('sha256')
    .update(
      canonicalJson({ databaseName, setName, hosts: uniqueHosts }),
      'utf8',
    )
    .digest('hex');
  return `${MERCHANT_DOMAIN_AUTHORITY_TARGET_PREFIX}${digest}`;
}

function normalizedHostname(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const host = value
    .trim()
    .toLowerCase()
    .replace(/^www\./, '');
  if (
    !host ||
    !/^[a-z0-9.-]+$/.test(host) ||
    host.includes('..') ||
    isIP(host)
  ) {
    return null;
  }
  return getDomain(host, { allowPrivateDomains: true }) ? host : null;
}

function canonicalDomains(value: unknown): {
  domains: string[];
  valid: boolean;
} {
  if (!Array.isArray(value)) return { domains: [], valid: false };
  const domains = value.map(normalizedHostname);
  if (domains.some((domain) => !domain)) return { domains: [], valid: false };
  return {
    domains: [...new Set(domains as string[])].sort(),
    valid: domains.length > 0,
  };
}

function sourceForInventory(value: unknown): AuthoritySource | null {
  if (value === undefined) return 'involve';
  return isAuthoritySource(value) ? value : null;
}

function isAuthoritySource(value: unknown): value is AuthoritySource {
  return (
    value === 'involve' ||
    value === 'optimise' ||
    value === 'accesstrade' ||
    value === 'impact'
  );
}

function isoDate(value: unknown): string | null {
  const date = value instanceof Date ? value : new Date(String(value));
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

function rawCurrentDomainsState(value: unknown): CurrentDomainsState | null {
  if (value === undefined) return 'absent';
  return Array.isArray(value) && value.length === 0 ? 'empty' : null;
}

function sameDomains(
  left: readonly string[],
  right: readonly string[],
): boolean {
  return (
    left.length === right.length &&
    left.every((domain, index) => domain === right[index])
  );
}

function authorityFilter() {
  return {
    ...ACTIVE_OFFER_FILTER,
    $or: [
      {
        source: mongoose.trusted({
          $in: ['involve', 'optimise', 'accesstrade', 'impact'],
        }),
      },
      { source: mongoose.trusted({ $exists: false }) },
    ],
  };
}

/**
 * Produces a URL-free review queue. This deliberately selects no tracking,
 * preview, or directory field; candidate merchant domains are never inferred.
 */
export async function inventoryMerchantDomainAuthorities(
  collection: Pick<AuthorityCollection, 'find'>,
) {
  const rows = await collection
    .find(authorityFilter(), {
      projection: {
        _id: 1,
        source: 1,
        offer_id: 1,
        merchant_id: 1,
        merchant_domains: 1,
        updatedAt: 1,
      },
    })
    .toArray();
  const offers = rows
    .map((row) => {
      const source = sourceForInventory(row.source);
      if (!source) return null;
      const domains = canonicalDomains(row.merchant_domains);
      const state = rawCurrentDomainsState(row.merchant_domains);
      const status = domains.valid
        ? 'covered'
        : state
          ? 'missing'
          : 'malformed';
      return {
        _id: String(row._id),
        source,
        offer_id: typeof row.offer_id === 'number' ? row.offer_id : null,
        merchant_id:
          typeof row.merchant_id === 'number' ? row.merchant_id : null,
        updated_at: isoDate(row.updatedAt),
        status,
        ...(state ? { expected_current_domains_state: state } : {}),
      };
    })
    .filter((row): row is NonNullable<typeof row> => row !== null)
    .sort((left, right) => left._id.localeCompare(right._id));
  return {
    schema: 'gogocash.merchant-domain-authority-inventory.v1',
    counts: {
      eligible: offers.length,
      covered: offers.filter((offer) => offer.status === 'covered').length,
      missing: offers.filter((offer) => offer.status === 'missing').length,
      malformed: offers.filter((offer) => offer.status === 'malformed').length,
    },
    offers,
  };
}

function assertManifest(manifest: MerchantDomainAuthorityManifest): void {
  if (manifest.schema !== MERCHANT_DOMAIN_AUTHORITY_MANIFEST_SCHEMA) {
    throw new Error('Merchant-domain manifest schema is not recognized.');
  }
  if (!isTargetFingerprint(manifest.target_fingerprint)) {
    throw new Error(
      'Merchant-domain manifest requires an opaque exact target fingerprint.',
    );
  }
  if (!Array.isArray(manifest.entries) || manifest.entries.length === 0) {
    throw new Error(
      'Merchant-domain manifest must contain at least one reviewed entry.',
    );
  }
  const identities = new Set<string>();
  for (const entry of manifest.entries) {
    if (!entry || typeof entry !== 'object') {
      throw new Error('Merchant-domain manifest entries must be objects.');
    }
    const identity = typeof entry._id === 'string' ? entry._id.trim() : '';
    if (!identity || entry._id !== identity || identities.has(identity))
      throw new Error(
        'Merchant-domain manifest has duplicate or missing offer _id.',
      );
    identities.add(identity);
    if (!isAuthoritySource(entry.source)) {
      throw new Error(
        'Merchant-domain manifest source must be a provider-backed source.',
      );
    }
    if (
      !Number.isSafeInteger(entry.offer_id) ||
      entry.offer_id <= 0 ||
      !Number.isSafeInteger(entry.merchant_id) ||
      entry.merchant_id <= 0
    ) {
      throw new Error(
        'Merchant-domain manifest requires numeric immutable offer and merchant identities.',
      );
    }
    const domains = canonicalDomains(entry.merchant_domains);
    if (!domains.valid)
      throw new Error(
        'Merchant-domain manifest allows hostname-only public domains, never URLs or tracking hosts.',
      );
    if (
      entry.expected_current_domains_state !== 'absent' &&
      entry.expected_current_domains_state !== 'empty'
    ) {
      throw new Error(
        'Merchant-domain manifest may backfill only an absent or empty reviewed allowlist.',
      );
    }
    if (!isoDate(entry.expected_updated_at))
      throw new Error(
        'Merchant-domain manifest requires the inventory updatedAt value.',
      );
    if (
      typeof entry.review_reference !== 'string' ||
      !entry.review_reference.trim() ||
      entry.review_reference.length > MAX_REVIEW_REFERENCE_LENGTH
    ) {
      throw new Error(
        `Merchant-domain manifest requires a non-empty review reference of at most ${MAX_REVIEW_REFERENCE_LENGTH} characters.`,
      );
    }
  }
}

function isTargetFingerprint(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    new RegExp(`^${MERCHANT_DOMAIN_AUTHORITY_TARGET_PREFIX}[a-f0-9]{64}$`).test(
      value,
    )
  );
}

function expectedSecondReview(target: string, checksum: string): string {
  return `merchant-domain-authority-apply:${target.slice(-12)}:${checksum.slice(0, 12)}`;
}

function sourceFilter(source: AuthoritySource) {
  return source === 'involve'
    ? {
        $or: [
          { source: 'involve' },
          { source: mongoose.trusted({ $exists: false }) },
        ],
      }
    : { source };
}

function domainsStateFilter(state: CurrentDomainsState) {
  return state === 'absent'
    ? { merchant_domains: mongoose.trusted({ $exists: false }) }
    : { merchant_domains: [] };
}

export async function applyReviewedMerchantDomainManifest(
  collection: Pick<AuthorityCollection, 'findOne' | 'updateOne'>,
  manifest: MerchantDomainAuthorityManifest,
  options: {
    apply?: boolean;
    actualTargetFingerprint: string;
    expectedTargetFingerprint?: string;
    expectedManifestChecksum?: string;
    secondReviewConfirmation?: string;
    toDatabaseId?: (id: string) => unknown;
  },
) {
  assertManifest(manifest);
  const checksum = manifestChecksum(manifest);
  if (
    !isTargetFingerprint(options.actualTargetFingerprint) ||
    options.actualTargetFingerprint !== manifest.target_fingerprint ||
    options.expectedTargetFingerprint !== manifest.target_fingerprint
  ) {
    throw new Error(
      'Apply requires the exact reviewed Mongo target fingerprint.',
    );
  }
  if (options.expectedManifestChecksum !== checksum) {
    throw new Error('Apply requires the exact reviewed manifest checksum.');
  }
  if (
    options.apply &&
    options.secondReviewConfirmation !==
      expectedSecondReview(manifest.target_fingerprint, checksum)
  ) {
    throw new Error('Apply requires the exact second-review confirmation.');
  }

  const planned: Array<{
    entry: MerchantDomainAuthorityManifest['entries'][number];
    targetDomains: string[];
    filter: Record<string, unknown>;
  }> = [];
  let idempotent = 0;
  for (const entry of manifest.entries) {
    const targetDomains = canonicalDomains(entry.merchant_domains).domains;
    const current = await collection.findOne({
      _id: options.toDatabaseId?.(entry._id) ?? entry._id,
    });
    if (
      !current ||
      sourceForInventory(current.source) !== entry.source ||
      current.offer_id !== entry.offer_id ||
      current.merchant_id !== entry.merchant_id
    ) {
      throw new Error(
        `Offer ${entry._id} no longer matches the reviewed immutable identity.`,
      );
    }
    const currentDomains = canonicalDomains(current.merchant_domains);
    if (
      currentDomains.valid &&
      sameDomains(currentDomains.domains, targetDomains)
    ) {
      idempotent += 1;
      continue;
    }
    if (
      current.merchant_domains !== undefined &&
      (!Array.isArray(current.merchant_domains) ||
        current.merchant_domains.length > 0)
    ) {
      throw new Error(
        `Offer ${entry._id} has a different non-empty merchant_domains allowlist; refusing overwrite.`,
      );
    }
    if (
      rawCurrentDomainsState(current.merchant_domains) !==
        entry.expected_current_domains_state ||
      isoDate(current.updatedAt) !== isoDate(entry.expected_updated_at)
    ) {
      throw new Error(
        `Offer ${entry._id} changed after inventory; refusing compare-and-set backfill.`,
      );
    }
    planned.push({
      entry,
      targetDomains,
      filter: {
        _id: options.toDatabaseId?.(entry._id) ?? entry._id,
        offer_id: entry.offer_id,
        merchant_id: entry.merchant_id,
        updatedAt: new Date(entry.expected_updated_at),
        ...sourceFilter(entry.source),
        ...domainsStateFilter(entry.expected_current_domains_state),
      },
    });
  }
  const receiptEntries = manifest.entries.map((entry) => ({
    _id: entry._id,
    source: entry.source,
    offer_id: entry.offer_id,
    merchant_id: entry.merchant_id,
    review_reference_fingerprint: reviewReferenceFingerprint(
      entry.review_reference,
    ),
  }));
  if (!options.apply) {
    return {
      mode: 'dry-run',
      manifest_checksum: checksum,
      would_apply: planned.length,
      applied: 0,
      idempotent,
      conflicted: 0,
      entries: receiptEntries,
    };
  }
  let applied = 0;
  for (const item of planned) {
    const result = await collection.updateOne(item.filter, {
      $set: { merchant_domains: item.targetDomains },
      $currentDate: { updatedAt: true },
    });
    if (result.matchedCount !== 1) {
      throw new Error(
        `Offer ${item.entry._id} changed during apply; compare-and-set did not match.`,
      );
    }
    applied += result.modifiedCount ?? 0;
  }
  return {
    mode: 'apply',
    manifest_checksum: checksum,
    would_apply: planned.length,
    applied,
    idempotent,
    conflicted: 0,
    entries: receiptEntries,
  };
}
