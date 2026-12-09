/**
 * Apply an approved Offer-to-Brand linkage mapping.
 *
 * Run the audit first, create missing canonical Brands through the admin UI,
 * review every ambiguous row, then dry-run this command with the reviewed JSON
 * mapping. Apply is deliberately explicit and never derives Brand identity,
 * copy, categories, or media from an affiliate provider.
 */
import { createHash, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { ClientSession, MongoClient, ObjectId } from 'mongodb';
import pg, { type Pool, type PoolClient } from 'pg';
import {
  applyBrandLinkageRollout,
  parseReviewedBrandLinkageMapping,
  planBrandLinkageRollout,
  type ActiveBrandIntegration,
  type BrandLinkageRolloutPort,
  type RolloutLinkageOffer,
  type TopBrandEntrySnapshot,
} from '../src/brand/brand-linkage-rollout.ts';

const WEAK_PG_SSLMODES = new Set(['disable', 'allow', 'prefer']);

function resolveDataStore(
  env: Readonly<Record<string, string | undefined>>,
): 'mongo' | 'postgres' {
  const raw = String(env.DATA_STORE ?? '')
    .trim()
    .toLowerCase();
  if (!raw || raw === 'mongo') return 'mongo';
  if (raw === 'postgres') return 'postgres';
  throw new Error('DATA_STORE must be "mongo" or "postgres".');
}

function describePgTarget(uri: string | undefined): string {
  const trimmed = String(uri ?? '').trim();
  if (!trimmed) {
    throw new Error('POSTGRES_URL is required when DATA_STORE=postgres.');
  }
  if (!/^postgres(?:ql)?:\/\//i.test(trimmed)) {
    throw new Error(
      'POSTGRES_URL is not a valid postgres:// connection string.',
    );
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(
      'POSTGRES_URL is not a valid postgres:// connection string.',
    );
  }
  for (const [name, value] of parsed.searchParams) {
    const lowerName = String(name).toLowerCase();
    const lowerVal = String(value).trim().toLowerCase();
    if (lowerName === 'sslmode' && WEAK_PG_SSLMODES.has(lowerVal)) {
      throw new Error(
        'POSTGRES_URL weakens or disables TLS (sslmode). Remove that option.',
      );
    }
    if (
      lowerName === 'sslrejectunauthorized' &&
      (lowerVal === 'false' || lowerVal === '0')
    ) {
      throw new Error(
        'POSTGRES_URL disables TLS certificate verification. Remove that option.',
      );
    }
  }
  let database = '';
  try {
    database = decodeURIComponent(parsed.pathname.replace(/^\/+/, '')).trim();
  } catch {
    database = '';
  }
  if (!database || database.includes('/')) {
    throw new Error('POSTGRES_URL does not name a single database cleanly.');
  }
  const host = parsed.hostname.toLowerCase().replace(/\.$/, '');
  if (!host) {
    throw new Error(
      'POSTGRES_URL is not a valid postgres:// connection string.',
    );
  }
  return `${host}:${parsed.port || '5432'}/${database}`;
}

function normalizeHexId(value: string, label: string): string {
  if (!/^[a-f\d]{24}$/i.test(value)) {
    throw new Error(`${label} must be a 24-character hex id.`);
  }
  return value.toLowerCase();
}

function newPgHexId(): string {
  return randomBytes(12).toString('hex');
}

export type ApplyBrandLinkageDeps = {
  log?: (line: string) => void;
  connectPg?: (uri: string) => Promise<Pool>;
};

type Arguments = {
  apply: boolean;
  mappingFile: string;
  confirmTarget?: string;
  confirmMappingSha256?: string;
  confirmAuditReviewed: boolean;
};

function argument(argv: string[], name: string): string | undefined {
  return argv
    .find((value) => value.startsWith(`--${name}=`))
    ?.slice(name.length + 3);
}

export function parseArguments(argv: string[]): Arguments {
  const apply = argv.includes('--apply');
  if (apply && argv.includes('--dry-run')) {
    throw new Error('Choose either --apply or --dry-run, not both.');
  }
  const allowed = new Set(['--apply', '--dry-run', '--confirm-audit-reviewed']);
  for (const value of argv) {
    if (
      allowed.has(value) ||
      value.startsWith('--mapping-file=') ||
      value.startsWith('--confirm-target=') ||
      value.startsWith('--confirm-mapping-sha256=')
    ) {
      continue;
    }
    throw new Error(`Unknown argument ${value}.`);
  }
  const mappingFile = argument(argv, 'mapping-file');
  if (!mappingFile) {
    throw new Error('A reviewed --mapping-file=<path> is required.');
  }
  return {
    apply,
    mappingFile,
    confirmTarget: argument(argv, 'confirm-target'),
    confirmMappingSha256: argument(argv, 'confirm-mapping-sha256'),
    confirmAuditReviewed: argv.includes('--confirm-audit-reviewed'),
  };
}

function sanitizedTarget(uri: string): string {
  const match = /^mongodb(?:\+srv)?:\/\/([^/?]+)(?:\/([^?]*))?(?:\?.*)?$/i.exec(
    uri.trim(),
  );
  if (!match || !match[2]?.trim()) {
    throw new Error('MONGO_URI must contain an explicit database name.');
  }
  return `${match[1].slice(match[1].lastIndexOf('@') + 1).toLowerCase()}/${decodeURIComponent(match[2]).trim()}`;
}

function mappingSha256(raw: string): string {
  return createHash('sha256').update(raw).digest('hex');
}

function objectId(value: string, label: string): ObjectId {
  if (!/^[a-f\d]{24}$/i.test(value)) {
    throw new Error(`${label} must be a 24-character Mongo ObjectId.`);
  }
  return new ObjectId(value);
}

function normalizedTopBrandEntries(
  value: unknown,
): TopBrandEntrySnapshot[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.map((entry, index) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error(`Top Brand entry ${index} is malformed.`);
    }
    const row = entry as Record<string, unknown>;
    if (typeof row.offerId !== 'string' || !row.offerId.trim()) {
      throw new Error(`Top Brand entry ${index} has no offerId.`);
    }
    return {
      ...row,
      offerId: row.offerId,
      ...(typeof row.brandId === 'string' ? { brandId: row.brandId } : {}),
    };
  });
}

