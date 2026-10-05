/**
 * Apply an approved Offer-to-Brand linkage mapping.
 *
 * Run the audit first, create missing canonical Brands through the admin UI,
 * review every ambiguous row, then dry-run this command with the reviewed JSON
 * mapping. Apply is deliberately explicit and never derives Brand identity,
 * copy, categories, or media from an affiliate provider.
 */
import 'dotenv/config';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { ClientSession, MongoClient, ObjectId } from 'mongodb';
import {
  applyBrandLinkageRollout,
  parseReviewedBrandLinkageMapping,
  planBrandLinkageRollout,
  type ActiveBrandIntegration,
  type BrandLinkageRolloutPort,
  type RolloutLinkageOffer,
  type TopBrandEntrySnapshot,
} from '../src/brand/brand-linkage-rollout.ts';
import { scriptMongoAppNameOption } from '../src/common/mongo-app-name.ts';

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

export async function main(argv = process.argv.slice(2)): Promise<number> {
  const args = parseArguments(argv);
  const mongoUri = process.env.MONGO_URI;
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

  const client = new MongoClient(
    mongoUri,
    scriptMongoAppNameOption('apply-brand-affiliate-linkage'),
  );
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
    console.log(JSON.stringify(report, null, 2));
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
  main()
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
