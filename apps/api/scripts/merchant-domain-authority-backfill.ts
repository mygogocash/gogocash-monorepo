/**
 * #1516 reviewed merchant-domain authority tooling.
 *
 * Inventory is read-only. Manifest application is DRY RUN by default and only
 * writes reviewed hostname authorities after the exact target, checksum, and
 * second-review acknowledgement bind the operation. It never reads URL fields
 * to derive candidates and its receipts intentionally contain no URLs or URI.
 * The manifest review_reference is checksummed but receipts emit only its
 * domain-separated fingerprint, never the raw review reference.
 *
 * Inventory:
 *   npm run inventory:merchant-domain-authority
 * Apply preview:
 *   npm run backfill:merchant-domains -- --manifest reviewed.json --target-fingerprint ... --manifest-checksum ...
 * Apply:
 *   npm run backfill:merchant-domains -- --apply --manifest reviewed.json --target-fingerprint ... --manifest-checksum ... --second-review ...
 */
import 'dotenv/config';

import { readFile } from 'node:fs/promises';
import mongoose, { Types } from 'mongoose';

import {
  applyReviewedMerchantDomainManifest,
  inventoryMerchantDomainAuthorities,
  type MerchantDomainAuthorityManifest,
  mongoTargetFingerprint,
} from '../src/affiliate/merchant-domain-authority-backfill';
import { Offer, OfferSchema } from '../src/offer/schemas/offer.schema';
import { scriptMongoAppNameOption } from '../src/common/mongo-app-name';

function flagValue(argv: string[], name: string): string | undefined {
  const index = argv.indexOf(name);
  if (index < 0) return undefined;
  const value = argv[index + 1];
  return value && !value.startsWith('--') ? value : undefined;
}

async function readManifest(
  path: string,
): Promise<MerchantDomainAuthorityManifest> {
  return JSON.parse(
    await readFile(path, 'utf8'),
  ) as MerchantDomainAuthorityManifest;
}

async function main() {
  const args = process.argv.slice(2);
  const uri = process.env.MONGO_URI?.trim();
  if (!uri) throw new Error('MONGO_URI is required.');
  const inventory = args.includes('--inventory');
  const manifestPath = flagValue(args, '--manifest');
  if (inventory === Boolean(manifestPath)) {
    throw new Error(
      'Choose exactly one of --inventory or --manifest <reviewed-manifest.json>.',
    );
  }

  await mongoose.connect(
    uri,
    scriptMongoAppNameOption('merchant-domain-authority-backfill'),
  );
  try {
    const model =
      mongoose.models[Offer.name] ?? mongoose.model(Offer.name, OfferSchema);
    const database = mongoose.connection.db;
    if (!database) throw new Error('Mongo database connection is unavailable.');
    const targetFingerprint = await mongoTargetFingerprint(database);
    if (inventory) {
      const report = await inventoryMerchantDomainAuthorities(model.collection);
      console.log(
        JSON.stringify(
          { ...report, target_fingerprint: targetFingerprint },
          null,
          2,
        ),
      );
      return;
    }

    const manifest = await readManifest(manifestPath!);
    const options = {
      apply: args.includes('--apply'),
      actualTargetFingerprint: targetFingerprint,
      expectedTargetFingerprint: flagValue(args, '--target-fingerprint'),
      expectedManifestChecksum: flagValue(args, '--manifest-checksum'),
      secondReviewConfirmation: flagValue(args, '--second-review'),
      toDatabaseId: (id: string) => {
        if (!Types.ObjectId.isValid(id))
          throw new Error('Manifest offer _id is not a Mongo ObjectId.');
        return new Types.ObjectId(id);
      },
    };
    // A failed compare-and-set must not leave an earlier manifest entry written.
    // Production Mongo is a replica set, so all apply writes share one atomic
    // transaction; dry run remains a plain read-only pass.
    let result;
    if (options.apply) {
      const session = mongoose.connection.getClient().startSession();
      try {
        result = await session.withTransaction(async () =>
          applyReviewedMerchantDomainManifest(
            {
              findOne: (filter) =>
                model.collection.findOne(filter, { session }),
              updateOne: (filter, update) =>
                model.collection.updateOne(filter, update, { session }),
            },
            manifest,
            options,
          ),
        );
      } finally {
        await session.endSession();
      }
    } else {
      result = await applyReviewedMerchantDomainManifest(
        model.collection,
        manifest,
        options,
      );
    }
    console.log(
      JSON.stringify(
        { ...result, target_fingerprint: targetFingerprint },
        null,
        2,
      ),
    );
  } finally {
    await mongoose.disconnect();
  }
}

void main().catch(() => {
  // Do not serialize driver errors: their connection strings may contain
  // credentials. Every expected gate already has a deterministic receipt.
  console.error(
    JSON.stringify({
      issue: 1516,
      operation: 'merchant-domain-authority',
      status: 'error',
      message:
        'Merchant-domain authority operation refused or failed. No writes were confirmed by this receipt.',
    }),
  );
  process.exitCode = 1;
});
