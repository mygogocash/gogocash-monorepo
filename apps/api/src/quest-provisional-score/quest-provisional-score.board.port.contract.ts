import { Types } from 'mongoose';

import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type { QuestProvisionalScoreBoardPort } from './quest-provisional-score.board.port';

/**
 * The board port's contract (#6403 Part 5), store-neutral: it reaches the
 * store only through the port and the harness. Run on MongoDB
 * (`*.board.port.contract.mongo.spec.ts`, a replica set) and on the
 * stand-in (`*.board.port.contract.fake.spec.ts`, which PR CI runs).
 *
 * Every read meets, for each predicate, a decoy that differs in that
 * predicate alone and is stored BEFORE the rows it should find, so a read
 * that lost the predicate answers the decoy. Every predicate a missing field
 * changes (equality on a field a row may lack, `$in`, `$gt`, the lease key)
 * meets a row stored without the field, so a read that let a missing field
 * in answers it. Sorted reads store rows whose sort keys disagree with their
 * stored order. Answers are compared whole, with their types (ObjectIds and
 * Dates), and are plain rows.
 */

export type BoardCollection =
  'quests' | 'users' | 'projections' | 'jobs' | 'leases';

export interface BoardContractHarnessCapabilities {
  /** PostgreSQL `quests` (0030_quests.sql) has `name`, not `title`. */
  questNameField?: 'title' | 'name';
  /** PostgreSQL `quests` lacks `provisional_scoring_frozen_at_is_null` marker. */
  omitFrozenAtNull?: boolean;
  /** PostgreSQL `score` is typed double precision; string decoys cannot insert. */
  skipStringScoreDecoy?: boolean;
  /** PostgreSQL `users.id` is NOT NULL PRIMARY KEY. */
  skipNullUserIdSeed?: boolean;
}

export interface BoardContractHarness {
  port(): QuestProvisionalScoreBoardPort;
  reset(): Promise<void>;
  /** Stores rows as given (no defaults, no casts), in order. */
  seed(collection: BoardCollection, rows: Row[]): Promise<void>;
  /** The same port over a store whose every read fails. */
  brokenPort(): QuestProvisionalScoreBoardPort;
  isStoreFailure(error: unknown): boolean;
  capabilities?: BoardContractHarnessCapabilities;
}

type Row = Record<string, unknown>;

const oid = (n: number, group = 1) =>
  new Types.ObjectId(
    `6403b5${group.toString(16).padStart(2, '0')}${n.toString(16).padStart(16, '0')}`,
  );
const NOW = new Date('2026-11-15T05:00:00.000Z');
const minutesAgo = (n: number) => new Date(NOW.getTime() - n * 60_000);

const QUEST = oid(1);
const OTHER_QUEST = oid(2);
const UNKNOWN_QUEST = oid(99);
const member = (n: number) => oid(n, 2);
const GHOST = member(99);

const GAP_SCAN_KEY = 'quest-provisional-score:gap-scan:v1';
const POINT_GAP_SCAN_KEY = 'quest-provisional-score:point-gap-scan:v1';
const RECONCILIATION_KEY =
  'quest-provisional-score:authoritative-reconciliation:v1';

const SCORING = {
  policy: 'tracked_pending_v1',
  state: 'live',
  projection_version: 2,
  window_start_at: new Date('2026-11-01T00:00:00.000Z'),
  window_end_exclusive_at: new Date('2026-11-20T00:00:00.000Z'),
  arrival_grace_end_at: new Date('2026-11-25T00:00:00.000Z'),
  frozen_at: null,
};

function projection(n: number, fields: Row, without: string[] = []): Row {
  const row: Row = {
    _id: oid(n, 3),
    quest_id: QUEST,
    projection_version: 2,
    user_id: member(n),
    conversion_points: 10 * n,
    merchant_bonus_points: n,
    threshold_bonus_points: 2 * n,
    referral_points: 3 * n,
    social_points: 4 * n,
    score: 100,
    active_merchant_ids: [77],
    source_high_water: `src-${n}`,
    point_source_high_water: `pt-${n}`,
    projected_at: minutesAgo(n),
    createdAt: minutesAgo(60),
    ...fields,
  };
  for (const field of without) delete row[field];
  return row;
}

function job(n: number, fields: Row, without: string[] = []): Row {
  const row: Row = {
    _id: oid(n, 4),
    job_key: `job-${n}`,
    quest_id: QUEST,
    status: 'pending',
    attempts: 0,
    createdAt: minutesAgo(10 * n),
    ...fields,
  };
  for (const field of without) delete row[field];
  return row;
}

