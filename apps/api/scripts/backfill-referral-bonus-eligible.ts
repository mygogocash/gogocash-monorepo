/**
 * #3101: stamp `referral_bonus_eligible` on accounts that carry no stamp.
 *
 * Owner decision (2 Oct 2026): who earns is decided by the Referral bonus
 * switch on the day the friend created their account. Accounts created before
 * the stamp existed carry none, and so does an account whose switch read
 * failed at sign-up. The payout engine reads anything but `true` or `false` as
 * UNKNOWN (`resolveReferee` in src/point/referral-bonus-hook.ts): those
 * purchases neither pay nor settle, they wait (owed, no retry attempt spent)
 * until this script decides them. Nothing is lost by running it late.
 *
 * Two writes, each behind its own flag (founder decision D16, 28 Oct 2026:
 * --apply-off yes, no claw-back of a bonus already paid):
 *   --apply      stamps `true` on unstamped accounts created in the window the
 *                owner named for the bonus being on in production:
 *                22 Sep 2026 14:27 UTC (inclusive) to 2 Oct 2026 06:53 UTC
 *                (exclusive), when REFERRAL_BONUS_ENABLED was set to false.
 *                Their owed purchases become PAYABLE (real money).
 *   --apply-off  stamps `false` on every other unstamped account created
 *                before the cut-off, and on every unstamped account with no
 *                readable creation date ("no saved state means off"). Their
 *                owed purchases settle `ineligible` and are never reconsidered.
 *                The cut-off is this run's start, or the first time the admin
 *                activity log records the Referral bonus switch turned on,
 *                whichever is earlier: a newer account may have signed up
 *                while the switch was on, so it is left unstamped rather than
 *                written off. With the switch on and no such record,
 *                --apply-off refuses.
 *
 * Run (from apps/api, with MONGO_URI set and naming its database):
 *   node -r ./scripts/register-swc-runtime.cjs scripts/backfill-referral-bonus-eligible.ts
 *   node -r ./scripts/register-swc-runtime.cjs scripts/backfill-referral-bonus-eligible.ts --apply --confirm-target=<hosts>/<database>
 *   node -r ./scripts/register-swc-runtime.cjs scripts/backfill-referral-bonus-eligible.ts --apply-off --confirm-target=<hosts>/<database>
 *
 * DRY RUN BY DEFAULT, and whenever --dry-run is given. The dry run prints the
 * target to confirm and a plan: for each write, the accounts it would stamp,
 * how many of them have an inviter, and those friends' owed purchases, with
 * the ones the nightly sweep picks up on its next pass counted on their own
 * (`owed_purchases_becoming_payable` for --apply,
 * `owed_purchases_settling_ineligible` for --apply-off). The rest are on
 * orders no longer approved, and wait until their order is approved again. A
 * payable purchase is still paid by the normal engine rules: only the friend's
 * first purchases up to the programme's limit (ten by default), never one
 * approved before the programme start line, at most 200 purchases a pass.
 *
 * Idempotent: a write reaches only an account that still has no boolean
 * stamp, so a re-run changes nothing and an existing `true` or `false` is
 * never changed. An apply run prints the plan, writes, then prints the plan
 * again, which shows 0 accounts left for each write it made.
 *
 * Undo, only before the next nightly pass decides the purchases: every
 * account a run stamped carries `referral_bonus_eligible_backfilled_at` = that
 * run's `run_started_at`. Unset both fields on exactly those accounts, adding
 * `referral_bonus_eligible: true` or `false` to the filter to undo one flag.
 *
 * Take a mongodump of `users` before either write.
 */

import 'dotenv/config';
import { MongoClient } from 'mongodb';
import { readStoredDate } from '../src/point/referral-bonus-launch';
import { unsettledBonusFilter } from '../src/point/referral-bonus-sweep';
import { describeMongoTarget, redactSecrets } from './read-only-audit-cli';

/** Inclusive. The owner's window start (#3101, 2 Oct 2026). */
export const WINDOW_START = new Date('2026-09-22T14:27:00.000Z');
/** Exclusive. REFERRAL_BONUS_ENABLED=false on api and worker (#3101). */
export const WINDOW_END = new Date('2026-10-02T06:53:00.000Z');

/** Ids per statement, so no write or count carries an unbounded list. */
export const BACKFILL_BATCH_SIZE = 500;

/**
 * The collections main() reads. The spec pins `programmes` and `activity` to
 * the `collection` option of their schemas. A wrong name reads nothing: the
 * switch then reads as off, and the activity log has no switch-on record, so
 * the cut-off falls back to the run start.
 */
