/**
 * READ-ONLY report of live shops that customers see with no logo and/or no
 * cover (#2838).
 *
 * WHY THIS EXISTS: on 27 Sep 2026, 46 of 177 live shops came back from the
 * public API with all six image fields empty. The API drops any image not on
 * the trusted media origin (`R2_PUBLIC_BASE_URL`, default media.gogocash.co),
 * so from outside nobody can tell which stored reference was refused, or
 * whether nothing was stored at all. This script reads the rows and answers
 * that per shop, with the admin link an operator uploads through.
 *
 * "Missing" uses the same projection as `GET /offer`
 * (`projectIntegrationWithBrandPresentation`), so run it with the same
 * `R2_PUBLIC_BASE_URL` / `R2_TRUSTED_EXTRA_ORIGINS` as the target API.
 *
 * Opens no write path: `find` only, no --apply. There is no automatic fix:
 * Involve CDN, Drive and staging references are not GoGo-owned media, so the
 * fix is an admin upload on the shop (or its Brand) page.
 *
 * Output, per shop: customer name, partner name, countries, what is missing,
 * the kind of every stored reference (involve_cdn, media_staging, gcs,
 * drive_id, untrusted_url, empty), next step, and the admin link.
 *
 * Usage:
 *   MONGO_URI='<read-only uri>' npm run audit:shop-media
 *   MONGO_URI='<read-only uri>' npm run audit:shop-media -- --csv > shops.csv
 *   ... -- --admin-origin=https://admin-staging.gogocash.co
 */
import 'dotenv/config';
import mongoose from 'mongoose';

import { ACTIVE_OFFER_FILTER } from '../src/offer/active-offer-filter';
import {
  auditShopMedia,
  type ShopMediaAuditRow,
  summarizeShopMediaAudit,
} from '../src/offer/shop-media-audit';
import { scriptMongoAppNameOption } from '../src/common/mongo-app-name';

export const LIVE_SHOP_FILTER = ACTIVE_OFFER_FILTER;

const DEFAULT_ADMIN_ORIGIN = 'https://admin.gogocash.co';
const WRITE_FLAGS = new Set(['--apply', '--confirm', '--confirm-target']);

export type ShopMediaAuditArgs = {
  adminOrigin: string;
  format: 'json' | 'csv';
};

export function parseShopMediaAuditArgs(
  argv: readonly string[],
): ShopMediaAuditArgs {
  const args: ShopMediaAuditArgs = {
    adminOrigin: DEFAULT_ADMIN_ORIGIN,
    format: 'json',
  };
  for (const arg of argv) {
    const flag = arg.split('=')[0];
    if (WRITE_FLAGS.has(flag)) {
      throw new Error(
        `${flag}: audit:shop-media is read-only and has no write mode. Upload media in admin.`,
      );
    }
    if (arg === '--csv') {
      args.format = 'csv';
    } else if (arg === '--json') {
      args.format = 'json';
    } else if (flag === '--admin-origin') {
      const value = arg.slice('--admin-origin='.length);
      let url: URL;
      try {
        url = new URL(value);
      } catch {
        throw new Error(`--admin-origin must be an https URL, got "${value}"`);
      }
      if (url.protocol !== 'https:') {
        throw new Error(`--admin-origin must be an https URL, got "${value}"`);
      }
      args.adminOrigin = url.origin;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return args;
}

function csvCell(value: string | number | null): string {
  if (value === null) return '';
  const textValue = String(value);
  return /[",\n\s]/.test(textValue)
    ? `"${textValue.replace(/"/g, '""')}"`
    : textValue;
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
};

const BRAND_PROJECTION = {
  _id: 1,
  brand_name: 1,
  logo: 1,
  logo_circle: 1,
  banner: 1,
  logo_asset: 1,
  logo_circle_asset: 1,
  banner_asset: 1,
};

async function main() {
  const args = parseShopMediaAuditArgs(process.argv.slice(2));
  const uri = process.env.MONGO_URI;
  if (!uri) {
    throw new Error('MONGO_URI is required');
  }

  await mongoose.connect(uri, scriptMongoAppNameOption('audit-shop-media'));
  try {
    const db = mongoose.connection.db;
    if (!db) {
      throw new Error('Mongo connection failed');
    }
    const offers = await db
      .collection('offers')
      .find(LIVE_SHOP_FILTER, { projection: OFFER_PROJECTION })
      .sort({ offer_id: 1 })
      .toArray();
    const brandIds = [
      ...new Set(
        offers
          .map((offer) => offer.brand_id)
          .filter((id) => id != null)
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
            { projection: BRAND_PROJECTION },
          )
          .toArray()
      : [];
    const brandById = new Map(
      brands.map((brand) => [String(brand._id), brand]),
    );

    const rows: ShopMediaAuditRow[] = [];
    for (const offer of offers) {
      const brand =
        offer.brand_id != null
          ? brandById.get(String(offer.brand_id))
          : undefined;
      const row = auditShopMedia(offer as never, brand as never, {
        adminOrigin: args.adminOrigin,
      });
      if (row) rows.push(row);
    }

    if (args.format === 'csv') {
      process.stdout.write(toShopMediaCsv(rows));
      return;
    }
    console.log(
      JSON.stringify(
        {
          summary: summarizeShopMediaAudit(offers.length, rows),
          shops: rows,
        },
        null,
        2,
      ),
    );
  } finally {
    await mongoose.disconnect();
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
