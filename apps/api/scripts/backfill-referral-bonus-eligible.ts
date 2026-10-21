/**
 * #3101 — save the Referral bonus switch on accounts created while the bonus
 * was ON in production, before accounts carried it.
 *
 * Owner decision (2 Oct 2026): who earns is decided by the bonus switch on the
 * day the friend created their account. Accounts created before the stamp
 * existed carry none, and no saved state reads as OFF. The owner named the
 * window the bonus was on in production — 22 Sep 2026 14:27 UTC to 2 Oct 2026
 * 06:53 UTC, when REFERRAL_BONUS_ENABLED was set to false — so accounts
 * created in it are stamped `true`. Nobody else is touched: absent keeps
 * reading as off.
 *
 * Run (from apps/api, with MONGO_URI set):
 *   node -r ./scripts/register-swc-runtime.cjs scripts/backfill-referral-bonus-eligible.ts
 *   node -r ./scripts/register-swc-runtime.cjs scripts/backfill-referral-bonus-eligible.ts --apply
 *
 * DRY RUN BY DEFAULT. Without `--apply` it only reports what it would stamp,
 * how many of those accounts already have an inviter, how many of the invited
 * ones' purchases are still waiting on an inviter bonus (the purchases that
 * become payable on the next nightly pass once these accounts are stamped),
 * how many already settled `ineligible` (a late run cannot reach those), and
 * the programme's stored start line, switch and hold.
 *
 * Idempotent: only accounts with NO stamp are written, so a re-run changes
 * nothing, and an explicit `false` is never turned into `true`.
 *
 * ORDER MATTERS. Once the release that reads the stamp runs on production's
 * worker, the nightly pass settles purchases of unstamped invited friends as
 * `ineligible`, and a settled purchase is never reconsidered. Either apply
 * this first, or turn the emergency hold (`referral_bonus_paused`) on before
 * that release, apply this, then release the hold: the hold is checked before
 * the stamp, so nothing settles while it is on.
 *
 * A start line (`inviter_bonus_started_at`) later than these purchases'
 * approval dates would settle them `before_launch` instead of paying them, so
 * read the reported line before applying.
 *
 * Take a mongodump of `users` before --apply.
 */

import 'dotenv/config';
import mongoose from 'mongoose';

/** Inclusive. The owner's window start (#3101, 2 Oct 2026). */
const WINDOW_START = new Date('2026-09-22T14:27:00.000Z');
/** Exclusive. REFERRAL_BONUS_ENABLED=false on api and worker (#3101). */
const WINDOW_END = new Date('2026-10-02T06:53:00.000Z');

async function main(): Promise<void> {
  const apply = process.argv.includes('--apply');
  const mongoUri = process.env.MONGO_URI;
  if (!mongoUri) {
    console.error('MONGO_URI is not set. Aborting.');
    process.exit(1);
  }

  await mongoose.connect(mongoUri);
  const db = mongoose.connection.db;
  if (!db) {
    console.error('No database handle after connect. Aborting.');
    process.exit(1);
  }
  const users = db.collection('users');
  const conversions = db.collection('conversions');

  const filter = {
    createdAt: { $gte: WINDOW_START, $lt: WINDOW_END },
    referral_bonus_eligible: { $exists: false },
  };

  const wouldStamp = await users.countDocuments(filter);
  // Only invited friends can pay anybody; the rest settle `no_referrer`.
  const invitedIds = (
    await users
      .find({ ...filter, referred_by: { $exists: true, $nin: [null, ''] } })
      .project({ _id: 1 })
      .toArray()
  ).map((row) => row._id);
  const owedPurchases = invitedIds.length
    ? await conversions.countDocuments({
        user_id: { $in: invitedIds },
        referral_bonus_dispatch_status: { $in: ['pending', 'failed'] },
      })
    : 0;
  // Already settled as not eligible: a late run cannot reopen these.
  const settledIneligible = invitedIds.length
    ? await conversions.countDocuments({
        user_id: { $in: invitedIds },
        referral_bonus_dispatch_status: 'settled',
        referral_bonus_dispatch_outcome: 'ineligible',
      })
    : 0;
  const programme = (await db.collection('referralprogrammes').findOne(
    {},
    {
      projection: {
        inviter_bonus_started_at: 1,
        referral_bonus_enabled: 1,
        referral_bonus_paused: 1,
      },
    },
  )) as Record<string, unknown> | null;
  // The denominator, so "0 matched" cannot read as a clean result when the
  // query simply reached an empty database.
  const totalUsers = await users.estimatedDocumentCount();

  console.log(
    JSON.stringify({
      mode: apply ? 'apply' : 'dry_run',
      window_start: WINDOW_START.toISOString(),
      window_end_exclusive: WINDOW_END.toISOString(),
      users_total_estimate: totalUsers,
      would_stamp: wouldStamp,
      would_stamp_with_inviter: invitedIds.length,
      owed_purchases_becoming_payable: owedPurchases,
      already_settled_ineligible: settledIneligible,
      programme_start_line: programme?.inviter_bonus_started_at ?? null,
      programme_switch_on: programme?.referral_bonus_enabled === true,
      programme_hold_on: programme?.referral_bonus_paused === true,
    }),
  );

  if (!apply) {
    console.log(
      '[backfill-referral-bonus-eligible] DRY RUN — nothing written.',
    );
    await mongoose.disconnect();
    return;
  }

  const result = await users.updateMany(filter, {
    $set: { referral_bonus_eligible: true },
  });
  console.log(
    JSON.stringify({
      mode: 'apply',
      matched: result.matchedCount,
      modified: result.modifiedCount,
    }),
  );
  await mongoose.disconnect();
}

main().catch((error: unknown) => {
  console.error(
    '[backfill-referral-bonus-eligible] failed:',
    error instanceof Error ? error.message : String(error),
  );
  process.exitCode = 1;
});