export const BACKFILL_COLLECTION_NAMES = {
  users: 'users',
  conversions: 'conversions',
  programmes: 'referralprogrammes',
  activity: 'admin_activity_events',
} as const;

/**
 * Accounts with no stamp, as the payout engine reads one: anything but a
 * boolean. Asked of the server to keep the read small, re-checked in code, and
 * repeated on every write so an account stamped since the read keeps its own
 * value.
 */
export const UNSTAMPED_FILTER = {
  referral_bonus_eligible: { $nin: [true, false] },
};

/** Admin activity rows that turned the Referral bonus switch on. */
export const SWITCH_TURNED_ON_FILTER = {
  action: 'referral_programme.updated',
  'metadata.changes': {
    $elemMatch: { field: 'referral_bonus_enabled', to: true },
  },
};

/** Owed purchases: still pending or failed, the rows the sweep retries. */
const OWED = { $in: ['pending', 'failed'] };

/**
 * The latest instant a Date can hold. The nightly sweep's own filter at this
 * "now" keeps every clause but its retry clock, so a purchase standing off for
 * an hour still counts as decided by the next pass.
 */
const SWEEP_CLOCK_IGNORED = new Date(8_640_000_000_000_000);

const CONFIRM_TARGET_FLAG = '--confirm-target=';
const LOG_PREFIX = '[backfill-referral-bonus-eligible]';
const APPLY_OFF_REFUSED =
  'the Referral bonus switch is on and the admin activity log has no record of it being turned on, so accounts that signed up while it was on cannot be told apart; decide them by hand';

type FilterDoc = Record<string, unknown>;

export type BackfillAccountRow = {
  _id: unknown;
  createdAt?: unknown;
  referred_by?: unknown;
  referral_bonus_eligible?: unknown;
};

export type ReferralBonusBackfillCollections = {
  users: {
    find(
      filter: FilterDoc,
      options: { projection: Record<string, 1> },
    ): { toArray(): Promise<BackfillAccountRow[]> };
    estimatedDocumentCount(): Promise<number>;
    updateMany(
      filter: FilterDoc,
      update: FilterDoc,
    ): Promise<{ matchedCount: number; modifiedCount: number }>;
  };
  conversions: {
    countDocuments(filter: FilterDoc): Promise<number>;
  };
  programmes: {
    findOne(
      filter: FilterDoc,
      options: { projection: Record<string, 1> },
    ): Promise<FilterDoc | null>;
  };
  activity: {
    find(
      filter: FilterDoc,
      options: {
        projection: Record<string, 1>;
        sort: Record<string, 1 | -1>;
        limit: number;
      },
    ): { toArray(): Promise<Array<{ occurred_at?: unknown }>> };
  };
};

type BackfillGroup = {
  /** Unstamped accounts this write would stamp. */
  accounts: number;
  /** Of those, accounts with an inviter (a non-blank `referred_by`). */
  invited_accounts: number;
  /** Owed purchases (dispatch `pending` or `failed`) of the invited accounts. */
  owed_purchases: number;
  /** Of those, the ones the nightly sweep picks up: approved, completed, retries left. */
  owed_purchases_due: number;
};

type BackfillReport = {
  run_started_at: string;
  window_start: string;
  window_end_exclusive: string;
  users_total_estimate: number;
  unstamped_accounts: number;
  /** What --apply would stamp true. */
  stamp_true_in_window: BackfillGroup;
  /** What --apply-off would stamp false. */
  stamp_false_outside_window: BackfillGroup;
  /** Of stamp_false_outside_window.accounts, those with no readable creation date. */
  stamp_false_without_created_at: number;
  /** --apply-off reaches accounts created before this instant. */
  apply_off_cutoff: string;
  /** Unstamped accounts created at or after the cut-off. No write reaches them. */
  left_unstamped_after_cutoff: number;
  /** Real money: what --apply makes payable on the next nightly passes. */
  owed_purchases_becoming_payable: number;
  /** What --apply-off settles `ineligible` on the next nightly passes, for good. */
  owed_purchases_settling_ineligible: number;
  programme_start_line: string | null;
  programme_switch_on: boolean;
  programme_hold_on: boolean;
  switch_first_turned_on_at: string | null;
  /** Why --apply-off would refuse, or null. */
  apply_off_refused: string | null;
};

type BackfillPlan = {
  report: BackfillReport;
  stampTrueIds: unknown[];
  stampFalseIds: unknown[];
};

