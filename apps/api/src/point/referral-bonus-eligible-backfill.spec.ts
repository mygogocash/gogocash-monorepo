import { spawnSync } from 'node:child_process';
import path from 'node:path';

import mongoose from 'mongoose';

import { AdminActivityEventSchema } from '../admin/activity/schemas/admin-activity-event.schema';
import { User } from '../user/schemas/user.schema';
import { Conversion } from '../withdraw/schemas/conversion.schema';
import { ReferralProgrammeSchema } from './schemas/referral-programme.schema';
import { unsettledBonusFilter } from './referral-bonus-sweep';
import {
  BACKFILL_BATCH_SIZE,
  BACKFILL_COLLECTION_NAMES,
  SWITCH_TURNED_ON_FILTER,
  UNSTAMPED_FILTER,
  WINDOW_END,
  WINDOW_START,
  assertBackfillApplyTarget,
  classifyBackfillAccount,
  parseReferralBonusBackfillArgs,
  planReferralBonusBackfill,
  resolveBackfillRun,
  runReferralBonusEligibleBackfill,
  type BackfillAccountRow,
  type ReferralBonusBackfillCollections,
} from '../../scripts/backfill-referral-bonus-eligible';

/**
 * #3101, founder decision D16 (28 Oct 2026): --apply-off yes, no claw-back.
 * The backfill decides every account the payout engine reads as unstamped:
 * --apply stamps `true` on the owner's window, --apply-off stamps `false` on
 * every other unstamped account created before the cut-off. These tests pin
 * who each write reaches, what the dry run reports, and that a write never
 * changes an account that already carries a boolean stamp.
 */

const RUN_STARTED_AT = new Date('2026-10-28T12:00:00.000Z');
const IN_WINDOW = new Date('2026-09-25T00:00:00.000Z');
const BEFORE_WINDOW = new Date('2026-09-01T00:00:00.000Z');
const AFTER_WINDOW = new Date('2026-10-10T00:00:00.000Z');
const SWITCH_ON_AT = new Date('2026-10-20T00:00:00.000Z');
const SWEEP_CLOCK_IGNORED = new Date(8_640_000_000_000_000);
const URI =
  'mongodb://backfill-user:s3cr3t-pass@db1.example.net:27017,db2.example.net:27017/gogocash?replicaSet=rs0';
const LABEL = 'db1.example.net:27017,db2.example.net:27017/gogocash';

type Counts = { owed: number; due: number };

type FakeState = {
  users: BackfillAccountRow[];
  programme: Record<string, unknown> | null;
  switchOnRows: Array<{ occurred_at?: unknown }>;
  purchases: Record<string, Counts>;
  onBeforeFirstUpdate?: () => void;
};

type Calls = {
  usersFind: Array<{ filter: Record<string, unknown>; options: unknown }>;
  activityFind: Array<{ filter: Record<string, unknown>; options: unknown }>;
  counts: Array<Record<string, unknown>>;
  updates: Array<{
    filter: Record<string, unknown>;
    update: Record<string, unknown>;
  }>;
};

/**
 * In-memory collections. `users.find` returns every row, stamped ones
 * included, so the script's own re-check is what keeps a stamped account out.
 * `updateMany` honours the stamp guard only when the filter carries it.
 */
function fakeDatabase(state: FakeState): {
  collections: ReferralBonusBackfillCollections;
  calls: Calls;
} {
  const calls: Calls = {
    usersFind: [],
    activityFind: [],
    counts: [],
    updates: [],
  };
  let updated = false;
  const collections: ReferralBonusBackfillCollections = {
    users: {
      find: (filter, options) => {
        calls.usersFind.push({ filter, options });
        return { toArray: async () => state.users.map((row) => ({ ...row })) };
      },
      estimatedDocumentCount: async () => state.users.length,
      updateMany: async (filter, update) => {
        if (!updated) {
          updated = true;
          state.onBeforeFirstUpdate?.();
        }
        calls.updates.push({ filter, update });
        const ids = (filter._id as { $in: unknown[] }).$in;
        const guarded = 'referral_bonus_eligible' in filter;
        const set = (update as { $set: Record<string, unknown> }).$set;
        let matchedCount = 0;
        for (const row of state.users) {
          if (!ids.includes(row._id)) continue;
          if (guarded && typeof row.referral_bonus_eligible === 'boolean') {
            continue;
          }
          matchedCount += 1;
          Object.assign(row, set);
        }
        return { matchedCount, modifiedCount: matchedCount };
      },
    },
    conversions: {
      countDocuments: async (filter) => {
        calls.counts.push(filter);
        const ids = (filter.user_id as { $in: unknown[] }).$in;
        const kind = 'conversion_status' in filter ? 'due' : 'owed';
        return ids.reduce<number>(
          (sum, id) => sum + (state.purchases[String(id)]?.[kind] ?? 0),
          0,
        );
      },
    },
    programmes: {
      // Honours the projection, as the server does, so a field the script
      // stops asking for reads as missing here too.
      findOne: async (_filter, options) =>
        state.programme === null
          ? null
          : Object.fromEntries(
              Object.entries(state.programme).filter(
                ([key]) => options.projection[key] === 1,
              ),
            ),
    },
    activity: {
      find: (filter, options) => {
        calls.activityFind.push({ filter, options });
        return { toArray: async () => state.switchOnRows };
      },
    },
  };
  return { collections, calls };
}

