/**
 * Read-only production preflight for the Brand-owned catalogue migration.
 *
 * This command intentionally does not accept --apply. Resolve every review
 * row through the Brand-first admin workflow, then use an explicitly approved
 * migration runbook for transactional linking and route creation.
 */
import 'dotenv/config';
import mongoose from 'mongoose';
import { auditBrandLinkage } from '../src/brand/brand-linkage-audit.ts';
import { scriptMongoAppNameOption } from '../src/common/mongo-app-name.ts';

function parseArgs(argv: string[]) {
  if (argv.includes('--apply')) {
    throw new Error(
      'This command is audit-only. --apply is refused until an approved review mapping exists.',
    );
  }
  if (argv.some((argument) => argument !== '--dry-run')) {
    throw new Error('Only --dry-run is supported.');
  }
}

export async function main(argv = process.argv.slice(2)): Promise<number> {
  parseArgs(argv);
  const mongoUri = process.env.MONGO_URI;
  if (!mongoUri) throw new Error('MONGO_URI is not set. Aborting.');

  await mongoose.connect(
    mongoUri,
    scriptMongoAppNameOption('audit-brand-affiliate-ownership'),
  );
  try {
    const db = mongoose.connection.db!;
    const [offers, brands] = await Promise.all([
      db
        .collection('offers')
        .find({})
        .project({
          _id: 1,
          brand_id: 1,
          source: 1,
          lookup_value: 1,
          partner_display_name: 1,
          offer_name: 1,
          offer_id: 1,
          merchant_id: 1,
        })
        .toArray(),
      db
        .collection('brands')
        .find({})
        .project({ _id: 1, brand_slug: 1, brand_name: 1 })
        .toArray(),
    ]);
    const audit = auditBrandLinkage(
      offers.map((offer) => ({
        id: String(offer._id),
        brandId: offer.brand_id ? String(offer.brand_id) : null,
        source: offer.source,
        lookupValue: offer.lookup_value,
        partnerDisplayName:
          offer.partner_display_name ?? offer.offer_name ?? null,
        offerId: offer.offer_id,
        merchantId: offer.merchant_id,
      })),
      brands.map((brand) => ({
        id: String(brand._id),
        slug: String(brand.brand_slug ?? ''),
        name: String(brand.brand_name ?? ''),
      })),
    );
    console.log(JSON.stringify(audit, null, 2));
    return audit.review.length === 0 ? 0 : 2;
  } finally {
    await mongoose.disconnect();
  }
}

const directExecution =
  typeof require !== 'undefined' && typeof module !== 'undefined'
    ? require.main === module
    : process.argv[1]?.endsWith('audit-brand-affiliate-ownership.ts');
if (directExecution) {
  main()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error) => {
      console.error('[audit-brand-affiliate-ownership] fatal error:', error);
      process.exitCode = 1;
    });
}
