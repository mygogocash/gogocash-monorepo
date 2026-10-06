/**
 * One-shot idempotent backfill: give every user without a `referral_code` a
 * unique short code, so accounts created before codes existed can refer
 * friends too.
 *
 * Run:
 *   npm run backfill:referral-codes:dry   # preview, writes nothing
 *   npm run backfill:referral-codes       # apply
 *
 * Idempotent by construction: only users with no code are touched, so a
 * re-run after a partial failure picks up where it left off. Uses one-by-one
 * updateOne (not bulk) so the unique index arbitrates any race with concurrent
 * sign-ups; a duplicate-key hit just retries with a fresh code.
 *
 * Reads MONGO_URI from the environment. Take a mongodump before APPLY.
 */

import 'dotenv/config';
import mongoose from 'mongoose';
import { User, UserSchema } from '../src/user/schemas/user.schema';
import { generateReferralCode } from '../src/common/referral-code';
import { scriptMongoAppNameOption } from '../src/common/mongo-app-name';

const RETRIES_PER_USER = 5;

async function main() {
  const dryRun = process.argv.includes('--dry-run');
  const mongoUri = process.env.MONGO_URI;
  if (!mongoUri) {
    console.error('MONGO_URI is not set. Aborting.');
    process.exit(1);
  }

  console.log(
    `[backfill-referral-codes] connecting (${dryRun ? 'DRY RUN' : 'APPLY'})…`,
  );
  await mongoose.connect(
    mongoUri,
    scriptMongoAppNameOption('backfill-referral-codes'),
  );

  const UserModel =
    (mongoose.models[User.name] as mongoose.Model<User>) ??
    mongoose.model<User>(User.name, UserSchema);

  const missingFilter = {
    $or: [
      { referral_code: { $exists: false } },
      { referral_code: null },
      { referral_code: '' },
    ],
  };

  const missing = await UserModel.countDocuments(missingFilter);
  const total = await UserModel.estimatedDocumentCount();
  console.log(
    `[backfill-referral-codes] ${missing} of ~${total} users have no referral code`,
  );

  if (dryRun) {
    console.log('[backfill-referral-codes] DRY RUN — nothing written.');
    await mongoose.disconnect();
    return;
  }

  const cursor = UserModel.find(missingFilter).select('_id').cursor();
  let updated = 0;
  let failed = 0;

  for await (const user of cursor) {
    let done = false;
    for (let attempt = 0; attempt < RETRIES_PER_USER && !done; attempt += 1) {
      const code = generateReferralCode();
      try {
        // Filter repeats the "still has no code" guard so a concurrent sign-up
        // that already allocated one is left alone.
        const result = await UserModel.updateOne(
          { _id: user._id, ...missingFilter },
          { $set: { referral_code: code } },
        );
        done = true;
        if (result.modifiedCount > 0) {
          updated += 1;
        }
      } catch (error: unknown) {
        // E11000 = another user got this exact code between generate and
        // write. Astronomically unlikely; retry with a fresh candidate.
        const isDuplicate =
          typeof error === 'object' &&
          error !== null &&
          (error as { code?: number }).code === 11000;
        if (!isDuplicate) {
          throw error;
        }
      }
    }

    if (!done) {
      failed += 1;
      console.warn(
        `[backfill-referral-codes] gave up on user ${user._id} after ${RETRIES_PER_USER} collisions`,
      );
    }

    if ((updated + failed) % 1000 === 0 && updated + failed > 0) {
      console.log(
        `[backfill-referral-codes] progress: ${updated + failed}/${missing}`,
      );
    }
  }

  console.log(
    `[backfill-referral-codes] done — ${updated} updated, ${failed} failed, ${missing} were missing`,
  );
  await mongoose.disconnect();
}

main().catch((error) => {
  console.error('[backfill-referral-codes] fatal:', error);
  process.exit(1);
});