export function parseReferralBonusBackfillArgs(argv: readonly string[]): {
  applyOn: boolean;
  applyOff: boolean;
  confirmTarget: string | null;
} {
  const unknown = argv.filter(
    (arg) =>
      arg !== '--apply' &&
      arg !== '--apply-off' &&
      arg !== '--dry-run' &&
      !arg.startsWith(CONFIRM_TARGET_FLAG),
  );
  if (unknown.length > 0) {
    throw new Error(
      `Unknown argument ${unknown[0]}: expected --apply, --apply-off, --dry-run or ${CONFIRM_TARGET_FLAG}<hosts>/<database>.`,
    );
  }
  const dryRun = argv.includes('--dry-run');
  const flag = argv.find((arg) => arg.startsWith(CONFIRM_TARGET_FLAG));
  return {
    applyOn: !dryRun && argv.includes('--apply'),
    applyOff: !dryRun && argv.includes('--apply-off'),
    confirmTarget:
      flag === undefined ? null : flag.slice(CONFIRM_TARGET_FLAG.length),
  };
}

export function assertBackfillApplyTarget(
  uri: string,
  confirmTarget: string | null,
): string {
  const target = describeMongoTarget(uri);
  if (!target) {
    throw new Error('MONGO_URI could not be read safely; refusing to apply.');
  }
  if (!target.database) {
    throw new Error(
      'Apply requires MONGO_URI to name its database explicitly.',
    );
  }
  const label = `${target.hosts.join(',')}/${target.database}`;
  if (confirmTarget !== label) {
    throw new Error(`Apply requires ${CONFIRM_TARGET_FLAG}${label}.`);
  }
  return label;
}

/**
 * The pre-connect gate, run before MongoClient connects: reads the arguments
 * and, for any write, confirms the target. A refused run touches no database.
 */
export function resolveBackfillRun(
  argv: readonly string[],
  uri: string,
): { applyOn: boolean; applyOff: boolean } {
  const { applyOn, applyOff, confirmTarget } =
    parseReferralBonusBackfillArgs(argv);
  if (applyOn || applyOff) assertBackfillApplyTarget(uri, confirmTarget);
  return { applyOn, applyOff };
}

/**
 * What the backfill does with one account. Reads the stamp and the creation
 * date the way the payout engine reads them (`resolveReferee`,
 * `readStoredDate`), so the script and the engine agree on who is unstamped.
 */
export function classifyBackfillAccount(
  row: BackfillAccountRow,
  cutoff: Date,
): 'stamped' | 'stamp_true' | 'stamp_false' | 'leave' {
  if (typeof row.referral_bonus_eligible === 'boolean') return 'stamped';
  const createdAt = readStoredDate(row.createdAt);
  // No readable creation date: never provably in the window, and never a
  // sign-up by the stamping code, which always saves one. No saved state
  // means off (owner, 2 Oct 2026; founder decision D16).
  if (!createdAt) return 'stamp_false';
  const at = createdAt.getTime();
  if (at >= WINDOW_START.getTime() && at < WINDOW_END.getTime()) {
    return 'stamp_true';
  }
  if (at < cutoff.getTime()) return 'stamp_false';
  // Created at or after the cut-off: possibly while the switch was on.
  return 'leave';
}

/** An inviter as the payout engine reads one: a non-blank string. */
function isInvited(row: BackfillAccountRow): boolean {
  return typeof row.referred_by === 'string' && row.referred_by.trim() !== '';
}

function batches<T>(items: readonly T[]): T[][] {
  const out: T[][] = [];
  for (let start = 0; start < items.length; start += BACKFILL_BATCH_SIZE) {
    out.push(items.slice(start, start + BACKFILL_BATCH_SIZE));
  }
  return out;
}

/** Accounts in a group, the invited ones, and their owed purchases. */
async function describeGroup(
  conversions: ReferralBonusBackfillCollections['conversions'],
  rows: readonly BackfillAccountRow[],
): Promise<BackfillGroup> {
  const invitedIds = rows.filter(isInvited).map((row) => row._id);
  let owed = 0;
  let due = 0;
  for (const ids of batches(invitedIds)) {
    owed += await conversions.countDocuments({
      user_id: { $in: ids },
      referral_bonus_dispatch_status: OWED,
    });
    // The nightly sweep's own filter: approved, completed, retries left.
    due += await conversions.countDocuments({
      ...unsettledBonusFilter(SWEEP_CLOCK_IGNORED),
      user_id: { $in: ids },
    });
  }
  return {
    accounts: rows.length,
    invited_accounts: invitedIds.length,
    owed_purchases: owed,
    owed_purchases_due: due,
  };
}

/**
 * --apply-off reaches accounts created before this instant: the run's start,
 * or the first time the activity log records the switch turned on, whichever
 * is earlier. A newer account may have signed up while the switch was on, and
 * stamping it `false` would write off a bonus owed under case 1.
 */