/** A member; `id_firebase` keeps the users' unique index satisfied. */
const user = (n: number, fields: Row = { username: `member-${n}` }) => ({
  _id: member(n),
  id_firebase: `fb-${n}`,
  ...fields,
});

/** The members the board rows join; 6 has no username, 7 a null one. */
const BOARD_USERS = [
  user(1),
  user(2),
  user(3),
  user(4),
  user(5),
  user(6, {}),
  user(7, { username: null }),
  user(8),
  user(10),
  user(11),
];

/**
 * A decoy for every predicate (another quest, another version, a score of
 * 0, a score stored as text, no score, no version, no quest, a deleted
 * member), each scoring above every row that ranks; then the rows to rank:
 * 4 and 3 tie at 100 (stored 4 first), 5 holds the top score (stored last),
 * and 8 lacks its merchant bonus.
 */
const BOARD_ROWS = [
  projection(1, { quest_id: OTHER_QUEST, score: 900 }),
  projection(2, { projection_version: 1, score: 800 }),
  projection(20, { user_id: member(2), score: 0 }),
  projection(21, { user_id: member(10), score: '850' }),
  projection(22, { user_id: member(11) }, ['score']),
  projection(23, { user_id: member(3), score: 700 }, ['projection_version']),
  projection(24, { user_id: member(3), score: 650 }, ['quest_id']),
  projection(25, { user_id: GHOST, score: 600 }),
  projection(4, { score: 100 }),
  projection(3, { score: 100 }),
  projection(5, { score: 300 }),
  projection(6, { score: 50 }),
  projection(7, { score: 40 }),
  projection(8, { score: 30 }, ['merchant_bonus_points']),
];

function boardRow(n: number, fields: Row = {}, without: string[] = []): Row {
  const row: Row = {
    _id: member(n),
    user_id: member(n),
    username: `member-${n}`,
    point: 0,
    extra_point_received: n,
    extra_point_referral: 3 * n,
    point_social_reward: 4 * n,
    bonus_over_300_received: 2 * n,
    conversion: [],
    ...fields,
  };
  for (const field of without) delete row[field];
  return row;
}

function evidenceRow(n: number, score: number, without: string[] = []): Row {
  const row: Row = {
    user_id: member(n),
    conversion_points: 10 * n,
    merchant_bonus_points: n,
    threshold_bonus_points: 2 * n,
    referral_points: 3 * n,
    social_points: 4 * n,
    score,
    source_high_water: `src-${n}`,
    projected_at: minutesAgo(n),
  };
  for (const field of without) delete row[field];
  return row;
}

const byStatus = <T extends { _id: unknown }>(rows: T[]): T[] =>
  [...rows].sort((a, b) => String(a._id).localeCompare(String(b._id)));