function mixedState(overrides: Partial<FakeState> = {}): FakeState {
  return {
    users: [
      { _id: 'u-in-inv', createdAt: IN_WINDOW, referred_by: 'inviter-1' },
      { _id: 'u-in-solo', createdAt: new Date('2026-09-26T00:00:00.000Z') },
      {
        _id: 'u-before-inv',
        createdAt: BEFORE_WINDOW,
        referred_by: 'inviter-2',
      },
      { _id: 'u-after-blank', createdAt: AFTER_WINDOW, referred_by: '   ' },
      { _id: 'u-nodate-inv', referred_by: 'inviter-3' },
      {
        _id: 'u-stamped',
        createdAt: IN_WINDOW,
        referred_by: 'inviter-4',
        referral_bonus_eligible: true,
      },
      {
        _id: 'u-new',
        createdAt: new Date(RUN_STARTED_AT.getTime() + 60_000),
        referred_by: 'inviter-5',
      },
    ],
    programme: {
      inviter_bonus_started_at: new Date('2026-09-22T14:27:00.000Z'),
      referral_bonus_enabled: false,
      referral_bonus_paused: false,
    },
    switchOnRows: [],
    purchases: {
      'u-in-inv': { owed: 3, due: 2 },
      'u-before-inv': { owed: 2, due: 2 },
      'u-nodate-inv': { owed: 1, due: 0 },
      'u-after-blank': { owed: 4, due: 4 },
      'u-stamped': { owed: 5, due: 5 },
      'u-new': { owed: 1, due: 1 },
    },
    ...overrides,
  };
}

function stampsOf(state: FakeState): Record<string, unknown> {
  return Object.fromEntries(
    state.users.map((row) => [String(row._id), row.referral_bonus_eligible]),
  );
}

function rowOf(state: FakeState, id: string): BackfillAccountRow {
  const row = state.users.find((candidate) => candidate._id === id);
  if (!row) throw new Error(`fixture has no ${id}`);
  return row;
}

function thrownMessage(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  return '';
}

function run(
  state: FakeState,
  flags: { applyOn: boolean; applyOff: boolean },
  database = fakeDatabase(state),
) {
  const lines: string[] = [];
  const result = runReferralBonusEligibleBackfill({
    collections: database.collections,
    ...flags,
    runStartedAt: RUN_STARTED_AT,
    log: (line) => lines.push(line),
  });
  return { result, lines, calls: database.calls, database };
}

describe('parseReferralBonusBackfillArgs (#3101)', () => {
  it('given no arguments > then it is a dry run with no target', () => {
    expect(parseReferralBonusBackfillArgs([])).toEqual({
      applyOn: false,
      applyOff: false,
      confirmTarget: null,
    });
  });

  it('given --apply and --apply-off with a target > then both writes are asked for', () => {
    expect(
      parseReferralBonusBackfillArgs([
        '--apply',
        '--apply-off',
        `--confirm-target=${LABEL}`,
      ]),
    ).toEqual({ applyOn: true, applyOff: true, confirmTarget: LABEL });
  });

  it('given one apply flag > then only that write is asked for', () => {
    const confirm = `--confirm-target=${LABEL}`;
    expect({
      on: parseReferralBonusBackfillArgs(['--apply', confirm]),
      off: parseReferralBonusBackfillArgs(['--apply-off', confirm]),
    }).toEqual({
      on: { applyOn: true, applyOff: false, confirmTarget: LABEL },
      off: { applyOn: false, applyOff: true, confirmTarget: LABEL },
    });
  });

  it('given --dry-run beside an apply flag > then the dry run wins', () => {
    expect(
      parseReferralBonusBackfillArgs(['--apply', '--apply-off', '--dry-run']),
    ).toEqual({ applyOn: false, applyOff: false, confirmTarget: null });
  });

  it('given an unknown argument > then it refuses instead of quietly running a dry run', () => {
    expect(
      thrownMessage(() => parseReferralBonusBackfillArgs(['--apply-of'])),
    ).toBe(
      'Unknown argument --apply-of: expected --apply, --apply-off, --dry-run or --confirm-target=<hosts>/<database>.',
    );
  });
});

