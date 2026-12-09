import { Types } from 'mongoose';

import {
  ADMIN_V2_REWARD_ALREADY_PAID_MESSAGE,
  ADMIN_V2_REWARD_BAD_SCHEDULED_ID_MESSAGE,
  ADMIN_V2_REWARD_CANCEL_REASON_MESSAGE,
  ADMIN_V2_REWARD_HQ_ONLY_MESSAGE,
  ADMIN_V2_REWARD_NOT_SCHEDULED_MESSAGE,
  ADMIN_V2_REWARD_SCHEDULED_NOT_FOUND_MESSAGE,
} from '@gogocash/contracts';

import { HQ_ACCESS, type AdminGeoAccess } from '../scope/admin-geo-scope';
import { ScheduledRewardCancelService } from './scheduled-reward-cancel.service';
import { MongoScheduledRewardCancelAdapter } from './scheduled-reward-cancel.mongo.adapter';
import { ScheduledRewardSchema } from './schemas/scheduled-reward.schema';

/**
 * #3504 S2b (BE-12): cancel a later payout before it pays,
 * POST /admin/rewards/scheduled/:id/cancel, against
 * packages/contracts/src/admin-v2-rewards.ts. A transaction undoes its
 * writes when its body throws, as Mongo does. Every test runs with the three
 * reward switches unset: a cancel needs none of them.
 */

type Row = Record<string, unknown>;
type FakeSession = {
  inTransaction: boolean;
  withTransaction: (body: () => Promise<void>) => Promise<void>;
  endSession: () => Promise<void>;
};
type FakeQuery = {
  lean: () => FakeQuery;
  session: (session: unknown) => FakeQuery;
  exec: () => Promise<unknown>;
};

const NOW = new Date('2026-11-03T03:00:00.000Z');
const MINUTE = 60_000;
const ACTOR = { id: 'admin-9', label: 'Admin B', role: 'superadmin' };
const TH_ACCESS: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};
const SWITCHES = [
  'REWARD_SCHEDULE_ENABLED',
  'REWARD_GRANT_WALLET_ADJUSTMENT_ENABLED',
  'REWARD_CONVERSION_IDEMPOTENCY_INDEX_READY',
] as const;

/** `.lean()` and `.session()` return the query; `.exec()` reads. */
function query(read: () => unknown): FakeQuery {
  const chain: FakeQuery = {
    lean: () => chain,
    session: () => chain,
    exec: async () => read(),
  };
  return chain;
}