export function describeBoardPortContract(
  name: string,
  makeHarness: () => BoardContractHarness,
): void {
  describe(`${name}: the quest provisional-score board port`, () => {
    const harness = makeHarness();
    const port = () => harness.port();
    const caps = harness.capabilities ?? {};
    const questNameKey = caps.questNameField ?? 'title';
    const expectedScoring = caps.omitFrozenAtNull
      ? Object.fromEntries(
          Object.entries(SCORING).filter(([key]) => key !== 'frozen_at'),
        )
      : SCORING;
    const boardRowsSeed = caps.skipStringScoreDecoy
      ? BOARD_ROWS.filter((row) => typeof row.score !== 'string')
      : BOARD_ROWS;

    beforeEach(async () => {
      await harness.reset();
    });

    async function expectStoreFailure(call: Promise<unknown>): Promise<void> {
      const error = await call.then(
        () => undefined,
        (reason: unknown) => reason,
      );
      expect(error).toBeDefined();
      expect(harness.isStoreFailure(error)).toBe(true);
    }

    describe('findQuestById', () => {
      it('answers the quest with that id, whole, after a quest of another id', async () => {
        await harness.seed('quests', [
          {
            _id: OTHER_QUEST,
            [questNameKey]: 'Other',
            provisional_scoring: { ...SCORING, state: 'shadow' },
          },
          { _id: QUEST, [questNameKey]: 'Quest', provisional_scoring: SCORING },
        ]);
        const quest = await port().findQuestById(QUEST.toHexString());
        expectPlainRow(quest);
        expect(quest).toStrictEqual({
          _id: QUEST,
          [questNameKey]: 'Quest',
          provisional_scoring: expectedScoring,
        });
      });

      it('answers a quest stored without a scoring configuration without one', async () => {
        await harness.seed('quests', [
          { _id: OTHER_QUEST, provisional_scoring: SCORING },
          { _id: QUEST, [questNameKey]: 'Plain' },
        ]);
        expect(await port().findQuestById(QUEST.toHexString())).toStrictEqual({
          _id: QUEST,
          [questNameKey]: 'Plain',
        });
      });

      it('answers null for an id no quest holds', async () => {
        await harness.seed('quests', [
          { _id: QUEST, provisional_scoring: SCORING },
        ]);
        expect(
          await port().findQuestById(UNKNOWN_QUEST.toHexString()),
        ).toBeNull();
      });

      it('throws when the store fails', async () => {
        await expectStoreFailure(
          harness.brokenPort().findQuestById(QUEST.toHexString()),
        );
      });
    });

    describe('boardRows', () => {
      const board = (userId?: string) =>
        port().boardRows({
          questId: QUEST.toHexString(),
          projectionVersion: 2,
          ...(userId ? { userId } : {}),
        });

      it('ranks the quest members at the version with a score above 0, highest first, then the lower member id, skipping every decoy', async () => {
        await harness.seed('users', BOARD_USERS);
        await harness.seed('projections', boardRowsSeed);
        const rows = await board();
        expectPlainRow(rows);
        expect(rows).toStrictEqual([
          boardRow(5, { point: 300 }),
          boardRow(3, { point: 100 }),
          boardRow(4, { point: 100 }),
          boardRow(6, { point: 50, username: '' }),
          boardRow(7, { point: 40, username: '' }),
          boardRow(8, { point: 30 }, ['extra_point_received']),
        ]);
      });

      it('answers one member alone, after another member and a row stored without a member', async () => {
        await harness.seed(
          'users',
          caps.skipNullUserIdSeed
            ? [user(3), user(4)]
            : [
                {
                  _id: null,
                  id_firebase: 'fb-null',
                  username: 'stored-without-an-id',
                },
                user(3),
                user(4),
              ],
        );
        await harness.seed('projections', [
          projection(30, { score: 900 }, ['user_id']),
          projection(4, { score: 500 }),
          projection(3, { score: 100 }),
        ]);
        expect(await board(member(3).toHexString())).toStrictEqual([
          boardRow(3, { point: 100 }),
        ]);
      });

      it('answers no row for a member without one', async () => {
        await harness.seed('users', BOARD_USERS);
        await harness.seed('projections', boardRowsSeed);
        expect(await board(member(9).toHexString())).toStrictEqual([]);
      });

      it('answers no row for a quest without projections', async () => {
        await harness.seed('users', BOARD_USERS);
        expect(await board()).toStrictEqual([]);
      });

      it('throws when the store fails', async () => {
        await expectStoreFailure(
          harness
            .brokenPort()
            .boardRows({ questId: QUEST.toHexString(), projectionVersion: 2 }),
        );
      });
    });

    describe('countJobsByStatus', () => {
      it("counts the quest's jobs by status, a job without one under null, skipping another quest's job and one without a quest", async () => {
        await harness.seed('jobs', [
          job(1, { quest_id: OTHER_QUEST, status: 'completed' }),
          job(2, { status: 'completed' }, ['quest_id']),
          job(3, { status: 'pending' }),
          job(4, { status: 'completed' }),
          job(5, { status: 'completed' }),
          job(6, {}, ['status']),
          job(7, { status: 'quarantined' }),
        ]);
        const counts = await port().countJobsByStatus(QUEST.toHexString());
        expectPlainRow(counts);
        expect(byStatus(counts)).toStrictEqual(
          byStatus([
            { _id: 'pending', count: 1 },
            { _id: 'completed', count: 2 },
            { _id: null, count: 1 },
            { _id: 'quarantined', count: 1 },
          ]),
        );
      });

      it('answers no count for a quest without jobs', async () => {
        await harness.seed('jobs', [job(1, { quest_id: OTHER_QUEST })]);
        expect(
          await port().countJobsByStatus(QUEST.toHexString()),
        ).toStrictEqual([]);
      });

      it('throws when the store fails', async () => {
        await expectStoreFailure(
          harness.brokenPort().countJobsByStatus(QUEST.toHexString()),
        );
      });
    });

    describe('findOldestQueuedJob', () => {
      const oldest = () => port().findOldestQueuedJob(QUEST.toHexString());

      // The oldest queued job is pending and stored last; a newer leased job
      // is stored first and comes first in the dispatch index (status, then
      // creation time). A read that lost its sort answers it either way.
      it('answers the queued job created first, after older jobs of another quest, of no quest, of no status, and finished ones', async () => {
        await harness.seed('jobs', [
          job(1, { quest_id: OTHER_QUEST, createdAt: minutesAgo(600) }),
          job(2, { createdAt: minutesAgo(590) }, ['quest_id']),
          job(3, { createdAt: minutesAgo(580) }, ['status']),
          job(4, { status: 'completed', createdAt: minutesAgo(570) }),
          job(5, { status: 'quarantined', createdAt: minutesAgo(560) }),
          job(6, { status: 'superseded', createdAt: minutesAgo(550) }),
          job(9, { status: 'leased', createdAt: minutesAgo(120) }),
          job(8, { status: 'retryable', createdAt: minutesAgo(180) }),
          job(7, { status: 'pending', createdAt: minutesAgo(240) }),
        ]);
        const row = await oldest();
        expectPlainRow(row);
        expect(row).toStrictEqual({
          _id: oid(7, 4),
          createdAt: minutesAgo(240),
        });
      });

      it.each(['pending', 'leased', 'retryable'])(
        'answers a %s job when it is the only one queued',
        async (status) => {
          await harness.seed('jobs', [
            job(1, { status: 'completed', createdAt: minutesAgo(500) }),
            job(2, { status: 'quarantined', createdAt: minutesAgo(400) }),
            job(3, { status: 'superseded', createdAt: minutesAgo(300) }),
            job(4, { status, createdAt: minutesAgo(90) }),
          ]);
          expect(await oldest()).toStrictEqual({
            _id: oid(4, 4),
            createdAt: minutesAgo(90),
          });
        },
      );

      it('answers a queued job without a creation time first, without the field', async () => {
        await harness.seed('jobs', [
          job(1, { createdAt: minutesAgo(120) }),
          job(2, {}, ['createdAt']),
        ]);
        expect(await oldest()).toStrictEqual({ _id: oid(2, 4) });
      });

      it('answers null when no job of the quest is queued', async () => {
        await harness.seed('jobs', [
          job(1, { quest_id: OTHER_QUEST }),
          job(2, { status: 'completed' }),
        ]);
        expect(await oldest()).toBeNull();
      });

      it('throws when the store fails', async () => {
        await expectStoreFailure(
          harness.brokenPort().findOldestQueuedJob(QUEST.toHexString()),
        );
      });
    });

    describe('adminProjectionRows', () => {
      it("answers the quest's evidence rows at the version, members that still exist, highest score first, then the lower member id, with exactly the evidence fields", async () => {
        await harness.seed('users', BOARD_USERS);
        await harness.seed('projections', [
          ...boardRowsSeed.slice(0, -1),
          projection(8, { score: 30 }, ['projected_at']),
        ]);
        const rows = await port().adminProjectionRows(QUEST.toHexString(), 2);
        expectPlainRow(rows);
        expect(rows).toStrictEqual([
          evidenceRow(5, 300),
          evidenceRow(3, 100),
          evidenceRow(4, 100),
          evidenceRow(6, 50),
          evidenceRow(7, 40),
          evidenceRow(8, 30, ['projected_at']),
        ]);
      });

      it('answers no row when no member of the version still exists', async () => {
        await harness.seed('projections', [
          projection(25, { user_id: GHOST, score: 600 }),
        ]);
        expect(
          await port().adminProjectionRows(QUEST.toHexString(), 2),
        ).toStrictEqual([]);
      });

      it('throws when the store fails', async () => {
        await expectStoreFailure(
          harness.brokenPort().adminProjectionRows(QUEST.toHexString(), 2),
        );
      });
    });

    describe.each([
      {
        method: 'findGapScanLeaseStatus' as const,
        key: GAP_SCAN_KEY,
        fields: { last_completed_at: minutesAgo(1) },
      },
      {
        method: 'findPointGapScanLeaseStatus' as const,
        key: POINT_GAP_SCAN_KEY,
        fields: {
          expires_at: minutesAgo(-1),
          point_scan_completed_at: minutesAgo(2),
          last_completed_at: minutesAgo(3),
          last_completed_id: oid(43, 5),
          last_error_code: 'point_scan_slow',
        },
      },
      {
        method: 'findReconciliationLeaseStatus' as const,
        key: RECONCILIATION_KEY,
        fields: {
          reconciliation_high_water_id: oid(42, 5),
          last_reconciliation_at: minutesAgo(4),
          backoff_until: minutesAgo(-5),
          backoff_attempts: 3,
          last_error_code: 'reconciliation_partner_down',
        },
      },
    ])('$method', ({ method, key, fields }) => {
      /** Every field any of the three reads selects, each with a value no lease of the key holds. */
      const everyField: Row = {
        expires_at: minutesAgo(-90),
        last_completed_at: minutesAgo(90),
        point_scan_completed_at: minutesAgo(91),
        last_completed_id: oid(91, 5),
        reconciliation_high_water_id: oid(92, 5),
        last_reconciliation_at: minutesAgo(93),
        backoff_until: minutesAgo(-94),
        backoff_attempts: 9,
        last_error_code: 'decoy_error',
      };
      const lease = (n: number, leaseKey: string | null, more: Row) => ({
        _id: oid(n, 6),
        ...(leaseKey === null ? {} : { lease_key: leaseKey }),
        owner_token: `owner-${n}`,
        createdAt: minutesAgo(120),
        ...more,
      });

      it('answers the lease of its key with exactly its id and the fields it reports, after a lease of another key and one without a key', async () => {
        await harness.seed('leases', [
          lease(1, 'quest-provisional-score:decoy:v1', everyField),
          lease(2, null, everyField),
          lease(3, key, { ...everyField, ...fields }),
        ]);
        const row = await port()[method]();
        expectPlainRow(row);
        expect(row).toStrictEqual({ _id: oid(3, 6), ...fields });
      });

      it('answers the lease without the fields it does not hold', async () => {
        await harness.seed('leases', [
          lease(1, 'quest-provisional-score:decoy:v1', everyField),
          lease(3, key, {}),
        ]);
        expect(await port()[method]()).toStrictEqual({ _id: oid(3, 6) });
      });

      it('answers null when no lease holds its key', async () => {
        await harness.seed('leases', [
          lease(1, 'quest-provisional-score:decoy:v1', everyField),
        ]);
        expect(await port()[method]()).toBeNull();
      });

      it('throws when the store fails', async () => {
        await expectStoreFailure(harness.brokenPort()[method]());
      });
    });

    describe('findLastCompletedJob', () => {
      const last = () => port().findLastCompletedJob(QUEST.toHexString());

      it("answers the quest's completed job that completed last, after newer ones of another quest, of no quest, of no status and quarantined", async () => {
        await harness.seed('jobs', [
          job(1, {
            quest_id: OTHER_QUEST,
            status: 'completed',
            completed_at: minutesAgo(5),
          }),
          job(2, { status: 'completed', completed_at: minutesAgo(6) }, [
            'quest_id',
          ]),
          job(3, { completed_at: minutesAgo(7) }, ['status']),
          job(4, { status: 'quarantined', completed_at: minutesAgo(8) }),
          // Created first and stored first, but completed earlier: a read
          // that lost its sort answers job 5 in stored and in index order.
          job(5, {
            status: 'completed',
            completed_at: minutesAgo(180),
            createdAt: minutesAgo(400),
          }),
          job(6, { status: 'completed', createdAt: minutesAgo(300) }),
          job(7, {
            status: 'completed',
            completed_at: minutesAgo(60),
            createdAt: minutesAgo(90),
          }),
        ]);
        const row = await last();
        expectPlainRow(row);
        expect(row).toStrictEqual({
          _id: oid(7, 4),
          completed_at: minutesAgo(60),
        });
      });

      it('answers a completed job without a completion time when it is the only one, without the field', async () => {
        await harness.seed('jobs', [
          job(1, {
            quest_id: OTHER_QUEST,
            status: 'completed',
            completed_at: minutesAgo(5),
          }),
          job(6, { status: 'completed' }),
        ]);
        expect(await last()).toStrictEqual({ _id: oid(6, 4) });
      });

      it('answers null when no job of the quest completed', async () => {
        await harness.seed('jobs', [
          job(1, {
            quest_id: OTHER_QUEST,
            status: 'completed',
            completed_at: minutesAgo(5),
          }),
          job(2, { status: 'pending' }),
        ]);
        expect(await last()).toBeNull();
      });

      it('throws when the store fails', async () => {
        await expectStoreFailure(
          harness.brokenPort().findLastCompletedJob(QUEST.toHexString()),
        );
      });
    });
  });
}