function mongoPort(
  client: MongoClient,
): BrandLinkageRolloutPort<ClientSession> {
  const db = client.db();
  const offers = db.collection('offers');
  const brands = db.collection('brands');
  const routes = db.collection('brand_routes');
  const topBrands = db.collection('topbrandconfigs');
  return {
    async withTransaction<T>(work: (session: ClientSession) => Promise<T>) {
      const session = client.startSession();
      try {
        let result: T | undefined;
        await session.withTransaction(
          async () => {
            result = await work(session);
          },
          {
            readConcern: { level: 'snapshot' },
            writeConcern: { w: 'majority' },
            readPreference: 'primary',
          },
        );
        if (result === undefined) {
          throw new Error('Brand linkage transaction returned no result.');
        }
        return result;
      } finally {
        await session.endSession();
      }
    },
    async ensureActiveBrand(brandId, session) {
      const brand = await brands.findOne(
        { _id: objectId(brandId, 'brandId'), disabled: { $ne: true } },
        { session, projection: { _id: 1 } },
      );
      if (!brand) {
        throw new Error(
          `Canonical Brand ${brandId} does not exist or is disabled.`,
        );
      }
    },
    async linkOffer(offerId, brandId, session) {
      const offerObjectId = objectId(offerId, 'offerId');
      const brandObjectId = objectId(brandId, 'brandId');
      const linked = await offers.updateOne(
        {
          _id: offerObjectId,
          $or: [{ brand_id: { $exists: false } }, { brand_id: null }],
        },
        { $set: { brand_id: brandObjectId, updatedAt: new Date() } },
        { session },
      );
      if (linked.modifiedCount === 1) return 'linked';
      const current = await offers.findOne(
        { _id: offerObjectId },
        { session, projection: { brand_id: 1 } },
      );
      if (String(current?.brand_id ?? '') === brandId) return 'already-linked';
      throw new Error(
        `Offer ${offerId} was concurrently linked to another Brand.`,
      );
    },
    async listActiveBrandIntegrations(brandId, session) {
      const rows = await offers
        .find(
          {
            brand_id: objectId(brandId, 'brandId'),
            disabled: { $ne: true },
            status: { $nin: ['pending_review', 'rejected'] },
            partner_availability: { $ne: 'unavailable' },
          },
          { session, projection: { _id: 1, countries: 1 } },
        )
        .toArray();
      return rows.map((row): ActiveBrandIntegration => ({
        offerId: String(row._id),
        countries: typeof row.countries === 'string' ? row.countries : null,
      }));
    },
    async upsertInitialRoute(brandId, integrationId, country, session) {
      const now = new Date();
      await routes.updateOne(
        {
          brand_id: objectId(brandId, 'brandId'),
          integration_id: objectId(integrationId, 'integrationId'),
          country,
        },
        {
          $setOnInsert: {
            brand_id: objectId(brandId, 'brandId'),
            integration_id: objectId(integrationId, 'integrationId'),
            country,
            priority: 1000,
            enabled: true,
            createdAt: now,
            updatedAt: now,
          },
        },
        { upsert: true, session },
      );
    },
    async setRoutePriorityMode(brandId, session) {
      await brands.updateOne(
        { _id: objectId(brandId, 'brandId') },
        { $set: { route_mode: 'route-priority', updatedAt: new Date() } },
        { session },
      );
    },
    async loadTopBrandConfig(session) {
      const config = await topBrands.findOne(
        {},
        {
          session,
          projection: { _id: 1, brands: 1, brandsDesktop: 1, brandsMobile: 1 },
        },
      );
      if (!config) return null;
      return {
        id: String(config._id),
        ...(Array.isArray(config.brands)
          ? { brands: normalizedTopBrandEntries(config.brands) }
          : {}),
        ...(Array.isArray(config.brandsDesktop)
          ? { brandsDesktop: normalizedTopBrandEntries(config.brandsDesktop) }
          : {}),
        ...(Array.isArray(config.brandsMobile)
          ? { brandsMobile: normalizedTopBrandEntries(config.brandsMobile) }
          : {}),
      };
    },
    async saveTopBrandConfig(config, session) {
      await topBrands.updateOne(
        { _id: objectId(config.id, 'topBrandConfig.id') },
        {
          $set: {
            ...(config.brands ? { brands: config.brands } : {}),
            ...(config.brandsDesktop
              ? { brandsDesktop: config.brandsDesktop }
              : {}),
            ...(config.brandsMobile
              ? { brandsMobile: config.brandsMobile }
              : {}),
            updatedAt: new Date(),
          },
        },
        { session },
      );
    },
  };
}