describe('assertBackfillApplyTarget (#3101)', () => {
  it('given the confirmed target names the same hosts and database > then it returns that label', () => {
    expect(assertBackfillApplyTarget(URI, LABEL)).toBe(LABEL);
  });

  it('given no target or a different one > then it refuses, naming the target and never the password', () => {
    const expected = `Apply requires --confirm-target=${LABEL}.`;
    const missing = thrownMessage(() => assertBackfillApplyTarget(URI, null));
    const partial = thrownMessage(() =>
      assertBackfillApplyTarget(URI, 'db1.example.net:27017/gogocash'),
    );
    expect({ missing, partial }).toEqual({
      missing: expected,
      partial: expected,
    });
    expect(`${missing} ${partial}`).not.toContain('s3cr3t-pass');
  });

  it('given a URI that names no database, or cannot be read > then it refuses to apply', () => {
    expect(
      thrownMessage(() =>
        assertBackfillApplyTarget(
          'mongodb://backfill-user:s3cr3t-pass@db1.example.net:27017',
          'db1.example.net:27017/',
        ),
      ),
    ).toBe('Apply requires MONGO_URI to name its database explicitly.');
    expect(
      thrownMessage(() => assertBackfillApplyTarget('not-a-mongo-uri', LABEL)),
    ).toBe('MONGO_URI could not be read safely; refusing to apply.');
  });
});

describe('resolveBackfillRun (#3101)', () => {
  it('given a write flag and no target > then it refuses, naming the target, before any write is asked for', () => {
    const expected = `Apply requires --confirm-target=${LABEL}.`;
    expect({
      on: thrownMessage(() => resolveBackfillRun(['--apply'], URI)),
      off: thrownMessage(() => resolveBackfillRun(['--apply-off'], URI)),
    }).toEqual({ on: expected, off: expected });
  });

  it('given a dry run, or one write with its target > then only the asked-for write is returned and nothing is refused', () => {
    const confirm = `--confirm-target=${LABEL}`;
    expect({
      dryRun: resolveBackfillRun([], URI),
      on: resolveBackfillRun(['--apply', confirm], URI),
      off: resolveBackfillRun(['--apply-off', confirm], URI),
    }).toEqual({
      dryRun: { applyOn: false, applyOff: false },
      on: { applyOn: true, applyOff: false },
      off: { applyOn: false, applyOff: true },
    });
  });
});

describe('classifyBackfillAccount (#3101)', () => {
  it('pins the owner window: 22 Sep 2026 14:27 UTC inclusive to 2 Oct 2026 06:53 UTC exclusive', () => {
    expect([WINDOW_START.toISOString(), WINDOW_END.toISOString()]).toEqual([
      '2026-09-22T14:27:00.000Z',
      '2026-10-02T06:53:00.000Z',
    ]);
  });

  it('given a boolean stamp > then the account is already decided, true or false', () => {
    expect(
      [true, false].map((stamp) =>
        classifyBackfillAccount(
          { _id: 'a', createdAt: IN_WINDOW, referral_bonus_eligible: stamp },
          RUN_STARTED_AT,
        ),
      ),
    ).toEqual(['stamped', 'stamped']);
  });

  it('given a stored stamp that is not a boolean > then it is unstamped, as the payout engine reads it', () => {
    expect([
      classifyBackfillAccount(
        { _id: 'a', createdAt: IN_WINDOW, referral_bonus_eligible: null },
        RUN_STARTED_AT,
      ),
      classifyBackfillAccount(
        { _id: 'b', createdAt: AFTER_WINDOW, referral_bonus_eligible: 'true' },
        RUN_STARTED_AT,
      ),
    ]).toEqual(['stamp_true', 'stamp_false']);
  });

  it('given the window edges > then the start is inside and the end is outside', () => {
    const at = (ms: number) =>
      classifyBackfillAccount(
        { _id: 'a', createdAt: new Date(ms) },
        RUN_STARTED_AT,
      );
    expect({
      start: at(WINDOW_START.getTime()),
      beforeStart: at(WINDOW_START.getTime() - 1),
      lastInside: at(WINDOW_END.getTime() - 1),
      end: at(WINDOW_END.getTime()),
    }).toEqual({
      start: 'stamp_true',
      beforeStart: 'stamp_false',
      lastInside: 'stamp_true',
      end: 'stamp_false',
    });
  });

  it('given no readable creation date > then --apply-off decides it', () => {
    expect([
      classifyBackfillAccount({ _id: 'a' }, RUN_STARTED_AT),
      classifyBackfillAccount(
        { _id: 'b', createdAt: 'not a date' },
        RUN_STARTED_AT,
      ),
    ]).toEqual(['stamp_false', 'stamp_false']);
  });

  it('given a creation date stored as an ISO string inside the window > then it reads it as the engine does', () => {
    expect(
      classifyBackfillAccount(
        { _id: 'a', createdAt: '2026-09-25T00:00:00.000Z' },
        RUN_STARTED_AT,
      ),
    ).toBe('stamp_true');
  });

  it('given an account created at or after the cut-off > then no write reaches it', () => {
    expect({
      atCutoff: classifyBackfillAccount(
        { _id: 'a', createdAt: RUN_STARTED_AT },
        RUN_STARTED_AT,
      ),
      justBefore: classifyBackfillAccount(
        { _id: 'b', createdAt: new Date(RUN_STARTED_AT.getTime() - 1) },
        RUN_STARTED_AT,
      ),
    }).toEqual({ atCutoff: 'leave', justBefore: 'stamp_false' });
  });
});

