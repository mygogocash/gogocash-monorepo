/**
 * #3132: give stored partner rows their `order_number_keys`.
 *
 * Ingest keys every partner row it writes from this release on. A later ingest
 * write keys a row as it lands; a row no write touches again keeps no key until
 * this backfill runs. It keys them from the same key builder the compensation
 * hold uses, with timestamps off so updatedAt keeps each row's last real change.
 * See `src/withdraw/conversion-order-number-keys.ts` for what is selected and
 * how each write is guarded.
 *
 * Run (dry run is the DEFAULT; apply writes one bookkeeping field on conversions):
 *   npm run backfill:conversion-order-number-keys -w gogocash-api
 *   npm run backfill:conversion-order-number-keys -w gogocash-api -- \
 *     --apply --confirm-target=<hosts>/<database>
 *
 * Flags: --apply, --dry-run (--dry-run wins if both are passed),
 * --confirm-target (required with --apply).
 * Reads MONGO_URI from the environment. Take a mongodump before APPLY.
 */
import 'dotenv/config';
import mongoose, { Model } from 'mongoose';

import {
  Conversion,
  ConversionSchema,
} from '../src/withdraw/schemas/conversion.schema';
import {
  parseOrderNumberKeysBackfillOptions,
  runOrderNumberKeysBackfill,
} from '../src/withdraw/conversion-order-number-keys';
import {
  MongoConversionOrderNumberKeysAdapter,
  type OrderNumberKeysBackfillConversionModel,
} from '../src/withdraw/conversion-order-number-keys.mongo.adapter';

const log = (message: string) =>
  console.log(`[backfill-conversion-order-number-keys] ${message}`);

function argument(name: string): string | undefined {
  const prefix = `--${name}=`;
  return process.argv
    .find((value) => value.startsWith(prefix))
    ?.slice(prefix.length);
}

function sanitizedMongoTarget(uri: string): {
  hosts: string;
  database: string | null;
} {
  const match = /^mongodb(?:\+srv)?:\/\/([^/?]+)(?:\/([^?]*))?(?:\?.*)?$/i.exec(
    uri.trim(),
  );
  if (!match) throw new Error('MONGO_URI is not a valid MongoDB URI.');
  const hosts = match[1].slice(match[1].lastIndexOf('@') + 1).toLowerCase();
  const database = match[2] ? decodeURIComponent(match[2]).trim() : '';
  return { hosts, database: database || null };
}

async function main() {
  const options = parseOrderNumberKeysBackfillOptions(process.argv.slice(2));
  const uri = process.env.MONGO_URI;
  if (!uri) throw new Error('MONGO_URI is required.');

  const target = sanitizedMongoTarget(uri);
  const expectedTarget = `${target.hosts}/${target.database ?? 'test'}`;
  if (options.apply) {
    if (!target.database) {
      throw new Error(
        'Apply requires MONGO_URI to include an explicit database name; an implicit MongoDB default is not safe.',
      );
    }
    if (argument('confirm-target') !== expectedTarget) {
      throw new Error(`Apply requires --confirm-target=${expectedTarget}.`);
    }
  }

  log(
    options.apply ? 'mode: APPLY (writes)' : 'mode: DRY RUN (writes nothing)',
  );
  await mongoose.connect(uri);
  try {
    const conversionModel = (mongoose.models[Conversion.name] ??
      mongoose.model(Conversion.name, ConversionSchema)) as Model<Conversion>;

    const report = await runOrderNumberKeysBackfill(
      {
        port: new MongoConversionOrderNumberKeysAdapter(
          conversionModel as unknown as OrderNumberKeysBackfillConversionModel,
        ),
      },
      options,
    );
    console.log(JSON.stringify({ target: expectedTarget, ...report }, null, 2));
    if (!options.apply) {
      log('dry run complete: nothing was written.');
    }
    if (report.errors > 0) process.exitCode = 1;
  } finally {
    await mongoose.disconnect();
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(
      `[backfill-conversion-order-number-keys] ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exitCode = 1;
  });
}