async function loadRolloutRows(client: MongoClient) {
  const db = client.db();
  const [offers, brands] = await Promise.all([
    db
      .collection('offers')
      .find(
        {},
        {
          projection: {
            _id: 1,
            brand_id: 1,
            source: 1,
            lookup_value: 1,
            partner_display_name: 1,
            offer_name: 1,
            offer_id: 1,
            merchant_id: 1,
            countries: 1,
            disabled: 1,
            status: 1,
            partner_availability: 1,
          },
        },
      )
      .toArray(),
    db
      .collection('brands')
      .find({}, { projection: { _id: 1, brand_slug: 1, brand_name: 1 } })
      .toArray(),
  ]);
  return {
    offers: offers.map((offer): RolloutLinkageOffer => ({
      id: String(offer._id),
      brandId: offer.brand_id ? String(offer.brand_id) : null,
      source: typeof offer.source === 'string' ? offer.source : null,
      lookupValue:
        typeof offer.lookup_value === 'string' ? offer.lookup_value : null,
      partnerDisplayName:
        typeof offer.partner_display_name === 'string'
          ? offer.partner_display_name
          : typeof offer.offer_name === 'string'
            ? offer.offer_name
            : null,
      offerId: typeof offer.offer_id === 'number' ? offer.offer_id : null,
      merchantId:
        typeof offer.merchant_id === 'number' ? offer.merchant_id : null,
      countries: typeof offer.countries === 'string' ? offer.countries : null,
      disabled: offer.disabled === true,
      status:
        offer.status === 'pending_review' ||
        offer.status === 'approved' ||
        offer.status === 'rejected'
          ? offer.status
          : null,
      partnerAvailability:
        offer.partner_availability === 'available' ||
        offer.partner_availability === 'unavailable' ||
        offer.partner_availability === 'unknown'
          ? offer.partner_availability
          : null,
    })),
    brands: brands.map((brand) => ({
      id: String(brand._id),
      slug: String(brand.brand_slug ?? ''),
      name: String(brand.brand_name ?? ''),
    })),
  };
}