describe('planReferralBonusBackfill (#3101)', () => {
  it('given a mix of accounts > then the report counts exactly what each write would decide', async () => {
    const state = mixedState();
    const { collections } = fakeDatabase(state);

    const plan = await planReferralBonusBackfill({
      collections,
      runStartedAt: RUN_STARTED_AT,
    });

    expect(plan.report).toEqual({
      run_started_at: '2026-10-28T12:00:00.000Z',
      window_start: '2026-09-22T14:27:00.000Z',
      window_end_exclusive: '2026-10-02T06:53:00.000Z',
      users_total_estimate: 7,
      unstamped_accounts: 6,
      stamp_true_in_window: {
        accounts: 2,
        invited_accounts: 1,
        owed_purchases: 3,
        owed_purchases_due: 2,
      },
      stamp_false_outside_window: {
        accounts: 3,
        invited_accounts: 2,
        owed_purchases: 3,
        owed_purchases_due: 2,
      },
      stamp_false_without_created_at: 1,
      apply_off_cutoff: '2026-10-28T12:00:00.000Z',
      left_unstamped_after_cutoff: 1,
      owed_purchases_becoming_payable: 2,
      owed_purchases_settling_ineligible: 2,
      programme_start_line: '2026-09-22T14:27:00.000Z',
      programme_switch_on: false,
      programme_hold_on: false,
      switch_first_turned_on_at: null,
      apply_off_refused: null,
    });
    expect({ on: plan.stampTrueIds, off: plan.stampFalseIds }).toEqual({
      on: ['u-in-inv', 'u-in-solo'],
      off: ['u-before-inv', 'u-after-blank', 'u-nodate-inv'],
    });
  });

  it('given the two groups owe different due counts > then each owed-purchases number comes from its own group', async () => {
    const state = mixedState({
      purchases: {
        ...mixedState().purchases,
        'u-before-inv': { owed: 2, due: 1 },
      },
    });
    const { collections } = fakeDatabase(state);

    const plan = await planReferralBonusBackfill({
      collections,
      runStartedAt: RUN_STARTED_AT,
    });

    expect({
      payable: plan.report.owed_purchases_becoming_payable,
      ineligible: plan.report.owed_purchases_settling_ineligible,
    }).toEqual({ payable: 2, ineligible: 1 });
  });

  it('given invited accounts > then owed purchases are counted as owed and as the nightly sweep would pick them up', async () => {
    const state = mixedState();
    const { collections, calls } = fakeDatabase(state);

    await planReferralBonusBackfill({
      collections,
      runStartedAt: RUN_STARTED_AT,
    });

    expect(calls.counts).toEqual([
      {
        user_id: { $in: ['u-in-inv'] },
        referral_bonus_dispatch_status: { $in: ['pending', 'failed'] },
      },
      {
        ...unsettledBonusFilter(SWEEP_CLOCK_IGNORED),
        user_id: { $in: ['u-in-inv'] },
      },
      {
        user_id: { $in: ['u-before-inv', 'u-nodate-inv'] },
        referral_bonus_dispatch_status: { $in: ['pending', 'failed'] },
      },
      {
        ...unsettledBonusFilter(SWEEP_CLOCK_IGNORED),
        user_id: { $in: ['u-before-inv', 'u-nodate-inv'] },
      },
    ]);
  });

  it('given the users read > then it asks the server only for accounts with no boolean stamp', async () => {
    const state = mixedState();
    const { collections, calls } = fakeDatabase(state);

    await planReferralBonusBackfill({
      collections,
      runStartedAt: RUN_STARTED_AT,
    });

    expect({ constant: UNSTAMPED_FILTER, read: calls.usersFind }).toEqual({
      constant: { referral_bonus_eligible: { $nin: [true, false] } },
      read: [
        {
          filter: { referral_bonus_eligible: { $nin: [true, false] } },
          options: {
            projection: {
              _id: 1,
              createdAt: 1,
              referred_by: 1,
              referral_bonus_eligible: 1,
            },
          },
        },
      ],
    });
  });

  it('given the activity log records the switch turned on before the run > then the cut-off moves back to that moment', async () => {
    const state = mixedState({ switchOnRows: [{ occurred_at: SWITCH_ON_AT }] });
    state.users.push({
      _id: 'u-after-on',
      createdAt: new Date('2026-10-22T00:00:00.000Z'),
      referred_by: 'inviter-6',
    });
    const { collections, calls } = fakeDatabase(state);

    const plan = await planReferralBonusBackfill({
      collections,
      runStartedAt: RUN_STARTED_AT,
    });

    expect({
      cutoff: plan.report.apply_off_cutoff,
      firstOn: plan.report.switch_first_turned_on_at,
      left: plan.report.left_unstamped_after_cutoff,
      refused: plan.report.apply_off_refused,
      off: plan.stampFalseIds,
      logRead: calls.activityFind,
    }).toEqual({
      cutoff: '2026-10-20T00:00:00.000Z',
      firstOn: '2026-10-20T00:00:00.000Z',
      left: 2,
      refused: null,
      off: ['u-before-inv', 'u-after-blank', 'u-nodate-inv'],
      logRead: [
        {
          filter: {
            action: 'referral_programme.updated',
            'metadata.changes': {
              $elemMatch: { field: 'referral_bonus_enabled', to: true },
            },
          },
          options: {
            projection: { occurred_at: 1 },
            sort: { occurred_at: 1 },
            limit: 1,
          },
        },
      ],
    });
    expect(SWITCH_TURNED_ON_FILTER).toEqual(calls.activityFind[0].filter);
  });

  it('given the activity log records the switch turned on after the run started > then the cut-off stays at the run start and the newer account is left', async () => {
    const state = mixedState({
      switchOnRows: [
        { occurred_at: new Date(RUN_STARTED_AT.getTime() + 3_600_000) },
      ],
    });
    const { collections } = fakeDatabase(state);

    const plan = await planReferralBonusBackfill({
      collections,
      runStartedAt: RUN_STARTED_AT,
    });

    expect({
      cutoff: plan.report.apply_off_cutoff,
      left: plan.report.left_unstamped_after_cutoff,
    }).toEqual({ cutoff: '2026-10-28T12:00:00.000Z', left: 1 });
  });

  it('given the switch is on now with no record of it being turned on > then the report says --apply-off would refuse', async () => {
    const state = mixedState({
      programme: {
        inviter_bonus_started_at: new Date('2026-09-22T14:27:00.000Z'),
        referral_bonus_enabled: true,
        referral_bonus_paused: false,
      },
    });
    const { collections } = fakeDatabase(state);

    const plan = await planReferralBonusBackfill({
      collections,
      runStartedAt: RUN_STARTED_AT,
    });

    expect({
      switchOn: plan.report.programme_switch_on,
      refused: plan.report.apply_off_refused,
    }).toEqual({
      switchOn: true,
      refused:
        'the Referral bonus switch is on and the admin activity log has no record of it being turned on, so accounts that signed up while it was on cannot be told apart; decide them by hand',
    });
  });

  it('given the switch is on now and the log says when it was turned on > then --apply-off is allowed up to that moment', async () => {
    const state = mixedState({
      programme: {
        inviter_bonus_started_at: new Date('2026-09-22T14:27:00.000Z'),
        referral_bonus_enabled: true,
        referral_bonus_paused: true,
      },
      switchOnRows: [{ occurred_at: SWITCH_ON_AT }],
    });
    const { collections } = fakeDatabase(state);

    const plan = await planReferralBonusBackfill({
      collections,
      runStartedAt: RUN_STARTED_AT,
    });

    expect({
      refused: plan.report.apply_off_refused,
      cutoff: plan.report.apply_off_cutoff,
      hold: plan.report.programme_hold_on,
    }).toEqual({
      refused: null,
      cutoff: '2026-10-20T00:00:00.000Z',
      hold: true,
    });
  });

  it('given no programme record > then the switch reads as off, so --apply-off is not refused', async () => {
    const state = mixedState({ programme: null });
    const { collections } = fakeDatabase(state);

    const plan = await planReferralBonusBackfill({
      collections,
      runStartedAt: RUN_STARTED_AT,
    });

    expect({
      switchOn: plan.report.programme_switch_on,
      refused: plan.report.apply_off_refused,
      startLine: plan.report.programme_start_line,
      hold: plan.report.programme_hold_on,
    }).toEqual({
      switchOn: false,
      refused: null,
      startLine: null,
      hold: false,
    });
  });

  it('given an inviter stored as a number > then the account is counted, but not as invited', async () => {
    const state = mixedState();
    state.users.push({
      _id: 'u-num-inv',
      createdAt: IN_WINDOW,
      referred_by: 12345,
    });
    const { collections } = fakeDatabase(state);

    const plan = await planReferralBonusBackfill({
      collections,
      runStartedAt: RUN_STARTED_AT,
    });

    expect({
      ids: plan.stampTrueIds,
      accounts: plan.report.stamp_true_in_window.accounts,
      invited: plan.report.stamp_true_in_window.invited_accounts,
    }).toEqual({
      ids: ['u-in-inv', 'u-in-solo', 'u-num-inv'],
      accounts: 3,
      invited: 1,
    });
  });
});