function harness() {
  const payouts: Row[] = [];
  const members = new Map<string, Row>();
  const activity: Array<{ row: Row; inTransaction: boolean }> = [];
  const payoutWrites: Array<{
    filter: Row;
    update: Row;
    inTransaction: boolean;
  }> = [];
  const sameId = (a: unknown, b: unknown) => String(a) === String(b);
  const scheduledRewardModel = {
    findOneAndUpdate: jest.fn(
      (filter: Row, update: Row, options: { session?: FakeSession } = {}) => ({
        lean: () => ({
          exec: async () => {
            payoutWrites.push({
              filter,
              update,
              inTransaction: options.session?.inTransaction === true,
            });
            const stored = payouts.find(
              (row) =>
                sameId(row._id, filter._id) &&
                (filter.status === undefined || row.status === filter.status),
            );
            if (!stored) return null;
            Object.assign(stored, (update.$set as Row | undefined) ?? {});
            for (const field of Object.keys(
              (update.$unset as Row | undefined) ?? {},
            )) {
              delete stored[field];
            }
            return { ...stored };
          },
        }),
      }),
    ),
    findOne: jest.fn((filter: Row) =>
      query(() => {
        const hit = payouts.find((row) => sameId(row._id, filter._id));
        return hit ? { ...hit } : null;
      }),
    ),
  };
  const userModel = {
    findOne: jest.fn((filter: Row) =>
      query(() => {
        const stored = members.get(String(filter._id));
        return stored ? { _id: filter._id, ...stored } : null;
      }),
    ),
  };
  const adminActivity = {
    appendRequired: jest.fn(async (row: Row, session?: FakeSession) => {
      activity.push({ row, inTransaction: session?.inTransaction === true });
    }),
  };
  const connection = {
    startSession: jest.fn(async () => {
      const session: FakeSession = {
        inTransaction: false,
        withTransaction: async (body) => {
          const saved = {
            payouts: payouts.map((row) => ({ ...row })),
            activity: activity.length,
          };
          session.inTransaction = true;
          try {
            await body();
          } catch (error) {
            payouts.splice(0, payouts.length, ...saved.payouts);
            activity.length = saved.activity;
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
  const service = new ScheduledRewardCancelService(
    new MongoScheduledRewardCancelAdapter(
      scheduledRewardModel as never,
      userModel as never,
      connection as never,
      adminActivity as never,
    ),
  );
  const member = (fields: Row = { username: 'somchai.k' }): string => {
    const id = new Types.ObjectId().toHexString();
    members.set(id, { market: 'TH', ...fields });
    return id;
  };
  /** A later payout as the reward list keeps it: 500.00 THB, a prize, due 10 minutes after NOW. */
  const payout = (user: string, fields: Row = {}): Row => {
    const stored: Row = {
      _id: new Types.ObjectId(),
      user_id: new Types.ObjectId(user),
      idempotency_key: 'later-key-1',
      idempotency_effect_hash: 'a'.repeat(64),
      reward_kind: 'prize',
      reason: 'October quest, 2nd place',
      reference: 'QUEST-OCT-2',
      amount_minor: 50_000,
      currency: 'THB',
      pay_at: new Date(NOW.getTime() + 10 * MINUTE),
      status: 'scheduled',
      admin_id: 'admin-7',
      admin_name: 'Admin A',
      attempts: 0,
      ...fields,
    };
    payouts.push(stored);
    return stored;
  };
  return {
    service,
    member,
    payout,
    payouts,
    activity,
    payoutWrites,
    adminActivity,
    connection,
  };
}

const saved: Record<string, string | undefined> = {};
beforeAll(() => {
  for (const name of SWITCHES) saved[name] = process.env[name];
});
beforeEach(() => {
  for (const name of SWITCHES) delete process.env[name];
});
afterAll(() => {
  for (const name of SWITCHES) {
    if (saved[name] === undefined) delete process.env[name];
    else process.env[name] = saved[name];
  }
});

describe('ScheduledRewardCancelService.cancel (#3504 S2b)', () => {
  it('a scheduled payout > cancelled with when, who and the trimmed reason, its lease dropped, one reward.schedule_cancelled row in the same transaction, and its list row answered', async () => {
    const h = harness();
    const user = h.member();
    const kept = h.payout(user, {
      lease_token: 'stale-worker',
      lease_expires_at: new Date(NOW.getTime() - MINUTE),
    });

    const answer = await h.service.cancel(
      String(kept._id),
      '  Wrong amount; sent again as 57.00.  ',
      ACTOR,
      HQ_ACCESS,
      NOW,
    );

    expect(answer).toEqual({
      given_at: null,
      user_id: user,
      username: 'somchai.k',
      reward_kind: 'prize',
      amount: 500,
      currency: 'THB',
      reason: 'October quest, 2nd place',
      reference: 'QUEST-OCT-2',
      given_by: 'Admin A',
      source: 'scheduled_reward',
      source_id: String(kept._id),
      status: 'cancelled',
      scheduled_id: String(kept._id),
      pay_at: '2026-11-03T03:10:00.000Z',
      cancelled_at: '2026-11-03T03:00:00.000Z',
      cancelled_by: 'Admin B',
      cancel_reason: 'Wrong amount; sent again as 57.00.',
    });
    expect(h.payouts[0]).toMatchObject({
      status: 'cancelled',
      cancelled_at: NOW,
      cancelled_by: 'Admin B',
      cancelled_by_id: 'admin-9',
      cancel_reason: 'Wrong amount; sent again as 57.00.',
    });
    expect(h.payouts[0].lease_token).toBeUndefined();
    expect(h.payouts[0].lease_expires_at).toBeUndefined();
    expect(h.payoutWrites).toEqual([
      expect.objectContaining({
        filter: { _id: kept._id, status: 'scheduled' },
        inTransaction: true,
      }),
    ]);
    expect(h.activity).toEqual([
      {
        row: expect.objectContaining({
          actor_type: 'admin',
          actor_id: 'admin-9',
          actor_label: 'Admin B',
          action: 'reward.schedule_cancelled',
          entity_type: 'scheduled_reward',
          entity_id: String(kept._id),
          metadata: expect.objectContaining({
            scheduled_id: String(kept._id),
            user_id: user,
            amount: 500,
            currency: 'THB',
            cancel_reason: 'Wrong amount; sent again as 57.00.',
            given_by_id: 'admin-7',
          }),
        }),
        inTransaction: true,
      },
    ]);
  });

  it('works with every reward switch unset, also for a payout whose time passed while it waits to pay late', async () => {
    const h = harness();
    const waiting = h.payout(h.member({}), {
      pay_at: new Date(NOW.getTime() - 30 * MINUTE),
    });

    await expect(
      h.service.cancel(String(waiting._id), 'Not owed', ACTOR, HQ_ACCESS, NOW),
    ).resolves.toMatchObject({
      status: 'cancelled',
      username: null,
      pay_at: '2026-11-03T02:30:00.000Z',
    });
    expect(h.payouts[0]).toMatchObject({ status: 'cancelled' });
  });

  it('reads the id in either case', async () => {
    const h = harness();
    const kept = h.payout(h.member());

    await expect(
      h.service.cancel(
        String(kept._id).toUpperCase(),
        'Not owed',
        ACTOR,
        HQ_ACCESS,
        NOW,
      ),
    ).resolves.toMatchObject({ scheduled_id: String(kept._id) });
  });

  it('a reason of exactly 200 characters after trimming is taken', async () => {
    const h = harness();
    const kept = h.payout(h.member());

    await h.service.cancel(
      String(kept._id),
      ` ${'x'.repeat(200)} `,
      ACTOR,
      HQ_ACCESS,
      NOW,
    );

    expect(h.payouts[0]).toMatchObject({
      status: 'cancelled',
      cancel_reason: 'x'.repeat(200),
    });
  });
});

describe("ScheduledRewardCancelService.cancel: refusals, in the contract's order (#3504 S2b)", () => {
  it('a country-scoped admin > 403 "Minting stays HQ-only." before the id or the reason is read, nothing read or written', async () => {
    const h = harness();

    await expect(
      h.service.cancel('not-an-id', '', ACTOR, TH_ACCESS, NOW),
    ).rejects.toMatchObject({
      status: 403,
      message: ADMIN_V2_REWARD_HQ_ONLY_MESSAGE,
    });
    expect(h.connection.startSession).not.toHaveBeenCalled();
  });

  it.each<[string, unknown]>([
    ['absent', undefined],
    ['empty', ''],
    ['23 hex characters', '665f0c0ffee0e0000000001'],
    ['25 hex characters', '665f0c0ffee0e000000000011'],
    ['24 characters, not hex', '665f0c0ffee0e000000000zz'],
  ])(
    'an id that is %s > 400 with the contract words, before the reason, nothing read',
    async (_label, id) => {
      const h = harness();

      await expect(
        h.service.cancel(id, '', ACTOR, HQ_ACCESS, NOW),
      ).rejects.toMatchObject({
        status: 400,
        message: ADMIN_V2_REWARD_BAD_SCHEDULED_ID_MESSAGE,
      });
      expect(h.connection.startSession).not.toHaveBeenCalled();
    },
  );

  it.each<[string, unknown]>([
    ['absent', undefined],
    ['not text', 42],
    ['blank', '   '],
    ['201 characters', 'x'.repeat(201)],
  ])(
    'a reason that is %s > 400 with the contract words, nothing written',
    async (_label, reason) => {
      const h = harness();
      const kept = h.payout(h.member());

      await expect(
        h.service.cancel(String(kept._id), reason, ACTOR, HQ_ACCESS, NOW),
      ).rejects.toMatchObject({
        status: 400,
        message: ADMIN_V2_REWARD_CANCEL_REASON_MESSAGE,
      });
      expect(h.payouts[0]).toMatchObject({ status: 'scheduled' });
      expect(h.connection.startSession).not.toHaveBeenCalled();
    },
  );

  it('an unknown id > 404 with the contract words, nothing written', async () => {
    const h = harness();

    await expect(
      h.service.cancel(
        new Types.ObjectId().toHexString(),
        'Not owed',
        ACTOR,
        HQ_ACCESS,
        NOW,
      ),
    ).rejects.toMatchObject({
      status: 404,
      message: ADMIN_V2_REWARD_SCHEDULED_NOT_FOUND_MESSAGE,
    });
    expect(h.activity).toEqual([]);
  });

  it('a paid payout > 409 REWARD_ALREADY_PAID, never cancelled, nothing written', async () => {
    const h = harness();
    const paid = h.payout(h.member(), {
      status: 'paid',
      record_id: new Types.ObjectId(),
      settled_at: NOW,
    });

    await expect(
      h.service.cancel(String(paid._id), 'Too late', ACTOR, HQ_ACCESS, NOW),
    ).rejects.toMatchObject({
      status: 409,
      response: {
        code: 'REWARD_ALREADY_PAID',
        message: ADMIN_V2_REWARD_ALREADY_PAID_MESSAGE,
      },
    });
    expect(h.payouts[0]).toMatchObject({ status: 'paid' });
    expect(h.payouts[0].cancelled_at).toBeUndefined();
    expect(h.activity).toEqual([]);
  });

  it.each(['cancelled', 'not_given', 'failed'])(
    'a %s payout > 409 REWARD_NOT_SCHEDULED, left as it was, nothing written',
    async (status) => {
      const h = harness();
      const done = h.payout(h.member(), { status });

      await expect(
        h.service.cancel(String(done._id), 'Again', ACTOR, HQ_ACCESS, NOW),
      ).rejects.toMatchObject({
        status: 409,
        response: {
          code: 'REWARD_NOT_SCHEDULED',
          message: ADMIN_V2_REWARD_NOT_SCHEDULED_MESSAGE,
        },
      });
      expect(h.payouts[0]).toMatchObject({ status });
      expect(h.activity).toEqual([]);
    },
  );

  it('a cancel whose audit row fails writes nothing: the payout stays scheduled', async () => {
    const h = harness();
    const kept = h.payout(h.member());
    h.adminActivity.appendRequired.mockRejectedValueOnce(
      new Error('audit write failed'),
    );

    await expect(
      h.service.cancel(String(kept._id), 'Not owed', ACTOR, HQ_ACCESS, NOW),
    ).rejects.toThrow('audit write failed');
    expect(h.payouts[0]).toMatchObject({ status: 'scheduled' });
    expect(h.payouts[0].cancelled_at).toBeUndefined();
  });
});

describe('the payout schema keeps the cancel fields (#3504 S2b)', () => {
  it('declares cancelled_at, cancelled_by, cancelled_by_id and cancel_reason, so strict mode keeps them on the update', () => {
    expect(ScheduledRewardSchema.path('cancelled_at')?.instance).toBe('Date');
    expect(ScheduledRewardSchema.path('cancelled_by')?.instance).toBe('String');
    expect(ScheduledRewardSchema.path('cancelled_by_id')?.instance).toBe(
      'String',
    );
    expect(ScheduledRewardSchema.path('cancel_reason')?.instance).toBe(
      'String',
    );
  });
});
