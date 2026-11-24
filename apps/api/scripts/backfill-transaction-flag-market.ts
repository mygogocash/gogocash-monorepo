/**
 * #5305: give old `transaction.flag` events in Platform activity the market of
 * the row they name, so a country admin sees them.
 *
 * The flag route stamps `metadata.market` on every event from #5305 on. An
 * event written before it names no market, and `GET /admin/activity` shows a
 * country admin only events stamped with one of their markets. This stamps
 * each old flag event with its conversion's or withdrawal's market, worked out
 * as the route does. See
 * `src/admin/transactions/transaction-flag-market-backfill.ts` for what is
 * selected and how each write is guarded.
 *
 * Run (dry run is the DEFAULT; apply writes `metadata.market` on activity
 * events and nothing else):
 *   npm run backfill:transaction-flag-market -w gogocash-api
 *   npm run backfill:transaction-flag-market -w gogocash-api -- \
 *     --apply --confirm-target=<hosts>/<database>
 *
 * Flags: --apply, --dry-run (--dry-run wins if both are passed),
 * --confirm-target (required with --apply).
 * Reads MONGO_URI from the environment. Take a mongodump before APPLY.
 *
 * #6405 Part 2: the backfill reads and writes through `TransactionsPort`.
 * This script builds `MongoTransactionsAdapter` by hand over its own models,
 * as AdminModule's Nest wiring would: the three it used before, and the
 * MyCashback account model the adapter's constructor also takes (the
 * backfill never reads it).
 */
import 'dotenv/config';
import mongoose, { Model } from 'mongoose';

import {
  AdminActivityEvent,
  AdminActivityEventSchema,
} from '../src/admin/activity/schemas/admin-activity-event.schema';
import {
  parseTransactionFlagMarketBackfillOptions,
  runTransactionFlagMarketBackfill,
  type TransactionFlagMarketBackfillDeps,
} from '../src/admin/transactions/transaction-flag-market-backfill';
import { MongoTransactionsAdapter } from '../src/admin/transactions/transactions.mongo.adapter';
import {
  UserMyCashback,
  UserMyCashbackSchema,
} from '../src/user/schemas/user-my-cashback.schema';
import {
  Conversion,
  ConversionSchema,
} from '../src/withdraw/schemas/conversion.schema';
import {
  Withdraw,
  WithdrawSchema,
} from '../src/withdraw/schemas/withdraw.schema';

const log = (message: string) =>
  console.log(`[backfill-transaction-flag-market] ${message}`);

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

function modelOf<T>(name: string, schema: mongoose.Schema): Model<T> {
  return (mongoose.models[name] ?? mongoose.model(name, schema)) as Model<T>;
}

async function main() {
  const options = parseTransactionFlagMarketBackfillOptions(
    process.argv.slice(2),
  );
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
    const deps: TransactionFlagMarketBackfillDeps = {
      port: new MongoTransactionsAdapter(
        modelOf<Conversion>(Conversion.name, ConversionSchema),
        modelOf<Withdraw>(Withdraw.name, WithdrawSchema),
        modelOf<UserMyCashback>(UserMyCashback.name, UserMyCashbackSchema),
        modelOf<AdminActivityEvent>(
          AdminActivityEvent.name,
          AdminActivityEventSchema,
        ),
      ),
    };

    const report = await runTransactionFlagMarketBackfill(deps, options);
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
      `[backfill-transaction-flag-market] ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exitCode = 1;
  });
}