describe('runReferralBonusEligibleBackfill (#3101)', () => {
  it('given a dry run > then the plan is printed, nothing is written and it says so', async () => {
    const state = mixedState();
    const { result, lines, calls } = run(state, {
      applyOn: false,
      applyOff: false,
    });

    const outcome = await result;

    expect({
      updates: calls.updates.length,
      after: outcome.after,
      stamped: [outcome.stampedTrue, outcome.stampedFalse],
      saidDryRun: lines.some((line) =>
        line.startsWith('DRY RUN: nothing written.'),
      ),
    }).toEqual({ updates: 0, after: null, stamped: [0, 0], saidDryRun: true });
    expect(stampsOf(state)['u-stamped']).toBe(true);
    expect(lines[0]).toBe(`plan ${JSON.stringify(outcome.before, null, 2)}`);
  });

  it('given --apply > then only the window accounts are stamped true, marked with the run, none is left, and the plan and after report are printed', async () => {
    const state = mixedState();
    const { result, lines, calls } = run(state, {
      applyOn: true,
      applyOff: false,
    });

    const outcome = await result;

    expect({
      first: lines[0],
      last: lines[lines.length - 1],
    }).toEqual({
      first: `plan ${JSON.stringify(outcome.before, null, 2)}`,
      last: `after ${JSON.stringify(outcome.after, null, 2)}`,
    });

    expect(calls.updates).toEqual([
      {
        filter: {
          _id: { $in: ['u-in-inv', 'u-in-solo'] },
          referral_bonus_eligible: { $nin: [true, false] },
        },
        update: {
          $set: {
            referral_bonus_eligible: true,
            referral_bonus_eligible_backfilled_at: RUN_STARTED_AT,
          },
        },
      },
    ]);
    expect(stampsOf(state)).toEqual({
      'u-in-inv': true,
      'u-in-solo': true,
      'u-before-inv': undefined,
      'u-after-blank': undefined,
      'u-nodate-inv': undefined,
      'u-stamped': true,
      'u-new': undefined,
    });
    expect({
      stampedTrue: outcome.stampedTrue,
      leftInWindow: outcome.after?.stamp_true_in_window.accounts,
      stillToStampFalse: outcome.after?.stamp_false_outside_window.accounts,
      stampedRowMarked:
        'referral_bonus_eligible_backfilled_at' in rowOf(state, 'u-stamped'),
    }).toEqual({
      stampedTrue: 2,
      leftInWindow: 0,
      stillToStampFalse: 3,
      stampedRowMarked: false,
    });
  });

  it('given --apply-off > then every other unstamped account before the cut-off is stamped false and nothing else moves', async () => {
    const state = mixedState();
    const { result } = run(state, { applyOn: false, applyOff: true });

    const outcome = await result;

    expect(stampsOf(state)).toEqual({
      'u-in-inv': undefined,
      'u-in-solo': undefined,
      'u-before-inv': false,
      'u-after-blank': false,
      'u-nodate-inv': false,
      'u-stamped': true,
      'u-new': undefined,
    });
    expect({
      stampedFalse: outcome.stampedFalse,
      leftOutside: outcome.after?.stamp_false_outside_window.accounts,
      leftAfterCutoff: outcome.after?.left_unstamped_after_cutoff,
    }).toEqual({ stampedFalse: 3, leftOutside: 0, leftAfterCutoff: 1 });
  });

  it('given a second run of both writes > then it changes nothing', async () => {
    const state = mixedState();
    const database = fakeDatabase(state);
    await run(state, { applyOn: true, applyOff: true }, database).result;
    const afterFirst = stampsOf(state);

    const second = await run(state, { applyOn: true, applyOff: true }, database)
      .result;

    expect({
      stamped: [second.stampedTrue, second.stampedFalse],
      updatesAcrossBothRuns: database.calls.updates.length,
      unstampedBeforeSecond: second.before.unstamped_accounts,
      stamps: stampsOf(state),
    }).toEqual({
      stamped: [0, 0],
      updatesAcrossBothRuns: 2,
      unstampedBeforeSecond: 1,
      stamps: afterFirst,
    });
  });

  it('given --apply-off would refuse > then nothing is written, not even the --apply half', async () => {
    const state = mixedState({
      programme: {
        inviter_bonus_started_at: null,
        referral_bonus_enabled: true,
        referral_bonus_paused: false,
      },
    });
    const before = stampsOf(state);
    const { result, calls } = run(state, { applyOn: true, applyOff: true });

    await expect(result).rejects.toThrow('--apply-off refused:');
    expect({ updates: calls.updates.length, stamps: stampsOf(state) }).toEqual({
      updates: 0,
      stamps: before,
    });
  });

  it('given --apply-off alone would refuse > then it throws before any write', async () => {
    const state = mixedState({
      programme: {
        inviter_bonus_started_at: null,
        referral_bonus_enabled: true,
        referral_bonus_paused: false,
      },
    });
    const before = stampsOf(state);
    const { result, calls } = run(state, { applyOn: false, applyOff: true });

    await expect(result).rejects.toThrow('--apply-off refused:');
    expect({ updates: calls.updates.length, stamps: stampsOf(state) }).toEqual({
      updates: 0,
      stamps: before,
    });
  });

  it('given --apply alone while --apply-off would refuse > then the window is still stamped true', async () => {
    const state = mixedState({
      programme: {
        inviter_bonus_started_at: null,
        referral_bonus_enabled: true,
        referral_bonus_paused: false,
      },
    });
    const { result, calls } = run(state, { applyOn: true, applyOff: false });

    const outcome = await result;

    expect({
      ids: calls.updates.map(
        (call) => (call.filter._id as { $in: unknown[] }).$in,
      ),
      stampedTrue: outcome.stampedTrue,
    }).toEqual({ ids: [['u-in-inv', 'u-in-solo']], stampedTrue: 2 });
  });

  it('given more accounts than one batch > then no statement carries more than BACKFILL_BATCH_SIZE ids', async () => {
    const users: BackfillAccountRow[] = Array.from({ length: 501 }, (_, i) => ({
      _id: `b-${i}`,
      createdAt: BEFORE_WINDOW,
      referred_by: 'inviter-1',
    }));
    const state = mixedState({ users, purchases: {} });
    const { result, calls } = run(state, { applyOn: false, applyOff: true });

    const outcome = await result;

    const sizes = (filters: Array<Record<string, unknown>>, key: string) =>
      filters.map((filter) => (filter[key] as { $in: unknown[] }).$in.length);
    expect({
      batch: BACKFILL_BATCH_SIZE,
      writes: sizes(
        calls.updates.map((call) => call.filter),
        '_id',
      ),
      counts: sizes(calls.counts, 'user_id'),
      stampedFalse: outcome.stampedFalse,
    }).toEqual({
      batch: 500,
      writes: [500, 1],
      counts: [500, 500, 1, 1],
      stampedFalse: 501,
    });
  });

  it('given an account stamped between the plan and the write > then the write leaves its own value alone', async () => {
    const state = mixedState();
    state.onBeforeFirstUpdate = () => {
      rowOf(state, 'u-before-inv').referral_bonus_eligible = true;
    };
    const { result } = run(state, { applyOn: false, applyOff: true });

    const outcome = await result;

    expect({
      kept: rowOf(state, 'u-before-inv').referral_bonus_eligible,
      stampedFalse: outcome.stampedFalse,
    }).toEqual({ kept: true, stampedFalse: 2 });
  });
});