function applyOffCutoff(
  runStartedAt: Date,
  switchFirstOnAt: Date | null,
): Date {
  return switchFirstOnAt && switchFirstOnAt.getTime() < runStartedAt.getTime()
    ? switchFirstOnAt
    : runStartedAt;
}

export async function planReferralBonusBackfill(input: {
  collections: ReferralBonusBackfillCollections;
  runStartedAt: Date;
}): Promise<BackfillPlan> {
  const { collections, runStartedAt } = input;
  const programme = await collections.programmes.findOne(
    {},
    {
      projection: {
        inviter_bonus_started_at: 1,
        referral_bonus_enabled: 1,
        referral_bonus_paused: 1,
      },
    },
  );
  const [firstOn] = await collections.activity
    .find(SWITCH_TURNED_ON_FILTER, {
      projection: { occurred_at: 1 },
      sort: { occurred_at: 1 },
      limit: 1,
    })
    .toArray();
  const switchFirstOnAt = readStoredDate(firstOn?.occurred_at);
  const switchOnNow = programme?.referral_bonus_enabled === true;
  const cutoff = applyOffCutoff(runStartedAt, switchFirstOnAt);

  const rows = await collections.users
    .find(UNSTAMPED_FILTER, {
      projection: {
        _id: 1,
        createdAt: 1,
        referred_by: 1,
        referral_bonus_eligible: 1,
      },
    })
    .toArray();
  const stampTrue: BackfillAccountRow[] = [];
  const stampFalse: BackfillAccountRow[] = [];
  let withoutCreatedAt = 0;
  let left = 0;
  for (const row of rows) {
    const decision = classifyBackfillAccount(row, cutoff);
    if (decision === 'stamp_true') stampTrue.push(row);
    if (decision === 'stamp_false') {
      stampFalse.push(row);
      if (!readStoredDate(row.createdAt)) withoutCreatedAt += 1;
    }
    if (decision === 'leave') left += 1;
  }

  const stampTrueGroup = await describeGroup(
    collections.conversions,
    stampTrue,
  );
  const stampFalseGroup = await describeGroup(
    collections.conversions,
    stampFalse,
  );
  // The denominator, so "0 matched" cannot read as a clean result when the
  // run simply reached an empty database.
  const usersTotal = await collections.users.estimatedDocumentCount();

  return {
    report: {
      run_started_at: runStartedAt.toISOString(),
      window_start: WINDOW_START.toISOString(),
      window_end_exclusive: WINDOW_END.toISOString(),
      users_total_estimate: usersTotal,
      unstamped_accounts: stampTrue.length + stampFalse.length + left,
      stamp_true_in_window: stampTrueGroup,
      stamp_false_outside_window: stampFalseGroup,
      stamp_false_without_created_at: withoutCreatedAt,
      apply_off_cutoff: cutoff.toISOString(),
      left_unstamped_after_cutoff: left,
      owed_purchases_becoming_payable: stampTrueGroup.owed_purchases_due,
      owed_purchases_settling_ineligible: stampFalseGroup.owed_purchases_due,
      programme_start_line:
        readStoredDate(programme?.inviter_bonus_started_at)?.toISOString() ??
        null,
      programme_switch_on: switchOnNow,
      programme_hold_on: programme?.referral_bonus_paused === true,
      switch_first_turned_on_at: switchFirstOnAt?.toISOString() ?? null,
      apply_off_refused:
        switchOnNow && !switchFirstOnAt ? APPLY_OFF_REFUSED : null,
    },
    stampTrueIds: stampTrue.map((row) => row._id),
    stampFalseIds: stampFalse.map((row) => row._id),
  };
}

/**
 * Stamps the given accounts, at most BACKFILL_BATCH_SIZE per statement. The
 * filter repeats UNSTAMPED_FILTER, so an account stamped since the plan was
 * read keeps its own value, and `referral_bonus_eligible_backfilled_at` marks
 * exactly the accounts this run wrote, for an undo.
 */
async function stampAccounts(
  users: ReferralBonusBackfillCollections['users'],
  ids: readonly unknown[],
  value: boolean,
  runStartedAt: Date,
): Promise<{ matched: number; modified: number }> {
  let matched = 0;
  let modified = 0;
  for (const batch of batches(ids)) {
    const result = await users.updateMany(
      { _id: { $in: batch }, ...UNSTAMPED_FILTER },
      {
        $set: {
          referral_bonus_eligible: value,
          referral_bonus_eligible_backfilled_at: runStartedAt,
        },
      },
    );
    matched += result.matchedCount;
    modified += result.modifiedCount;
  }
  return { matched, modified };
}

