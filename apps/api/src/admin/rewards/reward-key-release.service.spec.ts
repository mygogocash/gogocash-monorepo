import { HttpException } from '@nestjs/common';
import { Types } from 'mongoose';

import {
  ADMIN_V2_REWARD_KEY_ALREADY_RELEASED_MESSAGE,
  ADMIN_V2_REWARD_KEY_NEVER_REFUSED_MESSAGE,
  ADMIN_V2_REWARD_KEY_PAID_MESSAGE,
  ADMIN_V2_REWARD_KEY_RELEASED_ACTION,
  ADMIN_V2_REWARD_KEY_RELEASE_BY_ASKER_MESSAGE,
  ADMIN_V2_REWARD_KEY_RELEASE_KEY_MESSAGE,
  ADMIN_V2_REWARD_KEY_RELEASE_REASON_MESSAGE,
  ADMIN_V2_REWARD_KEY_SCHEDULED_MESSAGE,
} from '@gogocash/contracts';

import { fakeRewardKeyStore } from 'src/test-support/reward-key-store';
import { MEMBER_MERGE_COLLECTION_INVENTORY } from '../member-merge/member-merge-collection-inventory';
import { HQ_ACCESS, type AdminGeoAccess } from '../scope/admin-geo-scope';
import { RewardKeyReleaseService } from './reward-key-release.service';
import { MongoRewardKeyReleaseAdapter } from './reward-key-release.mongo.adapter';
import {
  mongoSessionOf,
  MongoTransactionAdapter,
} from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';

/**
 * #5484 (founder answer 4 Nov 2026, option B): POST /admin/rewards/key-release.
 * A money approver who is not the admin that asked for the reward releases a
 * key the server refused, with a reason. One transaction locks the member
 * row every grant locks, proves nothing was recorded under the key, voids it
 * under a unique index and writes one Platform activity row.
 *
 * The fakes roll a transaction back when its body throws, and a read made in
 * a transaction also sees rows another writer committed after the checks
 * before it (`late*`), as a real snapshot started later would.
 */

type Row = Record<string, unknown>;
type FakeSession = {
  inTransaction: boolean;
  withTransaction: (body: () => Promise<void>) => Promise<void>;
  endSession: () => Promise<void>;
};

const ASKER = { id: 'admin-asker', label: 'Admin Asker', role: 'superadmin' };
const APPROVER = { id: 'acct-1', label: 'Accountant', role: 'accountant' };
const NOW = new Date('2026-11-04T05:00:00.000Z');
const REASON = 'Closed account, never reopens';
const TH_ACCESS: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};

function chain(read: (inSession: boolean) => unknown, options?: Row) {
  let inSession = options?.session != null;
  const query = {
    lean: () => query,
    session: (session: unknown) => {
      inSession = session != null;
      return query;
    },
    exec: async () => read(inSession),
  };
  return query;
}