export function postgresPort(pool: Pool): BrandLinkageRolloutPort<PoolClient> {
  return {
    async withTransaction<T>(work: (client: PoolClient) => Promise<T>) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
        const result = await work(client);
        await client.query('COMMIT');
        return result;
      } catch (error) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw error;
      } finally {
        client.release();
      }
    },
    async ensureActiveBrand(brandId, client) {
      const normalized = normalizeHexId(brandId, 'brandId');
      const res = await client.query<{ id: string }>(
        'SELECT id FROM "brands" WHERE id = $1 AND disabled IS NOT TRUE LIMIT 1',
        [normalized],
      );
      if (res.rows.length === 0) {
        throw new Error(
          `Canonical Brand ${brandId} does not exist or is disabled.`,
        );
      }
    },
    async linkOffer(offerId, brandId, client) {
      const offerHex = normalizeHexId(offerId, 'offerId');
      const brandHex = normalizeHexId(brandId, 'brandId');
      const linked = await client.query(
        `UPDATE "offers"
         SET
           brand_id = $1,
           brand_id_kind = 'objectid',
           brand_id_raw = NULL,
           updated_at = NOW(),
           stored_null_keys = NULLIF(
             array_remove(COALESCE(stored_null_keys, '{}'), 'brand_id'),
             '{}'
           )
         WHERE id = $2
           AND brand_id IS NULL
           AND brand_id_raw IS NULL`,
        [brandHex, offerHex],
      );
      if (linked.rowCount === 1) return 'linked';
      const current = await client.query<{
        brand_id: string | null;
        brand_id_kind: string | null;
        brand_id_raw: unknown;
      }>(
        'SELECT brand_id, brand_id_kind, brand_id_raw FROM "offers" WHERE id = $1 LIMIT 1',
        [offerHex],
      );
      if (
        current.rows[0]?.brand_id_raw === null &&
        (current.rows[0]?.brand_id_kind === null ||
          current.rows[0]?.brand_id_kind === 'objectid') &&
        (current.rows[0]?.brand_id ?? '') === brandHex
      ) {
        return 'already-linked';
      }
      throw new Error(
        `Offer ${offerId} was concurrently linked to another Brand.`,
      );
    },
    async listActiveBrandIntegrations(brandId, client) {
      const brandHex = normalizeHexId(brandId, 'brandId');
      const res = await client.query<{ id: string; countries: string | null }>(
        `SELECT id, countries
         FROM "offers"
         WHERE brand_id = $1
           AND (brand_id_kind IS NULL OR brand_id_kind = 'objectid')
           AND disabled IS DISTINCT FROM TRUE
           AND (disabled_text IS NULL OR disabled_text <> 'true')
           AND (status IS NULL OR status NOT IN ('pending_review', 'rejected'))
           AND (
             partner_availability IS NULL
             OR partner_availability <> 'unavailable'
           )`,
        [brandHex],
      );
      return res.rows.map((row): ActiveBrandIntegration => ({
        offerId: row.id,
        countries: row.countries,
      }));
    },
    async upsertInitialRoute(brandId, integrationId, country, client) {
      const routeId = newPgHexId();
      const brandHex = normalizeHexId(brandId, 'brandId');
      const integrationHex = normalizeHexId(integrationId, 'integrationId');
      await client.query(
        `INSERT INTO "brand_routes" (
           id,
           brand_id,
           integration_id,
           country,
           priority,
           enabled,
           created_at,
           updated_at
         )
         VALUES ($1, $2, $3, $4, 1000, TRUE, NOW(), NOW())
         ON CONFLICT (brand_id, country, integration_id) DO NOTHING`,
        [routeId, brandHex, integrationHex, country],
      );
    },
    async setRoutePriorityMode(brandId, client) {
      const brandHex = normalizeHexId(brandId, 'brandId');
      await client.query(
        `UPDATE "brands"
         SET
           route_mode = 'route-priority',
           updated_at = NOW(),
           stored_null_keys = NULLIF(
             array_remove(COALESCE(stored_null_keys, '{}'), 'route_mode'),
             '{}'
           )
         WHERE id = $1`,
        [brandHex],
      );
    },
    async loadTopBrandConfig(client) {
      const res = await client.query<{
        id: string;
        brands: unknown;
        brands_desktop: unknown;
        brands_mobile: unknown;
      }>(
        'SELECT id, brands, brands_desktop, brands_mobile FROM "top_brand_configs" ORDER BY seq ASC LIMIT 1',
      );
      const config = res.rows[0];
      if (!config) return null;
      return {
        id: config.id,
        ...(Array.isArray(config.brands)
          ? { brands: normalizedTopBrandEntries(config.brands) }
          : {}),
        ...(Array.isArray(config.brands_desktop)
          ? { brandsDesktop: normalizedTopBrandEntries(config.brands_desktop) }
          : {}),
        ...(Array.isArray(config.brands_mobile)
          ? { brandsMobile: normalizedTopBrandEntries(config.brands_mobile) }
          : {}),
      };
    },
    async saveTopBrandConfig(config, client) {
      const configHex = normalizeHexId(config.id, 'topBrandConfig.id');
      const brandsJson = config.brands ? JSON.stringify(config.brands) : null;
      const desktopJson = config.brandsDesktop
        ? JSON.stringify(config.brandsDesktop)
        : null;
      const mobileJson = config.brandsMobile
        ? JSON.stringify(config.brandsMobile)
        : null;
      await client.query(
        `UPDATE "top_brand_configs"
         SET
           brands = CASE WHEN $1::boolean THEN $2::jsonb ELSE brands END,
           brands_desktop = CASE WHEN $3::boolean THEN $4::jsonb ELSE brands_desktop END,
           brands_mobile = CASE WHEN $5::boolean THEN $6::jsonb ELSE brands_mobile END,
           updated_at = NOW()
         WHERE id = $7`,
        [
          brandsJson !== null,
          brandsJson,
          desktopJson !== null,
          desktopJson,
          mobileJson !== null,
          mobileJson,
          configHex,
        ],
      );
    },
  };
}

