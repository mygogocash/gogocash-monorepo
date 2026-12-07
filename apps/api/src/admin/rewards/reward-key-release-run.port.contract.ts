import {
  ConflictException,
  ForbiddenException,
  HttpException,
  NotFoundException,
} from '@nestjs/common';
import { Types } from 'mongoose';

import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import type {
  TransactionPort,
  TransactionToken,
} from 'src/data-access/transaction.port';
import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type { AdminActivityService } from '../activity/admin-activity.service';
import { HQ_ACCESS } from '../scope/admin-geo-scope';
import type {
  RewardKeyReleasePort,
  RewardKeyReleaseRecord,
} from './reward-key-release.port';
import { RewardKeyReleaseService } from './reward-key-release.service';

/**
 * #6405 Part 15b: the release of a refused reward key through
 * `RewardKeyReleasePort` and `TransactionPort`. The first half is the
 * behaviour every adapter keeps for the release's eight calls; the second
 * runs `RewardKeyReleaseService.release` on the adapter and the harness's
 * transactions, for the money conditions: the same release twice
 * (idempotency), the unique key on the releases (11000), a failure inside
 * the transaction (rollback) and two approvers releasing one key at once
 * (two-worker race). Runs on the real MongoDB adapter over collection
 * stand-ins in CI (`reward-key-release-run.port.contract.fake.spec.ts`) and
 * on a real replica set (`reward-key-release-run.port.contract.mongo.spec.ts`).
 */

type Row = Record<string, unknown>;

/** The six stores the release reads or writes, and the activity rows. */
export type RewardKeyReleaseStore =
  | 'refusals'
  | 'releases'
  | 'users'
  | 'conversions'
  | 'walletAdjustments'
  | 'scheduledRewards'
  | 'activity';

export type RewardKeyReleaseRunHarness = {
  /** The adapter over the six stores, on fresh models that never built an index. */
  port(): RewardKeyReleasePort;
  /** The adapter over stores that fail every read and refuse every write. */
  brokenPort(): RewardKeyReleasePort;
  /**
   * Whether `error` is the failure `brokenPort()`'s stores raise, as they
   * raise it: the stand-in's code 166 or the failing view's server error.
   */
  isStoreDownError(error: unknown): boolean;
  /** The transactions of the stores `port()` and `brokenPort()` use. */
  transactions(): TransactionPort;
  /**
   * The Platform activity rows: `appendRequired` writes one row in the
   * session it is handed, as the activity service does, and throws when
   * `failActivity` is set.
   */
  activity(): Pick<AdminActivityService, 'appendRequired'>;
  /** Makes every later `appendRequired` throw `error` until the next reset. */
  failActivity(error: Error): void;
  /** Empties every store and drops every index but `_id` from them. */
  reset(): Promise<void>;
  /** Stores a row, committed, or inside the transaction of `tx`. */
  store(
    name: RewardKeyReleaseStore,
    row: Row,
    tx?: TransactionToken,
  ): Promise<void>;
  /** The committed rows of a store, read outside the port, in `_id` order. */
  stored(name: RewardKeyReleaseStore): Promise<Row[]>;
  /** The indexes of a store: name, key and unique. */
  indexes(
    name: RewardKeyReleaseStore,
  ): Promise<Array<{ name: string; key: Row; unique?: boolean }>>;
  /** False on PostgreSQL where unique indexes are created by DDL migrations. */
  supportsRuntimeIndexBuild?: boolean;
  /** False until `RewardKeyReleaseService` passes `TransactionToken` instead of `mongoSessionOf(tx)`. */
  supportsServiceTransactionSession?: boolean;
};

const MEMBER = 'aaaaaaaaaaaaaaaaaaaaaaa1';
const OTHER_MEMBER = 'bbbbbbbbbbbbbbbbbbbbbbb2';
const KEY = 'admin-reward:closed-1';
const ASKER = { id: 'admin-asker', label: 'Admin Asker', role: 'superadmin' };
const APPROVER = { id: 'acct-1', label: 'Accountant', role: 'accountant' };
const SECOND_APPROVER = { id: 'acct-2', label: 'Second', role: 'accountant' };
const REASON = 'Closed account, never reopens';
const NOW = new Date('2026-11-04T05:00:00.000Z');

function refusalRow(key: string, userId = MEMBER, fields: Row = {}): Row {
  return {
    _id: new Types.ObjectId(),
    idempotency_key: key,
    user_id: new Types.ObjectId(userId),
    actor_id: ASKER.id,
    actor_label: ASKER.label,
    code: 'account_closed',
    source: 'single',
    createdAt: new Date('2026-11-03T00:00:00.000Z'),
    ...fields,
  };
}

