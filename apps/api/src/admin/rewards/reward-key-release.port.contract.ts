import { ConflictException } from '@nestjs/common';
import { Types, type ClientSession, type Model } from 'mongoose';

import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import {
  REWARD_KEY_HELD_FOR_ANOTHER_MEMBER,
  REWARD_KEY_RELEASED,
  assertRewardKeyOpen,
  recordRewardKeyRefusal,
} from './reward-key-release';
import type {
  RewardKeyRefusalRecord,
  RewardKeyReleasePort,
} from './reward-key-release.port';
import type {
  RewardKeyRefusal,
  RewardKeyRelease,
} from './schemas/reward-key.schema';

/**
 * #6405 Part 15a: the behaviour every `RewardKeyReleasePort` adapter keeps,
 * written against the port, plus the grant checks of `reward-key-release.ts`
 * that read through it inside a grant's transaction. Runs on the real MongoDB
 * adapter over collection stand-ins in CI
 * (`reward-key-release.port.contract.fake.spec.ts`) and on a real replica set
 * (`reward-key-release.port.contract.mongo.spec.ts`).
 */

type Row = Record<string, unknown>;

/** One transaction the harness opened; its session is what a grant hands the reads. */
export type ContractTransaction = <T>(
  fn: (session: ClientSession) => Promise<T>,
) => Promise<T>;

export type RewardKeyReleaseContractHarness = {
  /** The adapter over the two stores, on fresh models that never built an index. */
  port(): RewardKeyReleasePort;
  /** A fresh pair of models on the same stores, as the grants hand them to the checks. */
  models(): {
    releases: Model<RewardKeyRelease>;
    refusals: Model<RewardKeyRefusal>;
  };
  /** The adapter over a store that fails every read and refuses every write. */
  brokenPort(): RewardKeyReleasePort;
  /** The models `brokenPort()` is built on. */
  brokenModels(): {
    releases: Model<RewardKeyRelease>;
    refusals: Model<RewardKeyRefusal>;
  };
  /** Empties both stores and drops every index but `_id` from them. */
  reset(): Promise<void>;
  /** Stores a release, committed, or inside the transaction `session` belongs to. */
  storeRelease(row: Row, session?: ClientSession): Promise<void>;
  /** Stores a refusal record, committed, or inside the transaction of `session`. */
  storeRefusal(row: Row, session?: ClientSession): Promise<void>;
  /** The refusal records as stored, read outside the port. */
  storedRefusals(): Promise<Row[]>;
  /** The indexes of the refusal store: name, key and unique. */
  refusalIndexes(): Promise<
    Array<{ name: string; key: Row; unique?: boolean }>
  >;
  /** Runs `fn` in a new transaction: commits when it resolves, aborts when it rejects. */
  inTransaction: ContractTransaction;
  /** False on PostgreSQL where unique indexes are created by DDL migrations. */
  supportsRuntimeIndexBuild?: boolean;
  /** False on PostgreSQL where Mongoose model helpers are not executed. */
  supportsModelHelpers?: boolean;
};

const MEMBER = 'aaaaaaaaaaaaaaaaaaaaaaa1';
const OTHER_MEMBER = 'bbbbbbbbbbbbbbbbbbbbbbb2';

function refusal(
  overrides: Partial<RewardKeyRefusalRecord> = {},
): RewardKeyRefusalRecord {
  return {
    key: 'admin-reward:closed-1',
    userId: MEMBER,
    actorId: 'admin-7',
    actorLabel: 'Admin A',
    code: 'account_closed',
    source: 'single',
    ...overrides,
  };
}

function releaseRow(key: string, userId = MEMBER): Row {
  return {
    _id: new Types.ObjectId(),
    idempotency_key: key,
    user_id: new Types.ObjectId(userId),
    refusal_code: 'account_closed',
    asked_by_id: 'admin-asker',
    asked_by: 'Admin Asker',
    released_by_id: 'acct-1',
    released_by: 'Accountant',
    reason: 'Closed account, never reopens',
    released_at: new Date('2026-11-04T00:00:00.000Z'),
  };
}

function refusalRow(key: string, userId = MEMBER): Row {
  return {
    _id: new Types.ObjectId(),
    idempotency_key: key,
    user_id: new Types.ObjectId(userId),
    actor_id: 'admin-asker',
    actor_label: 'Admin Asker',
    code: 'account_closed',
    source: 'single',
    createdAt: new Date('2026-11-04T00:00:00.000Z'),
  };
}

