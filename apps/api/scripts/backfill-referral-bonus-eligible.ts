/**
 * #3101 — stamp `referral_bonus_eligible` on accounts created before accounts
 * carried it.
 *
 * Owner decision (2 Oct 2026): who earns is decided by the Referral bonus
 * switch on the day the friend created their account. Accounts created before
 * the stamp existed carry none, and the payout engine treats a missing stamp
 * as UNKNOWN: their purchases neither pay nor settle, they wait (owed, no
 * retry attempt spent) until this script decides them. Nothing is lost by
 * running it late; the first nightly pass after a stamp pays or settles the
 * waiting purchases.
 *
 * Two writes, each behind its own flag:
 *   --apply      stamps `true` on unstamped accounts created in the window the
 *                owner named for the bonus being on in production —
 *                22 Sep 2026 14:27 UTC (inclusive) to 2 Oct 2026 06:53 UTC
 *                (exclusive), when REFERRAL_BONUS_ENABLED was set to false.
 *                Their waiting purchases become PAYABLE (real money).
 *   --apply-off  stamps `false` on every OTHER unstamped account created
 *                before this run started ("no saved state means off"). Their
 *                waiting purchases settle `ineligible` and are never
 *                reconsidered.
 *
 * Run (from apps/api, with MONGO_URI set):
 *   node -r ./scripts/register-swc-runtime.cjs scripts/backfill-referral-bonus-eligible.ts
 *   node -r ./scripts/register-swc-runtime.cjs scripts/backfill-referral-bonus-eligible.ts --apply
 *   node -r ./scripts/register-swc-runtime.cjs scripts/backfill-referral-bonus-eligible.ts --apply-off
 *
 * DRY RUN BY DEFAULT. Without a flag it only reports, for each of the two
 * groups: how many accounts it would stamp, how many of those have an
 * inviter, and how many owed purchases of the invited ones are waiting on the
 * missing stamp. It also reports how many owed purchases wait on a missing
 * stamp overall, and the programme's stored start line, switch and hold: a
 * start line later than a waiting purchase's approval would settle it
 * `before_launch` instead of paying it.
 *
 * Idempotent: only accounts with NO stamp are written, so a re-run changes
 * nothing, and an existing `true` or `false` is never changed.
 *
 * Take a mongodump of `users` before either write.
 */

import 'dotenv/config';
import mongoose from 'mongoose';

/** Inclusive. The owner's window start (#3101, 2 Oct 2026). */
const WINDOW_START = new Date('2026-09-22T14:27:00.000Z');
/** Exclusive. REFERRAL_BONUS_ENABLED=false on api and worker (#3101). */
const WINDOW_END = new Date('2026-10-02T06:53:00.000Z');

/** Owed purchases: still pending or failed, the rows the sweep retries. */
const OWED = { $in: ['pending', 'failed'] };
const UNSTAMPED = { referral_bonus_eligible: { $exists: false } };
const INVITED = { referred_by: { $exists: true, $nin: [null, ''] } };

type Collection = mongoose.mongo.Collection;

/** Accounts in a group, the invited ones, and their owed purchases. */
async function describeGroup(
  users: Collection,
  conversions: Collection,
  filter: Record<string, unknown>,
) {
  const accounts = await users.countDocuments(filter);
  const invitedIds = (
    await users
      .find({ ...filter, ...INVITED })
      .project({ _id: 1 })
      .toArray()
  ).map((row) => row._id);
  const waitingPurchases = invitedIds.length
    ? await conversions.countDocuments({
        user_id: { $in: invitedIds },
        referral_bonus_dispatch_status: OWED,
      })
    : 0;
  return {
    accounts,
    invited_accounts: invitedIds.length,
    waiting_purchases: waitingPurchases,
  };
}

async function main(): Promise<void> {
  const applyOn = process.argv.includes('--apply');
  const applyOff = process.argv.includes('--apply-off');
  const mongoUri = process.env.MONGO_URI;
  if (!mongoUri) {
    console.error('MONGO_URI is not set. Aborting.');
    process.exit(1);
  }
  // Accounts created after this moment are stamped at sign-up; anything
  // newer and still unstamped is left for the next run to look at.
  const runStartedAt = new Date();

  await mongoose.connect(mongoUri);
  const db = mongoose.connection.db;
  if (!db) {
    console.error('No database handle after connect. Aborting.');
    process.exit(1);
  }
  const users = db.collection('users');
  const conversions = db.collection('conversions');

  const inWindow = {
    ...UNSTAMPED,
    createdAt: { $gte: WINDOW_START, $lt: WINDOW_END },
  };
  const outsideWindow = {
    ...UNSTAMPED,
    createdAt: { $lt: runStartedAt },
    $nor: [{ createdAt: { $gte: WINDOW_START, $lt: WINDOW_END } }],
  };

  const onGroup = await describeGroup(users, conversions, inWindow);
  const offGroup = await describeGroup(users, conversions, outsideWindow);
  const allUnstamped = await describeGroup(users, conversions, UNSTAMPED);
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
      mode: applyOn || applyOff ? 'apply' : 'dry_run',
      run_started_at: runStartedAt.toISOString(),
      window_start: WINDOW_START.toISOString(),
      window_end_exclusive: WINDOW_END.toISOString(),
      users_total_estimate: totalUsers,
      // What --apply would stamp true. waiting_purchases become payable.
      stamp_true_in_window: onGroup,
      // What --apply-off would stamp false. waiting_purchases settle ineligible.
      stamp_false_outside_window: offGroup,
      // Every owed purchase waiting on a missing stamp, whichever group.
      all_unstamped: allUnstamped,
      programme_start_line: programme?.inviter_bonus_started_at ?? null,
      programme_switch_on: programme?.referral_bonus_enabled === true,
      programme_hold_on: programme?.referral_bonus_paused === true,
    }),
  );

  if (!applyOn && !applyOff) {
    console.log('[backfill-referral-bonus-eligible] DRY RUN: nothing written.');
    await mongoose.disconnect();
    return;
  }

  if (applyOn) {
    const result = await users.updateMany(inWindow, {
      $set: { referral_bonus_eligible: true },
    });
    console.log(
      JSON.stringify({
        applied: 'stamp_true_in_window',
        matched: result.matchedCount,
        modified: result.modifiedCount,
      }),
    );
  }
  if (applyOff) {
    const result = await users.updateMany(outsideWindow, {
      $set: { referral_bonus_eligible: false },
    });
    console.log(
      JSON.stringify({
        applied: 'stamp_false_outside_window',
        matched: result.matchedCount,
        modified: result.modifiedCount,
      }),
    );
  }
  await mongoose.disconnect();
}

main().catch((error: unknown) => {
  console.error(
    '[backfill-referral-bonus-eligible] failed:',
    error instanceof Error ? error.message : String(error),
  );
  process.exitCode = 1;
});