export async function runReferralBonusEligibleBackfill(input: {
  collections: ReferralBonusBackfillCollections;
  applyOn: boolean;
  applyOff: boolean;
  runStartedAt: Date;
  log: (line: string) => void;
}): Promise<{
  before: BackfillReport;
  after: BackfillReport | null;
  stampedTrue: number;
  stampedFalse: number;
}> {
  const { collections, applyOn, applyOff, runStartedAt, log } = input;
  const plan = await planReferralBonusBackfill({ collections, runStartedAt });
  log(`plan ${JSON.stringify(plan.report, null, 2)}`);
  if (!applyOn && !applyOff) {
    log(
      'DRY RUN: nothing written. To write, rerun with --apply and/or --apply-off and --confirm-target=<the target above>.',
    );
    return {
      before: plan.report,
      after: null,
      stampedTrue: 0,
      stampedFalse: 0,
    };
  }
  // Every refusal is answered before the first write, so a refused run
  // writes nothing at all.
  if (applyOff && plan.report.apply_off_refused) {
    throw new Error(`--apply-off refused: ${plan.report.apply_off_refused}.`);
  }
  let stampedTrue = 0;
  let stampedFalse = 0;
  if (applyOn) {
    const result = await stampAccounts(
      collections.users,
      plan.stampTrueIds,
      true,
      runStartedAt,
    );
    stampedTrue = result.modified;
    log(
      `applied ${JSON.stringify({ applied: 'stamp_true_in_window', matched: result.matched, modified: result.modified })}`,
    );
  }
  if (applyOff) {
    const result = await stampAccounts(
      collections.users,
      plan.stampFalseIds,
      false,
      runStartedAt,
    );
    stampedFalse = result.modified;
    log(
      `applied ${JSON.stringify({ applied: 'stamp_false_outside_window', matched: result.matched, modified: result.modified })}`,
    );
  }
  // Same run start, so the same cut-off: each write made shows 0 left.
  const after = (await planReferralBonusBackfill({ collections, runStartedAt }))
    .report;
  log(`after ${JSON.stringify(after, null, 2)}`);
  return { before: plan.report, after, stampedTrue, stampedFalse };
}

async function main(): Promise<void> {
  const uri = process.env.MONGO_URI;
  if (!uri) {
    console.error(`${LOG_PREFIX} MONGO_URI is not set. Aborting.`);
    process.exit(1);
  }
  const log = (line: string) => console.log(`${LOG_PREFIX} ${line}`);
  const described = describeMongoTarget(uri);
  log(
    `target: ${
      described
        ? `${described.hosts.join(',')}/${described.database ?? '(default database)'}`
        : 'unreadable MONGO_URI'
    }`,
  );
  const { applyOn, applyOff } = resolveBackfillRun(process.argv.slice(2), uri);
  log(
    `mode: ${
      applyOn || applyOff
        ? `apply (${[applyOn ? '--apply' : '', applyOff ? '--apply-off' : ''].filter(Boolean).join(' ')})`
        : 'dry run (writes nothing)'
    }`,
  );
  // Accounts created after this moment are stamped at sign-up; anything
  // newer and still unstamped is left for a later run.
  const runStartedAt = new Date();

  const client = new MongoClient(uri);
  await client.connect();
  try {
    const db = client.db();
    if (described?.database && db.databaseName !== described.database) {
      throw new Error('Connected database does not match MONGO_URI.');
    }
    await runReferralBonusEligibleBackfill({
      collections: {
        users: db.collection(
          BACKFILL_COLLECTION_NAMES.users,
        ) as unknown as ReferralBonusBackfillCollections['users'],
        conversions: db.collection(
          BACKFILL_COLLECTION_NAMES.conversions,
        ) as unknown as ReferralBonusBackfillCollections['conversions'],
        programmes: db.collection(
          BACKFILL_COLLECTION_NAMES.programmes,
        ) as unknown as ReferralBonusBackfillCollections['programmes'],
        activity: db.collection(
          BACKFILL_COLLECTION_NAMES.activity,
        ) as unknown as ReferralBonusBackfillCollections['activity'],
      },
      applyOn,
      applyOff,
      runStartedAt,
      log,
    });
  } finally {
    await client.close();
  }
}

// Only run when executed directly, so the spec can import the helpers.
if (require.main === module) {
  main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(
      `${LOG_PREFIX} failed:`,
      redactSecrets(message, process.env.MONGO_URI ?? ''),
    );
    process.exit(1);
  });
}
