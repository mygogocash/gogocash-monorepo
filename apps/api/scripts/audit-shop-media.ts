/**
 * READ-ONLY report of live shops that customers see with no logo and/or no
 * cover (#2838).
 *
 * WHY THIS EXISTS: on 27 Sep 2026, 46 of 177 live shops came back from the
 * public API with all six image fields empty. The API drops any image not on
 * the trusted media origin (`trustedMediaUrl`: `R2_PUBLIC_BASE_URL`, default
 * media.gogocash.co), so from outside nobody can tell which stored reference
 * was refused, or whether nothing was stored at all. This script reads the
 * rows and answers that per shop, with the admin link an operator uploads
 * through.
 *
 * "Missing" uses the same projection as `GET /offer`
 * (`projectIntegrationWithBrandPresentation`) and the same trust check, so run
 * it with the target API's media settings. For production that is
 * `R2_PUBLIC_BASE_URL=https://media.gogocash.co R2_TRUSTED_EXTRA_ORIGINS=`;
 * the script warns on stderr when this environment trusts different origins.
 *
 * Opens no write path: it receives only the read-only audit facade (`find`),
 * refuses write flags, and has no --apply. There is no automatic fix: Involve
 * CDN, Drive and staging references are not GoGo-owned media, so the fix is an
 * admin upload on the shop (or its Brand) page.
 *
 * Output, per shop: customer name, partner name, countries, what is missing,
 * the kind of every stored reference (trusted, involve_cdn, media_staging,
 * gcs, drive_id, untrusted_url, empty), next step, and the admin link.
 * Catalogue data only: no member data, and the URI is never printed.
 *
 * Usage (production: a READ-ONLY user):
 *   MONGO_URI='<read-only uri>' npm run audit:shop-media
 *   MONGO_URI='<read-only uri>' npm run audit:shop-media -- --csv > shops.csv
 *   ... -- --admin-origin=https://admin-staging.gogocash.co
 */

import 'dotenv/config';

import mongoose from 'mongoose';

import { ACTIVE_OFFER_FILTER } from '../src/offer/active-offer-filter';
import {
  type AuditBrand,
  type AuditOffer,
  auditShopMedia,
  describeShopMediaTrust,
  type ShopMediaAuditRow,
  summarizeShopMediaAudit,
} from '../src/offer/shop-media-audit';
import {
  parseReadOnlyAuditArgs,
  ReadOnlyAuditUsageError,
  runReadOnlyAuditCli,
  type ReadOnlyAuditDb,
} from './read-only-audit-cli';

/** Exactly the shops the public API serves. */
export const LIVE_SHOP_FILTER = ACTIVE_OFFER_FILTER;

const DEFAULT_ADMIN_ORIGIN = 'https://admin.gogocash.co';
const VALUE_OPTIONS = ['admin-origin'];
const BOOLEAN_OPTIONS = ['csv'];

export type ShopMediaAuditArgs = {
  help: boolean;
  adminOrigin: string;
  format: 'json' | 'csv';
};

function parseAdminOrigin(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new ReadOnlyAuditUsageError(
      `--admin-origin must be an https URL, got "${value}"`,
    );
  }
  if (url.protocol !== 'https:') {
    throw new ReadOnlyAuditUsageError(
      `--admin-origin must be an https URL, got "${value}"`,
    );
  }
  return url.origin;
}

function toShopMediaAuditArgs(
  parsed: ReturnType<typeof parseReadOnlyAuditArgs>,
): ShopMediaAuditArgs {
  const csv = parsed.flags.has('csv');
  if (csv && parsed.json) {
    throw new ReadOnlyAuditUsageError('Pass --csv or --json, not both.');
  }
  const origins = parsed.values['admin-origin'] ?? [];
  if (origins.length > 1) {
    throw new ReadOnlyAuditUsageError('Pass --admin-origin at most once.');
  }
  return {
    help: parsed.help,
    adminOrigin: origins.length
      ? parseAdminOrigin(origins[0])
      : DEFAULT_ADMIN_ORIGIN,
    format: csv ? 'csv' : 'json',
  };
}

/** Parse and validate; throws `ReadOnlyAuditUsageError` on a write or unknown flag. */
export function parseShopMediaAuditArgs(
  argv: readonly string[],
): ShopMediaAuditArgs {
  return toShopMediaAuditArgs(
    parseReadOnlyAuditArgs(argv, VALUE_OPTIONS, BOOLEAN_OPTIONS),
  );
}

// A cell starting with one of these opens as a formula in a spreadsheet.
// Names come from partner feeds, so prefix a quote to keep them as text.
const CSV_FORMULA_TRIGGER = /^[=+\-@\t\r]/;

