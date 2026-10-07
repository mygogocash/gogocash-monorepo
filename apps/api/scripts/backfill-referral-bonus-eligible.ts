/**
 * #3101 — stamp `referral_bonus_eligible` on accounts created while the bonus
 * was ON in production (22 Sep 2026 14:27 UTC → 2 Oct 2026 06:53 UTC).
 *
 * Dry-run by default. Pass `--apply` to write. Fail-closed: only the UTC
 * window below is stamped true; everyone else is left alone (absent still
 * reads as OFF).
 *
 * Usage:
 *   npx ts-node -P apps/api/tsconfig.json apps/api/scripts/backfill-referral-bonus-eligible.ts
 *   npx ts-node -P apps/api/tsconfig.json apps/api/scripts/backfill-referral-bonus-eligible.ts --apply
 */

import mongoose from 'mongoose';
import { scriptMongoAppNameOption } from '../src/common/mongo-app-name';

/** Inclusive start — REFERRAL_BONUS_ENABLED first seen true in prod. */
const WINDOW_START = new Date('2026-09-22T14:27:00.000Z');
/** Exclusive end — owner turned bonus OFF (issue #3101 production change). */
const WINDOW_END = new Date('2026-10-02T06:53:00.000Z');

async function main(): Promise<void> {
  const apply = process.argv.includes('--apply');
  const uri = process.env.MONGO_URI;
  if (!uri) {
    throw new Error('MONGO_URI is required');
  }

  await mongoose.connect(
    uri,
    scriptMongoAppNameOption('backfill-referral-bonus-eligible'),
  );
  const users = mongoose.connection.collection('users');

  const filter = {
    createdAt: { $gte: WINDOW_START, $lt: WINDOW_END },
    referral_bonus_eligible: { $ne: true },
  };

  const matched = await users.countDocuments(filter);
  console.log(
    JSON.stringify({
      dry_run: !apply,
      window_start: WINDOW_START.toISOString(),
      window_end: WINDOW_END.toISOString(),
      matched,
    }),
  );

  if (!apply) {
    await mongoose.disconnect();
    return;
  }

  const result = await users.updateMany(filter, {
    $set: { referral_bonus_eligible: true },
  });
  console.log(
    JSON.stringify({
      applied: true,
      matchedCount: result.matchedCount,
      modifiedCount: result.modifiedCount,
    }),
  );
  await mongoose.disconnect();
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