describe('backfill-referral-bonus-eligible CLI (#3101)', () => {
  const REFUSAL = 'failed: Apply requires --confirm-target=127.0.0.1:1/none.';

  it.each(['--apply', '--apply-off'])(
    'given %s and no --confirm-target > then it refuses before it connects',
    (flag) => {
      const result = spawnSync(
        process.execPath,
        [
          '-r',
          './scripts/register-swc-runtime.cjs',
          'scripts/backfill-referral-bonus-eligible.ts',
          flag,
        ],
        {
          cwd: path.resolve(__dirname, '../..'),
          env: {
            ...process.env,
            MONGO_URI:
              'mongodb://127.0.0.1:1/none?serverSelectionTimeoutMS=500',
          },
          encoding: 'utf8',
        },
      );

      expect({
        status: result.status,
        // The refusal line, or the whole stderr when the refusal is missing.
        refusal: result.stderr.includes(REFUSAL) ? REFUSAL : result.stderr,
        announcedApply: result.stdout.includes('mode: apply'),
      }).toEqual({ status: 1, refusal: REFUSAL, announcedApply: false });
    },
  );

  it('given a refused argument and a password in MONGO_URI > then the password is redacted from the error and kept off stdout', () => {
    const result = spawnSync(
      process.execPath,
      [
        '-r',
        './scripts/register-swc-runtime.cjs',
        'scripts/backfill-referral-bonus-eligible.ts',
        '--confirm-targt=s3cr3t-pass',
      ],
      {
        cwd: path.resolve(__dirname, '../..'),
        env: {
          ...process.env,
          MONGO_URI:
            'mongodb://backfill-user:s3cr3t-pass@127.0.0.1:1/none?serverSelectionTimeoutMS=500',
        },
        encoding: 'utf8',
      },
    );

    expect({
      status: result.status,
      failed: result.stderr.includes('failed: Unknown argument'),
      leaked: result.stderr.includes('s3cr3t-pass'),
      leakedToStdout: result.stdout.includes('s3cr3t-pass'),
      target: result.stdout.includes(
        '[backfill-referral-bonus-eligible] target: 127.0.0.1:1/none',
      ),
    }).toEqual({
      status: 1,
      failed: true,
      leaked: false,
      leakedToStdout: false,
      target: true,
    });
  });

  it('given a refused argument and a MONGO_URI that cannot be split > then the target reads unreadable and the password is on neither stream', () => {
    const result = spawnSync(
      process.execPath,
      [
        '-r',
        './scripts/register-swc-runtime.cjs',
        'scripts/backfill-referral-bonus-eligible.ts',
        '--confirm-targt=x',
      ],
      {
        cwd: path.resolve(__dirname, '../..'),
        env: {
          ...process.env,
          MONGO_URI:
            'mongodb://backfill-user:s3cr/et-pass@127.0.0.1:1/none?serverSelectionTimeoutMS=500',
        },
        encoding: 'utf8',
      },
    );

    expect({
      status: result.status,
      target: result.stdout.includes(
        '[backfill-referral-bonus-eligible] target: unreadable MONGO_URI',
      ),
      leakedToStdout: result.stdout.includes('et-pass'),
      leakedToStderr: result.stderr.includes('et-pass'),
    }).toEqual({
      status: 1,
      target: true,
      leakedToStdout: false,
      leakedToStderr: false,
    });
  });

  it('given no MONGO_URI > then it aborts before it reads the arguments or connects', () => {
    const env = { ...process.env };
    delete env.MONGO_URI;
    const result = spawnSync(
      process.execPath,
      [
        '-r',
        './scripts/register-swc-runtime.cjs',
        'scripts/backfill-referral-bonus-eligible.ts',
      ],
      {
        cwd: path.resolve(__dirname, '../..'),
        env,
        encoding: 'utf8',
      },
    );

    expect({
      status: result.status,
      aborted: result.stderr.includes('MONGO_URI is not set. Aborting.'),
    }).toEqual({ status: 1, aborted: true });
  });
});

describe('main() collection names (#3101)', () => {
  it('given main() reads the users, conversions, programmes and activity collections > then each name is the collection its schema or model stores in', () => {
    expect({
      users: BACKFILL_COLLECTION_NAMES.users,
      conversions: BACKFILL_COLLECTION_NAMES.conversions,
      programmes: BACKFILL_COLLECTION_NAMES.programmes,
      activity: BACKFILL_COLLECTION_NAMES.activity,
    }).toEqual({
      // The User and Conversion schemas set no `collection` option, so their
      // models store in Mongoose's pluralized model name.
      users: mongoose.pluralize()!(User.name),
      conversions: mongoose.pluralize()!(Conversion.name),
      programmes: ReferralProgrammeSchema.get('collection'),
      activity: AdminActivityEventSchema.get('collection'),
    });
  });
});