/** The stored fields a refusal record keeps, `_id` and Mongoose's `__v` aside. */
function recordFields(row: Row): Row {
  const { _id: _ignoredId, __v: _ignoredVersion, ...fields } = row;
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

export function describeRewardKeyReleasePortContract(
  name: string,
  harness: () => RewardKeyReleaseContractHarness,
): void {
  describe(`RewardKeyReleasePort contract (${name})`, () => {
    let h: RewardKeyReleaseContractHarness;

    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    describe('recordRefusal', () => {
      it('records a refused key with its member as an id, the admin, the code, the source and the time it was written', async () => {
        const before = Date.now();

        // Every field differs from its `refusal()` default, so an adapter that
        // stores a constant in place of any of them fails here (#7845 M1).
        const answer = await h.port().recordRefusal(
          refusal({
            key: 'admin-reward:frozen-9',
            userId: OTHER_MEMBER.toUpperCase(),
            actorId: 'admin-26',
            actorLabel: 'Admin Z',
            code: 'wallet_frozen',
            source: 'list',
          }),
        );

        const after = Date.now();
        const stored = await h.storedRefusals();
        expect(answer).toBe('recorded');
        expect(stored).toHaveLength(1);
        const { createdAt, ...fields } = recordFields(stored[0]);
        expect(fields).toEqual({
          idempotency_key: 'admin-reward:frozen-9',
          user_id: new Types.ObjectId(OTHER_MEMBER),
          actor_id: 'admin-26',
          actor_label: 'Admin Z',
          code: 'wallet_frozen',
          source: 'list',
        });
        expect(createdAt).toBeInstanceOf(Date);
        expect((createdAt as Date).getTime()).toBeGreaterThanOrEqual(before);
        expect((createdAt as Date).getTime()).toBeLessThanOrEqual(after);
      });

      it("keeps the first refusal of a key: a later one for another member and admin changes nothing and answers 'kept'", async () => {
        await h.port().recordRefusal(refusal());
        const [first] = await h.storedRefusals();

        const answer = await h.port().recordRefusal(
          refusal({
            userId: OTHER_MEMBER,
            actorId: 'admin-9',
            actorLabel: 'Admin B',
            code: 'wallet_frozen',
            source: 'list',
          }),
        );

        expect(answer).toBe('kept');
        expect(await h.storedRefusals()).toEqual([first]);
      });

      it('records the same refusal sent twice once (idempotency)', async () => {
        const port = h.port();

        const answers = [
          await port.recordRefusal(refusal()),
          await port.recordRefusal(refusal()),
        ];

        expect(answers).toEqual(['recorded', 'kept']);
        expect(await h.storedRefusals()).toHaveLength(1);
      });

      it('records a second key beside the first', async () => {
        await h.port().recordRefusal(refusal());

        const answer = await h
          .port()
          .recordRefusal(
            refusal({ key: 'admin-reward:frozen-2', userId: OTHER_MEMBER }),
          );

        expect(answer).toBe('recorded');
        const stored = await h.storedRefusals();
        expect(
          stored
            .map((row) => [
              row.idempotency_key,
              String(row.user_id as Types.ObjectId),
            ])
            .sort(),
        ).toEqual([
          ['admin-reward:closed-1', MEMBER],
          ['admin-reward:frozen-2', OTHER_MEMBER],
        ]);
      });

      it('two workers refusing one key at once leave one record, and both resolve (two-worker race)', async () => {
        // Warm the store first: on a cold connection pool the driver runs the
        // first concurrent pair one after the other, so nothing races (#7845
        // L1). Two reads at once, one on each store, open a second connection.
        await Promise.all([
          h.storedRefusals(),
          h.inTransaction((session) =>
            h.port().isReleased('admin-reward:warm-up', session),
          ),
        ]);

        const rounds = 10;
        const winners: Row[] = [];
        for (let round = 0; round < rounds; round += 1) {
          const key = `admin-reward:race-${round}`;
          const answers = await Promise.all([
            h.port().recordRefusal(refusal({ key, actorId: 'admin-1' })),
            h
              .port()
              .recordRefusal(
                refusal({ key, userId: OTHER_MEMBER, actorId: 'admin-2' }),
              ),
          ]);

          expect([...answers].sort()).toEqual(['kept', 'recorded']);
          const winner = answers[0] === 'recorded' ? 0 : 1;
          winners.push({
            idempotency_key: key,
            user_id: new Types.ObjectId([MEMBER, OTHER_MEMBER][winner]),
            actor_id: ['admin-1', 'admin-2'][winner],
          });
        }

        const stored = await h.storedRefusals();
        expect(stored).toHaveLength(rounds);
        const byKey = (row: Row) => String(row.idempotency_key);
        expect(
          [...stored]
            .sort((a, b) => byKey(a).localeCompare(byKey(b)))
            .map(({ idempotency_key, user_id, actor_id }) => ({
              idempotency_key,
              user_id,
              actor_id,
            })),
        ).toEqual(
          [...winners].sort((a, b) => byKey(a).localeCompare(byKey(b))),
        );
      });

      it('builds the unique key of the refusals before the first record is written', async () => {
        if (h.supportsRuntimeIndexBuild === false) return;
        expect(
          (await h.refusalIndexes()).map((index) => index.name).sort(),
        ).toEqual(['_id_']);

        await h.port().recordRefusal(refusal());

        expect(await h.refusalIndexes()).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              name: 'uniq_reward_key_refusal_key',
              key: { idempotency_key: 1 },
              unique: true,
            }),
          ]),
        );
      });

      it('rejects when the store fails', async () => {
        await expect(h.brokenPort().recordRefusal(refusal())).rejects.toThrow();
      });
    });

    describe('isReleased', () => {
      it('answers true for a released key and false for another key', async () => {
        await h.storeRelease(releaseRow('admin-reward:gone'));

        const answers = await h.inTransaction(async (session) => [
          await h.port().isReleased('admin-reward:gone', session),
          await h.port().isReleased('admin-reward:open', session),
        ]);

        expect(answers).toEqual([true, false]);
      });

      it('reads in the transaction: a release written earlier in it counts, and is gone after the transaction aborts (rollback)', async () => {
        const outcome = await rejectionOf(
          h.inTransaction(async (session) => {
            await h.storeRelease(releaseRow('admin-reward:in-tx'), session);
            expect(
              await h.port().isReleased('admin-reward:in-tx', session),
            ).toBe(true);
            throw new Error('the grant failed after the read');
          }),
        );

        expect((outcome as Error).message).toBe(
          'the grant failed after the read',
        );
        expect(
          await h.inTransaction((session) =>
            h.port().isReleased('admin-reward:in-tx', session),
          ),
        ).toBe(false);
      });

      it('rejects when the store fails', async () => {
        await expect(
          h.inTransaction((session) =>
            h.brokenPort().isReleased('admin-reward:any', session),
          ),
        ).rejects.toThrow();
      });
    });

    describe('findRefusalHolder', () => {
      it('answers the key’s refusal with its member as stored and only its id beside it', async () => {
        const stored = refusalRow('admin-reward:refused', OTHER_MEMBER);
        await h.storeRefusal(stored);

        const holder = await h.inTransaction((session) =>
          h.port().findRefusalHolder('admin-reward:refused', session),
        );

        expectPlainRow(holder);
        expect(holder).toEqual({
          _id: stored._id,
          user_id: new Types.ObjectId(OTHER_MEMBER),
        });
      });

      it('answers null for a key with no refusal, beside another key’s', async () => {
        await h.storeRefusal(refusalRow('admin-reward:refused'));

        expect(
          await h.inTransaction((session) =>
            h.port().findRefusalHolder('admin-reward:open', session),
          ),
        ).toBeNull();
      });

      it('reads in the transaction: a refusal written earlier in it is found', async () => {
        const holder = await h.inTransaction(async (session) => {
          await h.storeRefusal(
            refusalRow('admin-reward:in-tx', OTHER_MEMBER),
            session,
          );
          return h.port().findRefusalHolder('admin-reward:in-tx', session);
        });

        expect(holder).toMatchObject({
          user_id: new Types.ObjectId(OTHER_MEMBER),
        });
      });

      it('rejects when the store fails', async () => {
        await expect(
          h.inTransaction((session) =>
            h.brokenPort().findRefusalHolder('admin-reward:any', session),
          ),
        ).rejects.toThrow();
      });
    });

    describe('the grant checks of reward-key-release.ts, through the port', () => {
      const actor = { id: 'admin-7', label: 'Admin A', role: 'superadmin' };
      const skipModelHelper = () => h.supportsModelHelpers === false;

      it('recordRewardKeyRefusal records a final refusal once through the port', async () => {
        if (skipModelHelper()) return;
        // The code, the admin and the source differ from `refusal()`'s
        // defaults, so a helper that hands the port a constant fails here
        // (#7845 M1).
        const input = {
          code: 'wallet_frozen' as const,
          key: '  admin-reward:closed-1 ',
          user: MEMBER,
          actor: { id: 'admin-26', label: 'Admin Z', role: 'superadmin' },
          source: 'list' as const,
        };
        const before = Date.now();

        await recordRewardKeyRefusal(h.models().refusals, input);
        await recordRewardKeyRefusal(h.models().refusals, {
          ...input,
          user: OTHER_MEMBER,
        });

        const after = Date.now();
        const stored = await h.storedRefusals();
        expect(stored).toHaveLength(1);
        const { createdAt, ...fields } = recordFields(stored[0]);
        expect(fields).toEqual({
          idempotency_key: 'admin-reward:closed-1',
          user_id: new Types.ObjectId(MEMBER),
          actor_id: 'admin-26',
          actor_label: 'Admin Z',
          code: 'wallet_frozen',
          source: 'list',
        });
        expect(createdAt).toBeInstanceOf(Date);
        expect((createdAt as Date).getTime()).toBeGreaterThanOrEqual(before);
        expect((createdAt as Date).getTime()).toBeLessThanOrEqual(after);
      });

      it('recordRewardKeyRefusal resolves and records nothing when the store fails', async () => {
        if (skipModelHelper()) return;
        await expect(
          recordRewardKeyRefusal(h.brokenModels().refusals, {
            code: 'account_closed',
            key: 'admin-reward:closed-1',
            user: MEMBER,
            actor,
            source: 'single',
          }),
        ).resolves.toBeUndefined();
        expect(await h.storedRefusals()).toEqual([]);
      });

      it('a grant that meets a released key is refused 409 inside its transaction, and none of its writes is left (rollback)', async () => {
        if (skipModelHelper()) return;
        await h.storeRelease(releaseRow('admin-reward:gone'));

        const outcome = await rejectionOf(
          h.inTransaction(async (session) => {
            await h.storeRefusal(
              refusalRow('admin-reward:grant-write'),
              session,
            );
            await assertRewardKeyOpen(
              h.models(),
              'admin-reward:gone',
              MEMBER,
              session,
            );
          }),
        );

        expect(outcome).toBeInstanceOf(ConflictException);
        expect(((outcome as ConflictException).getResponse() as Row).code).toBe(
          REWARD_KEY_RELEASED,
        );
        expect(await h.storedRefusals()).toEqual([]);
      });

      it('a grant of a key refused for another member is refused 409 inside its transaction, with none of its writes left', async () => {
        if (skipModelHelper()) return;
        await h.storeRefusal(refusalRow('admin-reward:held', OTHER_MEMBER));

        const outcome = await rejectionOf(
          h.inTransaction(async (session) => {
            await h.storeRelease(
              releaseRow('admin-reward:grant-write'),
              session,
            );
            await assertRewardKeyOpen(
              h.models(),
              'admin-reward:held',
              MEMBER,
              session,
            );
          }),
        );

        expect(outcome).toBeInstanceOf(ConflictException);
        expect(((outcome as ConflictException).getResponse() as Row).code).toBe(
          REWARD_KEY_HELD_FOR_ANOTHER_MEMBER,
        );
        expect(
          await h.inTransaction((session) =>
            h.port().isReleased('admin-reward:grant-write', session),
          ),
        ).toBe(false);
      });

      it('a grant of an open key, or of a key refused for the same member in any case, passes and its writes commit', async () => {
        if (skipModelHelper()) return;
        await h.storeRefusal(refusalRow('admin-reward:mine', MEMBER));

        await h.inTransaction(async (session) => {
          await h.storeRelease(releaseRow('admin-reward:grant-write'), session);
          await assertRewardKeyOpen(
            h.models(),
            'admin-reward:open',
            MEMBER,
            session,
          );
          await assertRewardKeyOpen(
            h.models(),
            'admin-reward:mine',
            MEMBER.toUpperCase(),
            session,
          );
        });

        expect(
          await h.inTransaction((session) =>
            h.port().isReleased('admin-reward:grant-write', session),
          ),
        ).toBe(true);
      });

      it('a grant check whose store fails rejects inside its transaction, and none of its writes is left', async () => {
        if (skipModelHelper()) return;
        await expect(
          h.inTransaction(async (session) => {
            await h.storeRefusal(
              refusalRow('admin-reward:grant-write'),
              session,
            );
            await assertRewardKeyOpen(
              h.brokenModels(),
              'admin-reward:open',
              MEMBER,
              session,
            );
          }),
        ).rejects.toThrow();
        expect(await h.storedRefusals()).toEqual([]);
      });
    });
  });
}