function harness() {
  const members = new Map<string, Row>();
  const conversions: Row[] = [];
  const lateConversions: Row[] = [];
  const adjustments: Row[] = [];
  const lateAdjustments: Row[] = [];
  const scheduled: Row[] = [];
  const activity: Array<{ row: Row; inTransaction: boolean }> = [];
  /** The session each activity row was written in, for a rollback. */
  const activitySessions = new WeakMap<object, unknown>();
  const keys = fakeRewardKeyStore();
  const proofReads: Array<{ collection: string; inSession: boolean }> = [];

  const userModel = {
    findOneAndUpdate: jest.fn((filter: Row, _update: Row, _options: Row) => ({
      lean: () => ({
        exec: async () => {
          const stored = members.get(String(filter._id));
          return stored ? { _id: filter._id } : null;
        },
      }),
    })),
  };
  const byKey = (pool: Row[], filter: Row) =>
    pool.find(
      (row) =>
        (filter.user_id === undefined ||
          String(row.user_id) === String(filter.user_id)) &&
        row.idempotency_key === filter.idempotency_key,
    ) ?? null;
  const conversionModel = {
    findOne: jest.fn((filter: Row, _projection?: Row, options?: Row) =>
      chain((inSession) => {
        proofReads.push({ collection: 'conversions', inSession });
        return (
          (inSession ? [...conversions, ...lateConversions] : conversions).find(
            (row) =>
              row.reward_idempotency_key === filter.reward_idempotency_key,
          ) ?? null
        );
      }, options),
    ),
  };
  const walletAdjustmentModel = {
    findOne: jest.fn((filter: Row, _projection?: Row, options?: Row) =>
      chain((inSession) => {
        proofReads.push({ collection: 'walletadjustments', inSession });
        return byKey(
          inSession ? [...adjustments, ...lateAdjustments] : adjustments,
          filter,
        );
      }, options),
    ),
  };
  const scheduledRewardModel = {
    createIndexes: jest.fn(async () => undefined),
    findOne: jest.fn((filter: Row, _projection?: Row, options?: Row) =>
      chain((inSession) => {
        proofReads.push({ collection: 'scheduled_rewards', inSession });
        return byKey(scheduled, filter);
      }, options),
    ),
  };
  const adminActivity = {
    appendRequiredInTx: jest.fn(
      async (row: Row, tx?: TransactionToken | null) => {
        const session = tx
          ? (mongoSessionOf(tx) as unknown as FakeSession)
          : undefined;
        const entry = { row, inTransaction: session?.inTransaction === true };
        activity.push(entry);
        activitySessions.set(entry, session);
      },
    ),
  };
  const connection = {
    startSession: jest.fn(async () => {
      const session: FakeSession = {
        inTransaction: false,
        withTransaction: async (body) => {
          session.inTransaction = true;
          try {
            await body();
          } catch (error) {
            // Undo only this transaction's writes: another one may have
            // committed while it ran.
            keys.rollbackReleases(session);
            for (let index = activity.length - 1; index >= 0; index -= 1) {
              if (activitySessions.get(activity[index]) === session) {
                activity.splice(index, 1);
              }
            }
            throw error;
          } finally {
            session.inTransaction = false;
          }
        },
        endSession: async () => undefined,
      };
      return session;
    }),
  };
  const releaseIndexes = jest.spyOn(keys.releaseModel, 'createIndexes');
  // #6405 Part 15b: the same stand-ins, behind the real adapter and the
  // real MongoDB transaction port.
  const service = new RewardKeyReleaseService(
    new MongoRewardKeyReleaseAdapter(
      keys.releaseModel as never,
      keys.refusalModel as never,
      userModel as never,
      conversionModel as never,
      walletAdjustmentModel as never,
      scheduledRewardModel as never,
    ),
    new MongoTransactionAdapter(connection as never),
    adminActivity as never,
  );
  const member = (): string => {
    const id = new Types.ObjectId().toHexString();
    members.set(id, { market: 'TH' });
    return id;
  };
  /** A member whose send of `key` the server refused, asked for by ASKER. */
  const refused = (key: string, fields: Row = {}) => {
    const user = member();
    keys.seedRefusal(key, user, fields);
    return user;
  };
  return {
    service,
    keys,
    members,
    member,
    refused,
    conversions,
    lateConversions,
    adjustments,
    lateAdjustments,
    scheduled,
    activity,
    proofReads,
    userModel,
    walletAdjustmentModel,
    scheduledRewardModel,
    connection,
    releaseIndexes,
  };
}

async function refusalOf(run: Promise<unknown>): Promise<HttpException> {
  const outcome = await run.then(
    () => null,
    (error: unknown) => error,
  );
  if (!(outcome instanceof HttpException)) {
    throw new Error(
      outcome === null
        ? 'expected the release to be refused, but it was answered'
        : `expected an HTTP refusal, got ${String(outcome)}`,
    );
  }
  return outcome;
}

const bodyOf = (refusal: HttpException) => refusal.getResponse() as Row;

function expectNothingWritten(h: ReturnType<typeof harness>) {
  expect(h.keys.releases).toEqual([]);
  expect(h.activity).toEqual([]);
}