async function loadRolloutRowsPg(pool: Pool) {
  const [offersRes, brandsRes] = await Promise.all([
    pool.query<{
      id: string;
      brand_id: string | null;
      source: string | null;
      lookup_value: string | null;
      partner_display_name: string | null;
      offer_name: string | null;
      offer_id: string | null;
      merchant_id: string | null;
      countries: string | null;
      disabled: boolean | null;
      status: string | null;
      partner_availability: string | null;
    }>(
      `SELECT
         id,
         brand_id,
         source,
         lookup_value,
         partner_display_name,
         offer_name,
         offer_id::text AS offer_id,
         merchant_id::text AS merchant_id,
         countries,
         disabled,
         status,
         partner_availability
       FROM "offers"`,
    ),
    pool.query<{
      id: string;
      brand_slug: string | null;
      brand_name: string | null;
    }>('SELECT id, brand_slug, brand_name FROM "brands"'),
  ]);
  return {
    offers: offersRes.rows.map((offer): RolloutLinkageOffer => {
      const offerIdNum =
        offer.offer_id === null ? null : Number(offer.offer_id);
      const merchantIdNum =
        offer.merchant_id === null ? null : Number(offer.merchant_id);
      return {
        id: offer.id,
        brandId: offer.brand_id,
        source: offer.source,
        lookupValue: offer.lookup_value,
        partnerDisplayName: offer.partner_display_name ?? offer.offer_name,
        offerId:
          offerIdNum !== null && Number.isFinite(offerIdNum)
            ? offerIdNum
            : null,
        merchantId:
          merchantIdNum !== null && Number.isFinite(merchantIdNum)
            ? merchantIdNum
            : null,
        countries: offer.countries,
        disabled: offer.disabled === true,
        status:
          offer.status === 'pending_review' ||
          offer.status === 'approved' ||
          offer.status === 'rejected'
            ? offer.status
            : null,
        partnerAvailability:
          offer.partner_availability === 'available' ||
          offer.partner_availability === 'unavailable' ||
          offer.partner_availability === 'unknown'
            ? offer.partner_availability
            : null,
      };
    }),
    brands: brandsRes.rows.map((brand) => ({
      id: brand.id,
      slug: brand.brand_slug ?? '',
      name: brand.brand_name ?? '',
    })),
  };
}