function releaseRow(key: string, userId = MEMBER): Row {
  return {
    _id: new Types.ObjectId(),
    idempotency_key: key,
    user_id: new Types.ObjectId(userId),
    refusal_code: 'account_closed',
    asked_by_id: ASKER.id,
    asked_by: ASKER.label,
    released_by_id: APPROVER.id,
    released_by: APPROVER.label,
    reason: REASON,
    released_at: new Date('2026-11-04T00:00:00.000Z'),
  };
}

function memberRow(id: string, seq = 4): Row {
  return {
    _id: new Types.ObjectId(id),
    name: `member ${id.slice(-1)}`,
    withdraw_lock_seq: seq,
  };
}

function releaseRecord(
  overrides: Partial<RewardKeyReleaseRecord> = {},
): RewardKeyReleaseRecord {
  return {
    id: 'cccccccccccccccccccccc03',
    key: KEY,
    userId: MEMBER,
    refusalCode: 'account_closed',
    askedById: ASKER.id,
    askedBy: ASKER.label,
    releasedById: APPROVER.id,
    releasedBy: APPROVER.label,
    reason: REASON,
    releasedAt: NOW,
    ...overrides,
  };
}

/** The stored fields of a row, Mongoose's `__v` aside. */
function withoutVersion(row: Row): Row {
  const { __v: _ignoredVersion, ...fields } = row;
  return fields;
}

/**
 * The stored fields of a release, after checking the two stamps the schema
 * writes (`timestamps: true`) are dates; `__v` and the stamps aside.
 */
function releaseFields(row: Row): Row {
  const { createdAt, updatedAt, ...fields } = withoutVersion(row);
  expect(createdAt).toBeInstanceOf(Date);
  expect(updatedAt).toBeInstanceOf(Date);
  return fields;
}

async function rejectionOf(work: Promise<unknown>): Promise<unknown> {
  return work.then(
    () => {
      throw new Error('expected a rejection');
    },
    (error: unknown) => error,
  );
}

function codeOf(error: unknown): unknown {
  return ((error as ConflictException).getResponse() as Row).code;
}