function csvCell(value: string | number | null): string {
  let cell = value === null ? '' : String(value);
  if (typeof value === 'string' && CSV_FORMULA_TRIGGER.test(cell)) {
    cell = `'${cell}`;
  }
  return /[",\s]/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell;
}

export function toShopMediaCsv(rows: readonly ShopMediaAuditRow[]): string {
  const header = [
    'offer_id',
    'name',
    'partner_name',
    'countries',
    'source',
    'missing',
    'stored_refs',
    'next_step',
    'admin_offer_url',
    'brand_id',
  ].join(',');
  const lines = rows.map((row) =>
    [
      csvCell(row.offer_id),
      csvCell(row.name),
      csvCell(row.partner_name),
      csvCell(row.countries),
      csvCell(row.source),
      csvCell(row.missing.join('+')),
      csvCell(
        Object.entries(row.raw_kinds)
          .filter(([, kind]) => kind !== 'empty')
          .map(([field, kind]) => `${field}=${kind}`)
          .join(' '),
      ),
      csvCell(row.next_step),
      csvCell(row.admin_offer_url),
      csvCell(row.brand_id),
    ].join(','),
  );
  return `${[header, ...lines].join('\n')}\n`;
}

const OFFER_PROJECTION = {
  _id: 1,
  offer_id: 1,
  source: 1,
  brand_id: 1,
  offer_name: 1,
  offer_name_display: 1,
  countries: 1,
  logo: 1,
  logo_desktop: 1,
  logo_mobile: 1,
  logo_circle: 1,
  banner: 1,
  banner_mobile: 1,
  logo_asset: 1,
  banner_asset: 1,
} as const;

const BRAND_PROJECTION = {
  _id: 1,
  brand_name: 1,
  logo: 1,
  logo_circle: 1,
  banner: 1,
  logo_asset: 1,
  logo_circle_asset: 1,
  banner_asset: 1,
} as const;

export type ShopMediaAuditResult = {
  summary: ReturnType<typeof summarizeShopMediaAudit> & {
    media_trust: ReturnType<typeof describeShopMediaTrust>;
  };
  shops: ShopMediaAuditRow[];
};

export async function runShopMediaAudit(
  db: ReadOnlyAuditDb,
  options: { adminOrigin: string },
): Promise<ShopMediaAuditResult> {
  const offers = await db
    .collection('offers')
    .find(LIVE_SHOP_FILTER, OFFER_PROJECTION, { sort: { offer_id: 1 } })
    .toArray();
  const brandIds = [
    ...new Set(
      offers
        .map((offer) => offer.brand_id)
        .filter((id) => id != null && id !== '')
        .map((id) => String(id)),
    ),
  ]
    .filter((id) => mongoose.Types.ObjectId.isValid(id))
    .map((id) => new mongoose.Types.ObjectId(id));
  // Disabled Brands are ignored by the API projection, so here too.
  const brands = brandIds.length
    ? await db
        .collection('brands')
        .find(
          { _id: { $in: brandIds }, disabled: { $ne: true } },
          BRAND_PROJECTION,
        )
        .toArray()
    : [];
  const brandById = new Map(brands.map((brand) => [String(brand._id), brand]));

  const shops: ShopMediaAuditRow[] = [];
  for (const offer of offers) {
    const brand =
      offer.brand_id != null
        ? brandById.get(String(offer.brand_id))
        : undefined;
    const row = auditShopMedia(
      offer as AuditOffer,
      brand as AuditBrand | undefined,
      { adminOrigin: options.adminOrigin },
    );
    if (row) shops.push(row);
  }
  return {
    summary: {
      ...summarizeShopMediaAudit(offers.length, shops),
      media_trust: describeShopMediaTrust(),
    },
    shops,
  };
}

export function formatShopMediaAudit(
  result: ShopMediaAuditResult,
  format: 'json' | 'csv',
): string {
  if (format === 'csv') {
    // console.log adds the final newline.
    return toShopMediaCsv(result.shops).replace(/\n$/, '');
  }
  return JSON.stringify(
    { audit: 'shop-media', issue: 2838, ...result },
    null,
    2,
  );
}

/** A stderr warning when this process would not judge media like production. */
export function shopMediaTrustWarning(
  trust: ReturnType<typeof describeShopMediaTrust>,
): string | null {
  if (trust.production_media_origin_trusted && !trust.staging_bucket_trusted) {
    return null;
  }
  return [
    'audit-shop-media: WARNING this environment does not trust media like production',
    `(media.gogocash.co trusted: ${trust.production_media_origin_trusted}, media-staging trusted: ${trust.staging_bucket_trusted}).`,
    'For a production report run with R2_PUBLIC_BASE_URL=https://media.gogocash.co R2_TRUSTED_EXTRA_ORIGINS=',
  ].join(' ');
}

const USAGE = `Usage: npm run audit:shop-media -- [--csv | --json] [--admin-origin=https://admin.gogocash.co]

Read-only dry run for #2838. Lists each live shop the public API serves with
no logo and/or no cover, the kind of every stored media reference (trusted,
involve_cdn, media_staging, gcs, drive_id, untrusted_url, empty), the next
step (upload, rehost_from_staging, name_and_upload) and its admin link.
JSON by default; --csv for a spreadsheet. Never writes; write flags are
refused.

Requires MONGO_URI (use a read-only user). For production also set
R2_PUBLIC_BASE_URL=https://media.gogocash.co and R2_TRUSTED_EXTRA_ORIGINS=
(empty) so "trusted" matches what production serves. Exit codes: 0 ok,
1 runtime error, 2 usage/config.`;

export function runShopMediaAuditCli(argv: readonly string[]): Promise<void> {
  return runReadOnlyAuditCli({
    name: 'audit-shop-media',
    argv,
    usage: USAGE,
    valueOptions: VALUE_OPTIONS,
    booleanOptions: BOOLEAN_OPTIONS,
    validate: (parsed) => void toShopMediaAuditArgs(parsed),
    run: async (db, parsed) => {
      const args = toShopMediaAuditArgs(parsed);
      const warning = shopMediaTrustWarning(describeShopMediaTrust());
      if (warning) console.error(warning);
      const result = await runShopMediaAudit(db, {
        adminOrigin: args.adminOrigin,
      });
      return formatShopMediaAudit(result, args.format);
    },
  });
}

if (require.main === module) {
  void runShopMediaAuditCli(process.argv.slice(2));
}