export async function main(
  argv = process.argv.slice(2),
  env: Readonly<Record<string, string | undefined>> = process.env,
  deps: ApplyBrandLinkageDeps = {},
): Promise<number> {
  const log = deps.log ?? ((line: string) => console.log(line));
  const dataStore = resolveDataStore(env);
  const args = parseArguments(argv);

  if (dataStore === 'postgres') {
    const target = describePgTarget(env.POSTGRES_URL);
    const rawMapping = await readFile(args.mappingFile, 'utf8');
    const mappingSha = mappingSha256(rawMapping);
    const mapping = parseReviewedBrandLinkageMapping(JSON.parse(rawMapping));
    if (args.apply) {
      if (!args.confirmAuditReviewed) {
        throw new Error('Apply requires --confirm-audit-reviewed.');
      }
      if (args.confirmTarget !== target) {
        throw new Error(`Apply requires --confirm-target=${target}.`);
      }
      if (args.confirmMappingSha256 !== mappingSha) {
        throw new Error(
          `Apply requires --confirm-mapping-sha256=${mappingSha}.`,
        );
      }
    }

    const pool = deps.connectPg
      ? await deps.connectPg(env.POSTGRES_URL!)
      : new pg.Pool({
          connectionString: env.POSTGRES_URL!,
          application_name: 'apply-brand-affiliate-linkage',
          max: 4,
          connectionTimeoutMillis: 15_000,
          idleTimeoutMillis: 10_000,
        });
    try {
      const rows = await loadRolloutRowsPg(pool);
      const plan = planBrandLinkageRollout(rows.offers, rows.brands, mapping);
      const report = {
        target,
        mapping_sha256: mappingSha,
        apply: args.apply,
        audit: {
          already_linked: plan.audit.alreadyLinked,
          auto_link: plan.audit.autoLink.length,
          review_rows: plan.audit.review.length,
        },
        assignments: plan.assignments.length,
        ...(args.apply
          ? { stats: await applyBrandLinkageRollout(postgresPort(pool), plan) }
          : {}),
      };
      log(JSON.stringify(report, null, 2));
      return 0;
    } finally {
      await pool.end().catch(() => undefined);
    }
  }

  const mongoUri = env.MONGO_URI;
  if (!mongoUri) throw new Error('MONGO_URI is not set. Aborting.');
  const target = sanitizedTarget(mongoUri);
  const rawMapping = await readFile(args.mappingFile, 'utf8');
  const mappingSha = mappingSha256(rawMapping);
  const mapping = parseReviewedBrandLinkageMapping(JSON.parse(rawMapping));
  if (args.apply) {
    if (!args.confirmAuditReviewed) {
      throw new Error('Apply requires --confirm-audit-reviewed.');
    }
    if (args.confirmTarget !== target) {
      throw new Error(`Apply requires --confirm-target=${target}.`);
    }
    if (args.confirmMappingSha256 !== mappingSha) {
      throw new Error(`Apply requires --confirm-mapping-sha256=${mappingSha}.`);
    }
  }

  const client = new MongoClient(mongoUri);
  await client.connect();
  try {
    const rows = await loadRolloutRows(client);
    const plan = planBrandLinkageRollout(rows.offers, rows.brands, mapping);
    const report = {
      target,
      mapping_sha256: mappingSha,
      apply: args.apply,
      audit: {
        already_linked: plan.audit.alreadyLinked,
        auto_link: plan.audit.autoLink.length,
        review_rows: plan.audit.review.length,
      },
      assignments: plan.assignments.length,
      ...(args.apply
        ? { stats: await applyBrandLinkageRollout(mongoPort(client), plan) }
        : {}),
    };
    log(JSON.stringify(report, null, 2));
    return 0;
  } finally {
    await client.close();
  }
}

const directExecution =
  typeof require !== 'undefined' && typeof module !== 'undefined'
    ? require.main === module
    : process.argv[1]?.endsWith('apply-brand-affiliate-linkage.ts');
if (directExecution) {
  void import('dotenv/config')
    .then(() => main())
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error) => {
      console.error(
        `[apply-brand-affiliate-linkage] ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      process.exitCode = 1;
    });
}
