/**
 * #1890 — backfill `conversions.market` from the owning account.
 *
 * `ConversionIngestService` now stamps the denormalised launch market on every
 * new row, but the field did not exist when the history was written. Until
 * this runs, the market-scoped admin ledger shows a Vietnamese member's newest
 * conversion and none of their past ones — and an empty non-TH ledger reads as
 * "this market has not earned anything yet" rather than as a missing backfill.
 *
 * Run (dry run is the DEFAULT — this writes to money rows):
 *   npm run backfill:conversion-market:dry     # counts only, writes nothing
 *   npm run backfill:conversion-market:apply   # writes
 *
 * Flags: --apply, --dry-run (--dry-run wins if both are passed).
 * Reads MONGO_URI from the environment. Take a mongodump before APPLY.
 *
 * Idempotent and resumable: the selection filter is "attributed AND no market
 * yet", so rows filed by an earlier pass no longer match. A run that dies
 * halfway can simply be re-run, and a completed run reports zero.
 *
 * Deliberately NOT a `$lookup`-driven bulk pipeline: `users.market` is read one
 * indexed `_id` at a time and memoised per owner, because members have many
 * conversions each. The cost is a few thousand point reads, not a join across
 * the whole conversions collection.
 *
 * Rows whose owner carries no market are left UNMARKED and reported as
 * `unresolved`. Filing them under TH would convert "unknown, displayed as the
 * home market" into an assertion about a legacy money row — see
 * `src/involve/conversion-row-market.ts`.
 */

import 'dotenv/config';
import mongoose, { Model, Types } from 'mongoose';
import {
  Conversion,
  ConversionSchema,
} from '../src/withdraw/schemas/conversion.schema';
import { User, UserSchema } from '../src/user/schemas/user.schema';
import { conversionRowMarket } from '../src/involve/conversion-row-market';
import type { Market } from '../src/utils/market';
import { scriptMongoAppNameOption } from '../src/common/mongo-app-name';

export type ConversionMarketBackfillOptions = { apply: boolean };

export function parseConversionMarketBackfillOptions(
  argv: readonly string[],
): ConversionMarketBackfillOptions {
  // `--dry-run` beats `--apply`: an operator who passes both is contradicting
  // themselves, and ambiguity must not resolve to the writing reading.
  return { apply: argv.includes('--apply') && !argv.includes('--dry-run') };
}

/**
 * Rows this backfill is allowed to touch.
 *
 * `market: null` is Mongo's "missing OR null", which is what makes a re-run
 * resume instead of redo. `user_id: { $ne: null }` excludes unattributed rows —
 * they have no owner to copy a market from, and there is no safe guess.
 */
export function conversionMarketBackfillFilter() {
  return { market: null, user_id: { $ne: null } } as const;
}

const PROGRESS_EVERY = 1000;
const log = (message: string) =>
  console.log(`[backfill-conversion-market] ${message}`);

async function main() {
  const options = parseConversionMarketBackfillOptions(process.argv.slice(2));
  const mongoUri = process.env.MONGO_URI;
  if (!mongoUri) {
    console.error('MONGO_URI is not set. Aborting.');
    process.exit(1);
  }

  log(
    options.apply ? 'mode: APPLY (writes)' : 'mode: DRY RUN (writes nothing)',
  );
  await mongoose.connect(
    mongoUri,
    scriptMongoAppNameOption('backfill-conversion-market'),
  );

  const ConversionModel = (mongoose.models[Conversion.name] ??
    mongoose.model(Conversion.name, ConversionSchema)) as Model<Conversion>;
  const UserModel = (mongoose.models[User.name] ??
    mongoose.model(User.name, UserSchema)) as Model<User>;

  const filter = conversionMarketBackfillFilter();
  const total = await ConversionModel.estimatedDocumentCount();
  const pending = await ConversionModel.countDocuments(filter);
  log(`conversions total: ~${total}`);
  log(`attributed rows with no market: ${pending}`);

  // One entry per owner, not per conversion. `undefined` is a real, cached
  // answer ("this owner has no market"), so a member with 400 unmarked rows
  // costs one user read either way.
  const marketByOwner = new Map<string, Market | undefined>();
  const filedPerMarket = new Map<string, number>();
  let scanned = 0;
  let filed = 0;
  let unresolved = 0;
  let errors = 0;

  const cursor = ConversionModel.find(filter)
    .select({ _id: 1, user_id: 1 })
    .lean()
    .cursor();

  for await (const row of cursor) {
    scanned += 1;
    const doc = row as { _id: unknown; user_id?: Types.ObjectId };
    const ownerId = doc.user_id ? String(doc.user_id) : '';
    if (!ownerId) {
      // Defensive: the filter already excludes these.
      unresolved += 1;
      continue;
    }

    if (!marketByOwner.has(ownerId)) {
      const owner = await UserModel.findById(doc.user_id, { market: 1 })
        .lean()
        .exec();
      marketByOwner.set(
        ownerId,
        conversionRowMarket((owner as { market?: unknown } | null)?.market),
      );
    }
    const market = marketByOwner.get(ownerId);
    if (!market) {
      unresolved += 1;
      continue;
    }

    filedPerMarket.set(market, (filedPerMarket.get(market) ?? 0) + 1);
    if (!options.apply) {
      filed += 1;
    } else {
      try {
        // Repeat the "still unmarked" guard so a concurrent ingest that just
        // stamped this row is never overwritten.
        const result = await ConversionModel.updateOne(
          { _id: doc._id, ...filter },
          { $set: { market } },
        );
        filed += result.modifiedCount;
      } catch (error) {
        errors += 1;
        console.error(
          `[backfill-conversion-market] failed _id=${String(doc._id)}:`,
          error,
        );
      }
    }

    if (scanned % PROGRESS_EVERY === 0) {
      log(`progress: ${scanned}/${pending} scanned`);
    }
  }

  const perMarket = [...filedPerMarket.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([market, count]) => `${market}=${count}`)
    .join(' ');
  log(
    `done — scanned=${scanned} ${options.apply ? 'filed' : 'would-file'}=${filed} ` +
      `owners-read=${marketByOwner.size} unresolved(owner has no market)=${unresolved} errors=${errors}`,
  );
  log(`by market: ${perMarket || 'none'}`);
  if (!options.apply) {
    log(
      'dry run complete — nothing was written. Re-run with --apply to write.',
    );
  }
  await mongoose.disconnect();
}

// Only run when executed directly, so the spec can import the pure helpers.
if (require.main === module) {
  main().catch((error) => {
    console.error('[backfill-conversion-market] fatal:', error);
    process.exit(1);
  });
}