export function describeRewardKeyReleaseRunContract(
  name: string,
  harness: () => RewardKeyReleaseRunHarness,
): void {
  describe(`RewardKeyReleasePort contract, the release (${name})`, () => {
    let h: RewardKeyReleaseRunHarness;

    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    /** Each stored member's id and lock counter, in `_id` order. */
    const seqs = async () =>
      (await h.stored('users')).map((row) => [
        String(row._id),
        row.withdraw_lock_seq,
      ]);

    /** Runs `fn` in a transaction of the harness. */
    const inRun = <T>(fn: (tx: TransactionToken) => Promise<T>): Promise<T> =>
      h.transactions().run(fn);

    /**
     * A method's own promise rejects inside the run, and the run rejects
     * (#6405 Part 5 lesson: a real transaction aborts at commit even when the
     * adapter swallowed the error).
     */
    const expectRejectsInRun = async (
      call: (tx: TransactionToken) => Promise<unknown>,
    ) => {
      const outcomes: string[] = [];
      await expect(
        inRun(async (tx) => {
          try {
            await call(tx);
            outcomes.push('resolved');
          } catch (error) {
            outcomes.push('rejected');
            throw error;
          }
        }),
      ).rejects.toThrow();
      expect(outcomes).toEqual(['rejected']);
    };

    describe('findRefusal', () => {
      it('answers the key’s refusal record whole: its member as stored, the admin who asked and the code', async () => {
        const stored = refusalRow(KEY, OTHER_MEMBER, {
          actor_id: 'admin-26',
          actor_label: 'Admin Z',
          code: 'wallet_frozen',
          source: 'list',
        });
        await h.store('refusals', refusalRow('admin-reward:other', MEMBER));
        await h.store('refusals', stored);

        const row = await h.port().findRefusal(KEY);

        expectPlainRow(row);
        expect(withoutVersion(row as Row)).toEqual(stored);
      });

      it('answers null for a key with no refusal, beside another key’s', async () => {
        await h.store('refusals', refusalRow(KEY));

        expect(await h.port().findRefusal('admin-reward:open')).toBeNull();
      });

      it('rejects when the store fails', async () => {
        await expect(h.brokenPort().findRefusal(KEY)).rejects.toThrow();
      });
    });

    describe('hasCommittedRelease', () => {
      it('answers true for a released key and false for another key', async () => {
        await h.store('releases', releaseRow(KEY));

        expect(await h.port().hasCommittedRelease(KEY)).toBe(true);
        expect(await h.port().hasCommittedRelease('admin-reward:open')).toBe(
          false,
        );
      });

      it('rejects when the store fails', async () => {
        await expect(h.brokenPort().hasCommittedRelease(KEY)).rejects.toThrow();
      });
    });

    describe('ensureReleaseIndexes', () => {
      it('builds the unique key of the releases and the key index of the later payouts', async () => {
        if (h.supportsRuntimeIndexBuild === false) return;
        expect((await h.indexes('releases')).map((i) => i.name)).toEqual([
          '_id_',
        ]);
        expect(
          (await h.indexes('scheduledRewards')).map((i) => i.name),
        ).toEqual(['_id_']);

        await h.port().ensureReleaseIndexes();

        expect(await h.indexes('releases')).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              name: 'uniq_reward_key_release_key',
              key: { idempotency_key: 1 },
              unique: true,
            }),
          ]),
        );
        expect(await h.indexes('scheduledRewards')).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              name: 'scheduled_reward_idempotency_key',
              key: { idempotency_key: 1 },
            }),
          ]),
        );
      });

      it('rejects when the store fails', async () => {
        await expect(h.brokenPort().ensureReleaseIndexes()).rejects.toThrow();
      });
    });

    describe('lockMember', () => {
      it('adds 1 to the member’s withdraw_lock_seq, stamps it as the schema does and changes nothing else, nor another member', async () => {
        await h.store('users', memberRow(MEMBER, 4));
        await h.store('users', memberRow(OTHER_MEMBER, 9));
        const before = Date.now();

        await inRun((tx) => h.port().lockMember(MEMBER, tx));

        const after = Date.now();
        const [locked, other] = await h.stored('users');
        const { updatedAt, ...fields } = locked;
        expect(fields).toEqual(memberRow(MEMBER, 5));
        // The User schema's `timestamps: true` stamps the update, as on main.
        expect(updatedAt).toBeInstanceOf(Date);
        expect((updatedAt as Date).getTime()).toBeGreaterThanOrEqual(before);
        expect((updatedAt as Date).getTime()).toBeLessThanOrEqual(after);
        expect(other).toEqual(memberRow(OTHER_MEMBER, 9));
      });

      it('creates no row for a member that has none, and is no error', async () => {
        await h.store('users', memberRow(OTHER_MEMBER, 9));

        await inRun((tx) => h.port().lockMember(MEMBER, tx));

        expect(await h.stored('users')).toEqual([memberRow(OTHER_MEMBER, 9)]);
      });

      it('locks in the transaction: the lock is gone after the transaction aborts (rollback)', async () => {
        await h.store('users', memberRow(MEMBER, 4));

        const outcome = await rejectionOf(
          inRun(async (tx) => {
            await h.port().lockMember(MEMBER, tx);
            throw new Error('the release failed after the lock');
          }),
        );

        expect((outcome as Error).message).toBe(
          'the release failed after the lock',
        );
        expect(await h.stored('users')).toEqual([memberRow(MEMBER, 4)]);
      });

      it('two workers locking one member at once both count (two-worker race)', async () => {
        await h.store('users', memberRow(MEMBER, 0));
        // Warm the pool: two reads at once open a second connection (#7845 L1).
        await Promise.all([h.stored('users'), h.stored('releases')]);

        await Promise.all([
          inRun((tx) => h.port().lockMember(MEMBER, tx)),
          inRun((tx) => h.port().lockMember(MEMBER, tx)),
        ]);

        expect(await seqs()).toEqual([[MEMBER, 2]]);
      });

      it('rejects when the store fails', async () => {
        await expectRejectsInRun((tx) => h.brokenPort().lockMember(MEMBER, tx));
      });
    });

    describe.each([
      {
        method: 'hasRewardConversion' as const,
        store: 'conversions' as const,
        row: (key: string, userId: string): Row => ({
          _id: new Types.ObjectId(),
          user_id: new Types.ObjectId(userId),
          reward_idempotency_key: key,
          idempotency_key: 'admin-reward:not-this-field',
          status: 'approved',
        }),
      },
      {
        method: 'hasRewardRecord' as const,
        store: 'walletAdjustments' as const,
        row: (key: string, userId: string): Row => ({
          _id: new Types.ObjectId(),
          user_id: new Types.ObjectId(userId),
          idempotency_key: key,
          reward_idempotency_key: 'admin-reward:not-this-field',
        }),
      },
      {
        method: 'hasScheduledReward' as const,
        store: 'scheduledRewards' as const,
        row: (key: string, userId: string): Row => ({
          _id: new Types.ObjectId(),
          user_id: new Types.ObjectId(userId),
          idempotency_key: key,
          reward_idempotency_key: 'admin-reward:not-this-field',
        }),
      },
      {
        method: 'hasReleaseIn' as const,
        store: 'releases' as const,
        row: (key: string, userId: string): Row => ({
          ...releaseRow(key, userId),
          reward_idempotency_key: 'admin-reward:not-this-field',
        }),
      },
    ])('$method', ({ method, store, row }) => {
      it('answers true for the key under any member, and false for another key', async () => {
        await h.store(store, row(KEY, OTHER_MEMBER));

        const answers = await inRun(async (tx) => [
          await h.port()[method](KEY, tx),
          await h.port()[method]('admin-reward:open', tx),
          await h.port()[method]('admin-reward:not-this-field', tx),
        ]);

        expect(answers).toEqual([true, false, false]);
      });

      it('reads in the transaction: a row written earlier in it counts, and is gone after the transaction aborts', async () => {
        const outcome = await rejectionOf(
          inRun(async (tx) => {
            await h.store(store, row(KEY, MEMBER), tx);
            expect(await h.port()[method](KEY, tx)).toBe(true);
            throw new Error('the release failed after the read');
          }),
        );

        expect((outcome as Error).message).toBe(
          'the release failed after the read',
        );
        expect(await inRun((tx) => h.port()[method](KEY, tx))).toBe(false);
      });

      it('rejects when the store fails', async () => {
        await expectRejectsInRun((tx) => h.brokenPort()[method](KEY, tx));
      });
    });

    describe('insertRelease', () => {
      it('stores the release with every field, its member and its id as ids', async () => {
        // Every field differs from `releaseRow`'s, so a constant fails here.
        await inRun((tx) =>
          h.port().insertRelease(
            releaseRecord({
              id: 'dddddddddddddddddddddd04',
              key: 'admin-reward:frozen-9',
              userId: OTHER_MEMBER,
              refusalCode: 'wallet_frozen',
              askedById: 'admin-26',
              askedBy: 'Admin Z',
              releasedById: 'acct-9',
              releasedBy: 'Accountant Nine',
              reason: 'Frozen for good',
              releasedAt: new Date('2026-11-05T06:07:08.000Z'),
            }),
            tx,
          ),
        );

        const stored = (await h.stored('releases')).map(releaseFields);
        expect(stored).toEqual([
          {
            _id: new Types.ObjectId('dddddddddddddddddddddd04'),
            idempotency_key: 'admin-reward:frozen-9',
            user_id: new Types.ObjectId(OTHER_MEMBER),
            refusal_code: 'wallet_frozen',
            asked_by_id: 'admin-26',
            asked_by: 'Admin Z',
            released_by_id: 'acct-9',
            released_by: 'Accountant Nine',
            reason: 'Frozen for good',
            released_at: new Date('2026-11-05T06:07:08.000Z'),
          },
        ]);
      });

      it('writes in the transaction: nothing is left after the transaction aborts (rollback)', async () => {
        const outcome = await rejectionOf(
          inRun(async (tx) => {
            await h.port().insertRelease(releaseRecord(), tx);
            throw new Error('the activity row failed');
          }),
        );

        expect((outcome as Error).message).toBe('the activity row failed');
        expect(await h.stored('releases')).toEqual([]);
      });

      it('a release of a key already released throws DuplicateKeyError itself, ends the run with it, and nothing of the run is left (11000)', async () => {
        await h.store('users', memberRow(MEMBER, 4));
        await h.port().ensureReleaseIndexes();
        const first = releaseRow(KEY, OTHER_MEMBER);
        await h.store('releases', first);

        // The method's own rejection, inside the run: the port promises
        // DuplicateKeyError, not the store's 11000 that the run would turn
        // into one at its edge.
        const own: unknown[] = [];
        const outcome = await rejectionOf(
          inRun(async (tx) => {
            await h.port().lockMember(MEMBER, tx);
            try {
              await h.port().insertRelease(releaseRecord(), tx);
            } catch (error) {
              own.push(error);
              throw error;
            }
          }),
        );

        expect(own).toHaveLength(1);
        expect(own[0]).toBeInstanceOf(DuplicateKeyError);
        expect(outcome).toBeInstanceOf(DuplicateKeyError);
        expect(await h.stored('releases')).toEqual([first]);
        expect(await h.stored('users')).toEqual([memberRow(MEMBER, 4)]);
      });

      it('rejects when the store fails', async () => {
        await expectRejectsInRun((tx) =>
          h.brokenPort().insertRelease(releaseRecord(), tx),
        );
      });
    });

    describe('RewardKeyReleaseService.release through the port and TransactionPort', () => {
      const service = (port: RewardKeyReleasePort = h.port()) =>
        new RewardKeyReleaseService(
          port,
          h.transactions(),
          h.activity() as AdminActivityService,
        );
      const release = (
        actor = APPROVER,
        port?: RewardKeyReleasePort,
        now = NOW,
      ) => service(port).release(KEY, REASON, actor, HQ_ACCESS, now);

      const seedRefused = async () => {
        await h.store('users', memberRow(MEMBER, 4));
        await h.store('users', memberRow(OTHER_MEMBER, 9));
        await h.store('refusals', refusalRow(KEY, MEMBER));
      };

      it('releases a refused key: one release, the member locked once and one activity row, in one transaction', async () => {
        if (h.supportsServiceTransactionSession === false) return;
        await seedRefused();

        const answer = await release();

        const [stored] = await h.stored('releases');
        expect(answer).toEqual({
          key: KEY,
          user: MEMBER,
          refusal: 'account_closed',
          release_id: String(stored._id),
          released_at: NOW.toISOString(),
        });
        expect(releaseFields(stored)).toEqual({
          _id: stored._id,
          idempotency_key: KEY,
          user_id: new Types.ObjectId(MEMBER),
          refusal_code: 'account_closed',
          asked_by_id: ASKER.id,
          asked_by: ASKER.label,
          released_by_id: APPROVER.id,
          released_by: APPROVER.label,
          reason: REASON,
          released_at: NOW,
        });
        expect(await seqs()).toEqual([
          [MEMBER, 5],
          [OTHER_MEMBER, 9],
        ]);
        const activity = await h.stored('activity');
        expect(activity).toHaveLength(1);
        expect(activity[0]).toMatchObject({
          entity_id: String(stored._id),
          in_transaction: true,
        });
        expect(
          (await h.indexes('releases')).map((index) => index.name),
        ).toContain('uniq_reward_key_release_key');
      });

      it('the same release sent twice releases once: the second is refused 409 and writes nothing (idempotency)', async () => {
        if (h.supportsServiceTransactionSession === false) return;
        await seedRefused();

        await release();
        const second = await rejectionOf(release(SECOND_APPROVER));

        expect(second).toBeInstanceOf(ConflictException);
        expect(codeOf(second)).toBe('REWARD_KEY_ALREADY_RELEASED');
        expect(await h.stored('releases')).toHaveLength(1);
        expect(await h.stored('activity')).toHaveLength(1);
        expect(await seqs()).toEqual([
          [MEMBER, 5],
          [OTHER_MEMBER, 9],
        ]);
      });

      it('a release that meets the unique key on the releases is refused 409 already released, and none of its writes is left (11000)', async () => {
        if (h.supportsServiceTransactionSession === false) return;
        await seedRefused();
        const rival = releaseRow(KEY, OTHER_MEMBER);
        await h.store('releases', rival);
        // Both reads miss the rival, so the insert meets the unique key, as
        // a rival committed between the read and the insert does.
        const port = h.port();
        jest.spyOn(port, 'hasCommittedRelease').mockResolvedValue(false);
        jest.spyOn(port, 'hasReleaseIn').mockResolvedValue(false);

        const outcome = await rejectionOf(release(APPROVER, port));

        expect(outcome).toBeInstanceOf(ConflictException);
        expect(codeOf(outcome)).toBe('REWARD_KEY_ALREADY_RELEASED');
        expect(await h.stored('releases')).toEqual([rival]);
        expect(await h.stored('activity')).toEqual([]);
        expect(await h.stored('users')).toEqual([
          memberRow(MEMBER, 4),
          memberRow(OTHER_MEMBER, 9),
        ]);
      });

      it('a failure inside the transaction after the release is written leaves no release, no lock and no activity row (rollback)', async () => {
        if (h.supportsServiceTransactionSession === false) return;
        await seedRefused();
        h.failActivity(new Error('the activity store refused the row'));

        const outcome = await rejectionOf(release());

        expect((outcome as Error).message).toBe(
          'the activity store refused the row',
        );
        expect(await h.stored('releases')).toEqual([]);
        expect(await h.stored('activity')).toEqual([]);
        expect(await h.stored('users')).toEqual([
          memberRow(MEMBER, 4),
          memberRow(OTHER_MEMBER, 9),
        ]);
      });

      it.each([
        ['conversions', 'a reward conversion', 'REWARD_KEY_PAID'],
        ['walletAdjustments', 'a reward record', 'REWARD_KEY_PAID'],
        ['scheduledRewards', 'a later payout', 'REWARD_KEY_PAID'],
      ] as const)(
        'a key with %s row under another member (%s) is refused 409 %s, and nothing is written',
        async (store, _label, code) => {
          await seedRefused();
          await h.store(store, {
            _id: new Types.ObjectId(),
            user_id: new Types.ObjectId(OTHER_MEMBER),
            [store === 'conversions'
              ? 'reward_idempotency_key'
              : 'idempotency_key']: KEY,
          });

          const outcome = await rejectionOf(release());

          expect(outcome).toBeInstanceOf(ConflictException);
          expect(codeOf(outcome)).toBe(code);
          expect(await h.stored('releases')).toEqual([]);
          expect(await h.stored('activity')).toEqual([]);
          expect(await h.stored('users')).toEqual([
            memberRow(MEMBER, 4),
            memberRow(OTHER_MEMBER, 9),
          ]);
        },
      );

      it('two approvers releasing one key at once leave one release and one activity row: one is answered, the other refused 409 (two-worker race)', async () => {
        if (h.supportsServiceTransactionSession === false) return;
        await seedRefused();
        // Warm the pool: two reads at once open a second connection (#7845 L1).
        await Promise.all([h.stored('users'), h.stored('releases')]);

        const rounds = 5;
        for (let round = 0; round < rounds; round += 1) {
          const key = `admin-reward:race-${round}`;
          await h.store('refusals', refusalRow(key, MEMBER));
          const outcomes = await Promise.allSettled([
            service().release(key, REASON, APPROVER, HQ_ACCESS, NOW),
            service().release(key, REASON, SECOND_APPROVER, HQ_ACCESS, NOW),
          ]);

          const answered = outcomes.filter((o) => o.status === 'fulfilled');
          const refused = outcomes.filter(
            (o): o is PromiseRejectedResult => o.status === 'rejected',
          );
          expect(answered).toHaveLength(1);
          expect(refused).toHaveLength(1);
          expect(refused[0].reason).toBeInstanceOf(ConflictException);
          expect(codeOf(refused[0].reason)).toBe('REWARD_KEY_ALREADY_RELEASED');
          const winner =
            outcomes[0].status === 'fulfilled' ? APPROVER : SECOND_APPROVER;
          const releases = (await h.stored('releases')).filter(
            (row) => row.idempotency_key === key,
          );
          expect(releases).toHaveLength(1);
          expect(releases[0].released_by_id).toBe(winner.id);
          expect(String(releases[0]._id)).toBe(
            (answered[0] as PromiseFulfilledResult<{ release_id: string }>)
              .value.release_id,
          );
        }

        expect(await h.stored('activity')).toHaveLength(rounds);
        // The loser's lock rolled back with its transaction.
        expect(await seqs()).toEqual([
          [MEMBER, 4 + rounds],
          [OTHER_MEMBER, 9],
        ]);
      });

      it('a key the server never refused is answered 404 before any transaction, and an approver who asked is refused 403', async () => {
        await seedRefused();

        const never = await rejectionOf(
          service().release(
            'admin-reward:open',
            REASON,
            APPROVER,
            HQ_ACCESS,
            NOW,
          ),
        );
        const asker = await rejectionOf(release(ASKER));

        expect(never).toBeInstanceOf(NotFoundException);
        expect(asker).toBeInstanceOf(ForbiddenException);
        expect(await h.stored('releases')).toEqual([]);
        expect(await h.stored('users')).toEqual([
          memberRow(MEMBER, 4),
          memberRow(OTHER_MEMBER, 9),
        ]);
      });

      it('a release whose store fails rejects with the store’s error and writes nothing', async () => {
        await seedRefused();

        const failure = await rejectionOf(release(APPROVER, h.brokenPort()));

        expect(failure).not.toBeInstanceOf(HttpException);
        expect(h.isStoreDownError(failure)).toBe(true);
        expect(await h.stored('releases')).toEqual([]);
        expect(await h.stored('activity')).toEqual([]);
      });
    });
  });
}