describe('POST /admin/rewards/key-release (#5484)', () => {
  describe('a release that succeeds', () => {
    it('voids the key with the reason, the asker and the approver, and answers the key, the member and the refusal', async () => {
      const h = harness();
      const user = h.refused('admin-reward:closed-1');

      const answer = await h.service.release(
        'admin-reward:closed-1',
        `  ${REASON}  `,
        APPROVER,
        HQ_ACCESS,
        NOW,
      );

      expect(h.keys.releases).toEqual([
        {
          _id: expect.any(Types.ObjectId),
          idempotency_key: 'admin-reward:closed-1',
          user_id: new Types.ObjectId(user),
          refusal_code: 'account_closed',
          asked_by_id: ASKER.id,
          asked_by: ASKER.label,
          released_by_id: APPROVER.id,
          released_by: APPROVER.label,
          reason: REASON,
          released_at: NOW,
        },
      ]);
      expect(answer).toEqual({
        key: 'admin-reward:closed-1',
        user,
        refusal: 'account_closed',
        release_id: String(h.keys.releases[0]._id),
        released_at: NOW.toISOString(),
      });
    });

    it('locks the member row every grant locks, then proves the key is empty inside the same transaction', async () => {
      const h = harness();
      const user = h.refused('admin-reward:closed-2');

      await h.service.release(
        'admin-reward:closed-2',
        REASON,
        APPROVER,
        HQ_ACCESS,
        NOW,
      );

      expect(h.userModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
      expect(h.userModel.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: new Types.ObjectId(user) },
        { $inc: { withdraw_lock_seq: 1 } },
        expect.objectContaining({ session: expect.anything() }),
      );
      expect(h.proofReads).toEqual([
        { collection: 'conversions', inSession: true },
        { collection: 'walletadjustments', inSession: true },
        { collection: 'scheduled_rewards', inSession: true },
      ]);
      expect(h.keys.releaseReads[h.keys.releaseReads.length - 1]).toEqual({
        key: 'admin-reward:closed-2',
        inSession: true,
      });
    });

    it('writes one reward.key_released row in the transaction, with the reason and no member detail beyond the member id', async () => {
      const h = harness();
      const user = h.refused('admin-reward:closed-3', {
        code: 'wallet_frozen',
      });

      await h.service.release(
        'admin-reward:closed-3',
        REASON,
        APPROVER,
        HQ_ACCESS,
        NOW,
      );

      const releaseId = String(h.keys.releases[0]._id);
      expect(h.activity).toEqual([
        {
          inTransaction: true,
          row: {
            actor_type: 'admin',
            actor_id: APPROVER.id,
            actor_label: APPROVER.label,
            action: ADMIN_V2_REWARD_KEY_RELEASED_ACTION,
            entity_type: 'reward_key',
            entity_id: releaseId,
            summary:
              'Released reward key admin-reward:closed-3 (refused: wallet_frozen)',
            metadata: {
              release_id: releaseId,
              idempotency_key: 'admin-reward:closed-3',
              user_id: user,
              refusal: 'wallet_frozen',
              asked_by_id: ASKER.id,
              asked_by: ASKER.label,
              reason: REASON,
            },
          },
        },
      ]);
    });

    it('releases a key refused for a member that does not exist: no row to lock, and nothing can pay it', async () => {
      const h = harness();
      const ghost = new Types.ObjectId().toHexString();
      h.keys.seedRefusal('admin-reward:ghost', ghost, {
        code: 'member_not_found',
      });

      const answer = await h.service.release(
        'admin-reward:ghost',
        REASON,
        APPROVER,
        HQ_ACCESS,
        NOW,
      );

      expect(answer).toMatchObject({
        user: ghost,
        refusal: 'member_not_found',
      });
      expect(h.keys.releases).toHaveLength(1);
    });

    it('builds the unique index before the first release; when that fails nothing is written', async () => {
      const h = harness();
      h.refused('admin-reward:no-index');
      h.releaseIndexes.mockRejectedValueOnce(new Error('index build failed'));

      await expect(
        h.service.release(
          'admin-reward:no-index',
          REASON,
          APPROVER,
          HQ_ACCESS,
          NOW,
        ),
      ).rejects.toThrow('index build failed');
      expectNothingWritten(h);
      expect(h.connection.startSession).not.toHaveBeenCalled();
    });
  });

  describe('refusals, each with its own words, and nothing written', () => {
    it('a country-scoped admin > 403 "Minting stays HQ-only." with nothing read', async () => {
      const h = harness();
      h.refused('admin-reward:closed-hq');

      const refusal = await refusalOf(
        h.service.release(
          'admin-reward:closed-hq',
          REASON,
          APPROVER,
          TH_ACCESS,
          NOW,
        ),
      );

      expect(refusal.getStatus()).toBe(403);
      expect(refusal.message).toBe('Minting stays HQ-only.');
      expect(h.keys.refusalReads).toEqual([]);
      expectNothingWritten(h);
    });

    it.each<[string, unknown]>([
      ['missing', undefined],
      ['blank', '   '],
      ['not text', 42],
      ['with a space inside', 'admin reward'],
      ['129 characters', 'k'.repeat(129)],
    ])(
      'a key %s > 400 with the key words, nothing read',
      async (_label, key) => {
        const h = harness();

        const refusal = await refusalOf(
          h.service.release(key, REASON, APPROVER, HQ_ACCESS, NOW),
        );

        expect(refusal.getStatus()).toBe(400);
        expect(refusal.message).toBe(ADMIN_V2_REWARD_KEY_RELEASE_KEY_MESSAGE);
        expect(h.keys.refusalReads).toEqual([]);
        expectNothingWritten(h);
      },
    );

    it.each<[string, unknown]>([
      ['missing', undefined],
      ['empty', ''],
      ['only spaces', '   '],
      ['only a tab and a new line', '\t\n'],
      ['not text', 7],
      ['201 characters', 'r'.repeat(201)],
    ])(
      'a reason %s > 400 REWARD_KEY_RELEASE_REASON_REQUIRED, nothing read',
      async (_label, reason) => {
        const h = harness();
        h.refused('admin-reward:closed-reason');

        const refusal = await refusalOf(
          h.service.release(
            'admin-reward:closed-reason',
            reason,
            APPROVER,
            HQ_ACCESS,
            NOW,
          ),
        );

        expect(refusal.getStatus()).toBe(400);
        expect(bodyOf(refusal)).toEqual({
          code: 'REWARD_KEY_RELEASE_REASON_REQUIRED',
          message: ADMIN_V2_REWARD_KEY_RELEASE_REASON_MESSAGE,
        });
        expect(h.keys.refusalReads).toEqual([]);
        expectNothingWritten(h);
      },
    );

    it('a reason of exactly 200 characters after trimming is accepted', async () => {
      const h = harness();
      h.refused('admin-reward:closed-200');

      await h.service.release(
        'admin-reward:closed-200',
        ` ${'r'.repeat(200)} `,
        APPROVER,
        HQ_ACCESS,
        NOW,
      );

      expect(h.keys.releases[0].reason).toBe('r'.repeat(200));
    });

    it('a key the server never refused > 404 REWARD_KEY_NEVER_REFUSED, no lock taken', async () => {
      const h = harness();

      const refusal = await refusalOf(
        h.service.release(
          'admin-reward:never-sent',
          REASON,
          APPROVER,
          HQ_ACCESS,
          NOW,
        ),
      );

      expect(refusal.getStatus()).toBe(404);
      expect(bodyOf(refusal)).toEqual({
        code: 'REWARD_KEY_NEVER_REFUSED',
        message: ADMIN_V2_REWARD_KEY_NEVER_REFUSED_MESSAGE,
      });
      expect(h.userModel.findOneAndUpdate).not.toHaveBeenCalled();
      expectNothingWritten(h);
    });

    it('a key already released > 409 REWARD_KEY_ALREADY_RELEASED, also when the asker asks, no lock taken', async () => {
      const h = harness();
      const user = h.refused('admin-reward:twice');
      h.keys.seedRelease('admin-reward:twice', user);

      for (const actor of [APPROVER, ASKER]) {
        const refusal = await refusalOf(
          h.service.release(
            'admin-reward:twice',
            REASON,
            actor,
            HQ_ACCESS,
            NOW,
          ),
        );

        expect(refusal.getStatus()).toBe(409);
        expect(bodyOf(refusal)).toEqual({
          code: 'REWARD_KEY_ALREADY_RELEASED',
          message: ADMIN_V2_REWARD_KEY_ALREADY_RELEASED_MESSAGE,
        });
      }
      expect(h.keys.releases).toHaveLength(1);
      expect(h.userModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(h.activity).toEqual([]);
    });

    it('the admin who asked for the reward > 403 REWARD_KEY_RELEASE_BY_ASKER, read from the server record, no lock taken', async () => {
      const h = harness();
      h.refused('admin-reward:mine');

      const refusal = await refusalOf(
        h.service.release(
          'admin-reward:mine',
          REASON,
          { ...ASKER, role: 'accountant' },
          HQ_ACCESS,
          NOW,
        ),
      );

      expect(refusal.getStatus()).toBe(403);
      expect(bodyOf(refusal)).toEqual({
        code: 'REWARD_KEY_RELEASE_BY_ASKER',
        message: ADMIN_V2_REWARD_KEY_RELEASE_BY_ASKER_MESSAGE,
      });
      expect(h.userModel.findOneAndUpdate).not.toHaveBeenCalled();
      expectNothingWritten(h);
    });

    it('a key a reward conversion holds, for any member > 409 REWARD_KEY_PAID, rolled back', async () => {
      const h = harness();
      h.refused('admin-reward:paid-conversion');
      h.conversions.push({
        _id: new Types.ObjectId(),
        reward_idempotency_key: 'admin-reward:paid-conversion',
        user_id: new Types.ObjectId(),
      });

      const refusal = await refusalOf(
        h.service.release(
          'admin-reward:paid-conversion',
          REASON,
          APPROVER,
          HQ_ACCESS,
          NOW,
        ),
      );

      expect(refusal.getStatus()).toBe(409);
      expect(bodyOf(refusal)).toEqual({
        code: 'REWARD_KEY_PAID',
        message: ADMIN_V2_REWARD_KEY_PAID_MESSAGE,
      });
      expectNothingWritten(h);
    });

    it("a key the member's reward record holds > 409 REWARD_KEY_PAID, rolled back", async () => {
      const h = harness();
      const user = h.refused('admin-reward:paid-record');
      h.adjustments.push({
        _id: new Types.ObjectId(),
        user_id: new Types.ObjectId(user),
        idempotency_key: 'admin-reward:paid-record',
      });

      const refusal = await refusalOf(
        h.service.release(
          'admin-reward:paid-record',
          REASON,
          APPROVER,
          HQ_ACCESS,
          NOW,
        ),
      );

      expect(bodyOf(refusal)).toEqual({
        code: 'REWARD_KEY_PAID',
        message: ADMIN_V2_REWARD_KEY_PAID_MESSAGE,
      });
      expectNothingWritten(h);
    });

    it("a key the member's later payout holds > 409 REWARD_KEY_PAID with the cancel words, rolled back", async () => {
      const h = harness();
      const user = h.refused('admin-reward:kept');
      h.scheduled.push({
        _id: new Types.ObjectId(),
        user_id: new Types.ObjectId(user),
        idempotency_key: 'admin-reward:kept',
        status: 'scheduled',
      });

      const refusal = await refusalOf(
        h.service.release(
          'admin-reward:kept',
          REASON,
          APPROVER,
          HQ_ACCESS,
          NOW,
        ),
      );

      expect(bodyOf(refusal)).toEqual({
        code: 'REWARD_KEY_PAID',
        message: ADMIN_V2_REWARD_KEY_SCHEDULED_MESSAGE,
      });
      expectNothingWritten(h);
    });

    it('a grant that committed after the checks before the transaction is seen inside it > 409 REWARD_KEY_PAID', async () => {
      const h = harness();
      const user = h.refused('admin-reward:late-grant');
      h.lateAdjustments.push({
        _id: new Types.ObjectId(),
        user_id: new Types.ObjectId(user),
        idempotency_key: 'admin-reward:late-grant',
      });

      const refusal = await refusalOf(
        h.service.release(
          'admin-reward:late-grant',
          REASON,
          APPROVER,
          HQ_ACCESS,
          NOW,
        ),
      );

      expect(bodyOf(refusal).code).toBe('REWARD_KEY_PAID');
      expectNothingWritten(h);
    });

    // #5484 review MEDIUM: merge slice B2 moves a closed account's reward
    // records to the kept account (the merge inventory's move:B2 row). A key
    // that paid A, whose answer was lost, then lives on C after A merged into
    // C; the retry for A is refused as merged and recorded. The proof reads
    // the key for every member, so it still sees the payment.
    it('a key that paid the account the refused member was merged into > 409 REWARD_KEY_PAID', async () => {
      const h = harness();
      const kept = h.member();
      const closed = h.refused('admin-reward:merged', {
        code: 'account_merged',
      });
      h.members.set(closed, {
        market: 'TH',
        merged_into_user_id: new Types.ObjectId(kept),
      });
      h.adjustments.push({
        _id: new Types.ObjectId(),
        user_id: new Types.ObjectId(kept),
        idempotency_key: 'admin-reward:merged',
      });

      const refusal = await refusalOf(
        h.service.release(
          'admin-reward:merged',
          REASON,
          APPROVER,
          HQ_ACCESS,
          NOW,
        ),
      );

      expect(refusal.getStatus()).toBe(409);
      expect(bodyOf(refusal)).toEqual({
        code: 'REWARD_KEY_PAID',
        message: ADMIN_V2_REWARD_KEY_PAID_MESSAGE,
      });
      expectNothingWritten(h);
    });

    // #5484 review LOW-2 (sequential): the same key paid another member
    // first, then was refused for this one.
    it("a key another member's reward record holds > 409 REWARD_KEY_PAID", async () => {
      const h = harness();
      h.refused('admin-reward:reused');
      h.adjustments.push({
        _id: new Types.ObjectId(),
        user_id: new Types.ObjectId(),
        idempotency_key: 'admin-reward:reused',
      });

      const refusal = await refusalOf(
        h.service.release(
          'admin-reward:reused',
          REASON,
          APPROVER,
          HQ_ACCESS,
          NOW,
        ),
      );

      expect(bodyOf(refusal).code).toBe('REWARD_KEY_PAID');
      expectNothingWritten(h);
    });

    it("a key another member's later payout holds > 409 REWARD_KEY_PAID with the cancel words", async () => {
      const h = harness();
      h.refused('admin-reward:reused-kept');
      h.scheduled.push({
        _id: new Types.ObjectId(),
        user_id: new Types.ObjectId(),
        idempotency_key: 'admin-reward:reused-kept',
        status: 'scheduled',
      });

      const refusal = await refusalOf(
        h.service.release(
          'admin-reward:reused-kept',
          REASON,
          APPROVER,
          HQ_ACCESS,
          NOW,
        ),
      );

      expect(bodyOf(refusal)).toEqual({
        code: 'REWARD_KEY_PAID',
        message: ADMIN_V2_REWARD_KEY_SCHEDULED_MESSAGE,
      });
      expectNothingWritten(h);
    });

    it('reads reward records and later payouts by the key alone, for every member, and builds the later payouts indexes first', async () => {
      const h = harness();
      h.refused('admin-reward:global');

      await h.service.release(
        'admin-reward:global',
        REASON,
        APPROVER,
        HQ_ACCESS,
        NOW,
      );

      expect(h.walletAdjustmentModel.findOne).toHaveBeenCalledWith(
        { idempotency_key: 'admin-reward:global' },
        { _id: 1 },
        expect.objectContaining({ session: expect.anything() }),
      );
      expect(h.scheduledRewardModel.findOne).toHaveBeenCalledWith(
        { idempotency_key: 'admin-reward:global' },
        { _id: 1 },
        expect.objectContaining({ session: expect.anything() }),
      );
      expect(h.scheduledRewardModel.createIndexes).toHaveBeenCalled();
      expect(
        h.scheduledRewardModel.createIndexes.mock.invocationCallOrder[0],
      ).toBeLessThan(h.connection.startSession.mock.invocationCallOrder[0]);
    });

    it('every refusal has its own words', () => {
      const words = [
        ADMIN_V2_REWARD_KEY_RELEASE_KEY_MESSAGE,
        ADMIN_V2_REWARD_KEY_RELEASE_REASON_MESSAGE,
        ADMIN_V2_REWARD_KEY_NEVER_REFUSED_MESSAGE,
        ADMIN_V2_REWARD_KEY_ALREADY_RELEASED_MESSAGE,
        ADMIN_V2_REWARD_KEY_RELEASE_BY_ASKER_MESSAGE,
        ADMIN_V2_REWARD_KEY_PAID_MESSAGE,
        ADMIN_V2_REWARD_KEY_SCHEDULED_MESSAGE,
      ];
      expect(new Set(words).size).toBe(words.length);
    });
  });

  describe('two releases of one key at once', () => {
    it('exactly one wins, even when both pass every read before either writes; the other answers 409 REWARD_KEY_ALREADY_RELEASED', async () => {
      const h = harness();
      h.refused('admin-reward:race');
      const second = {
        id: 'acct-2',
        label: 'Accountant 2',
        role: 'accountant',
      };
      // Hold both in-transaction release reads until both have been made, so
      // neither sees the other's write and the unique index decides.
      const read = h.keys.releaseModel.findOne;
      const waiting: Array<() => void> = [];
      jest
        .spyOn(h.keys.releaseModel, 'findOne')
        .mockImplementation((filter, projection, options) => {
          const query = read(filter, projection, options);
          if (options?.session == null) return query;
          const held = {
            lean: () => held,
            session: () => held,
            exec: async () => {
              await new Promise<void>((resolve) => {
                waiting.push(resolve);
                if (waiting.length === 2) waiting.forEach((go) => go());
              });
              return query.exec();
            },
          };
          return held as never;
        });

      const outcomes = await Promise.allSettled([
        h.service.release(
          'admin-reward:race',
          REASON,
          APPROVER,
          HQ_ACCESS,
          NOW,
        ),
        h.service.release('admin-reward:race', REASON, second, HQ_ACCESS, NOW),
      ]);

      const won = outcomes.filter((o) => o.status === 'fulfilled');
      const lost = outcomes.filter(
        (o): o is PromiseRejectedResult => o.status === 'rejected',
      );
      expect(won).toHaveLength(1);
      expect(lost).toHaveLength(1);
      expect(lost[0].reason).toBeInstanceOf(HttpException);
      expect((lost[0].reason as HttpException).getStatus()).toBe(409);
      expect(bodyOf(lost[0].reason as HttpException)).toEqual({
        code: 'REWARD_KEY_ALREADY_RELEASED',
        message: ADMIN_V2_REWARD_KEY_ALREADY_RELEASED_MESSAGE,
      });
      expect(h.keys.releases).toHaveLength(1);
      expect(h.activity).toHaveLength(1);
    });

    it('exactly one wins when they simply run at once', async () => {
      const h = harness();
      h.refused('admin-reward:race-2');
      const second = {
        id: 'acct-2',
        label: 'Accountant 2',
        role: 'accountant',
      };

      const outcomes = await Promise.allSettled([
        h.service.release(
          'admin-reward:race-2',
          REASON,
          APPROVER,
          HQ_ACCESS,
          NOW,
        ),
        h.service.release(
          'admin-reward:race-2',
          REASON,
          second,
          HQ_ACCESS,
          NOW,
        ),
      ]);

      expect(outcomes.map((o) => o.status).sort()).toEqual([
        'fulfilled',
        'rejected',
      ]);
      expect(h.keys.releases).toHaveLength(1);
      expect(h.activity).toHaveLength(1);
    });
  });
});

/**
 * #5484 review MEDIUM, tripwire: the release proves "never paid" over the
 * reward records and the later payouts. A store whose member field a merge
 * may move or forward (`member-merge-collection-inventory.ts`) must be read
 * by the key alone, or a payment moved to the kept account is missed. If an
 * inventory row changes, or the proof starts filtering by member, this fails.
 */
describe('the release proof and the member merge inventory (#5484)', () => {
  const PROOF_STORES = [
    {
      field:
        'admin/wallets/schemas/wallet-adjustment.schema.ts::WalletAdjustment.user_id',
      model: 'walletAdjustmentModel',
    },
    {
      field:
        'admin/rewards/schemas/scheduled-reward.schema.ts::ScheduledReward.user_id',
      model: 'scheduledRewardModel',
    },
  ] as const;

  it.each(PROOF_STORES)(
    '$field: the proof never narrows it to the refused member when a merge can move it',
    async ({ field, model }) => {
      const row = MEMBER_MERGE_COLLECTION_INVENTORY.find(
        (entry) => entry.field === field,
      );
      expect(row).toBeDefined();
      const h = harness();
      h.refused('admin-reward:tripwire');

      await h.service.release(
        'admin-reward:tripwire',
        REASON,
        APPROVER,
        HQ_ACCESS,
        NOW,
      );

      const [filter] = h[model].findOne.mock.calls[0] as [Row];
      if (row!.disposition !== 'keep') {
        expect(filter).not.toHaveProperty('user_id');
      }
      // Today both are read by the key alone (review LOW-2 too).
      expect(filter).toEqual({ idempotency_key: 'admin-reward:tripwire' });
    },
  );

  it('the reward key rows say why they stay on the closed account and point at the key-global proof', () => {
    for (const field of [
      'admin/rewards/schemas/reward-key.schema.ts::RewardKeyRefusal.user_id',
      'admin/rewards/schemas/reward-key.schema.ts::RewardKeyRelease.user_id',
    ]) {
      const row = MEMBER_MERGE_COLLECTION_INVENTORY.find(
        (entry) => entry.field === field,
      );
      expect(row).toMatchObject({ disposition: 'keep', slice: null });
      expect(row!.why).toMatch(/every member/);
    }
  });
});
