import {
  ADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_CODE,
  ADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_MESSAGE,
  adminV2MembershipTierInUseMessage,
} from '@gogocash/contracts';
import {
  type ArgumentsHost,
  BadRequestException,
  ConflictException,
  Logger,
  NotFoundException,
  ValidationPipe,
} from '@nestjs/common';
import { model, Types } from 'mongoose';
import { MongoError, MongoServerError } from 'mongodb';

import { SanitisedExceptionFilter } from 'src/common/sanitised-exception.filter';
import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';
import {
  createRevenueCatOptions,
  GOGOPASS_LAUNCH_PRODUCT_IDS,
} from 'src/customer-billing/revenuecat.options';

import { HQ_ACCESS } from '../scope/admin-geo-scope';
import { MembershipQueryDto } from './dto/membership.dto';
import {
  MongoTransactionAdapter,
  mongoSessionOf,
} from 'src/data-access/transaction.mongo.adapter';
import { MembershipService } from './membership.service';
import { MongoMembershipAdapter } from './membership.mongo.adapter';
import { MembershipTierSchema } from './schemas/membership-tier.schema';
import { MembershipSchema } from './schemas/membership.schema';

function query(result: unknown) {
  const chain = {
    populate: jest.fn(),
    session: jest.fn(),
    lean: jest.fn(),
    exec: jest.fn().mockResolvedValue(result),
  };
  chain.populate.mockReturnValue(chain);
  chain.session.mockReturnValue(chain);
  chain.lean.mockReturnValue(chain);
  return chain;
}

/** `updateOne(...).exec()` as Mongoose answers it. */
function updated(matchedCount: number) {
  return {
    exec: jest.fn().mockResolvedValue({
      acknowledged: true,
      matchedCount,
      modifiedCount: matchedCount,
      upsertedCount: 0,
      upsertedId: null,
    }),
  };
}

/** `deleteOne(...).exec()` as Mongoose answers it. */
function deleted(deletedCount: number) {
  return {
    exec: jest.fn().mockResolvedValue({ acknowledged: true, deletedCount }),
  };
}

/** The server's WriteConflict, as the driver raises it in a transaction. */
function writeConflict() {
  return new MongoServerError({
    code: 112,
    codeName: 'WriteConflict',
    errmsg: 'WriteConflict',
    errorLabels: ['TransientTransactionError'],
  });
}

/**
 * A session whose `withTransaction` acts as the driver's: it answers with the
 * body's value, and runs the body again after a TransientTransactionError.
 */
function transactionSession() {
  return {
    withTransaction: jest.fn(async (work: () => Promise<unknown>) => {
      let lastError: unknown;
      for (let attempt = 0; attempt < 3; attempt += 1) {
        try {
          return await work();
        } catch (error) {
          if (
            !(error instanceof MongoError) ||
            !error.hasErrorLabel('TransientTransactionError')
          ) {
            throw error;
          }
          lastError = error;
        }
      }
      throw lastError;
    }),
    endSession: jest.fn().mockResolvedValue(undefined),
  };
}

describe('MembershipService tier assignment boundary', () => {
  const userId = new Types.ObjectId();
  const tierId = new Types.ObjectId();
  let session: ReturnType<typeof transactionSession>;
  let membershipTierModel: {
    db: { startSession: jest.Mock };
    findById: jest.Mock;
    updateOne: jest.Mock;
  };
  let membershipModel: { exists: jest.Mock; findOneAndUpdate: jest.Mock };
  let service: MembershipService;

  beforeEach(() => {
    session = transactionSession();
    membershipTierModel = {
      db: { startSession: jest.fn().mockResolvedValue(session) },
      // Today's tier read stays faked, so a regression to it fails on
      // behaviour, not on a missing method.
      findById: jest.fn().mockReturnValue(query({ _id: tierId })),
      updateOne: jest.fn().mockReturnValue(updated(1)),
    };
    membershipModel = {
      exists: jest.fn().mockReturnValue(query(null)),
      findOneAndUpdate: jest.fn().mockReturnValue(
        query({
          user_id: userId,
          tier_id: tierId,
          tier_assignment_started_at: new Date('2026-07-17T12:00:00.000Z'),
        }),
      ),
    };
    service = new MembershipService(
      new MongoMembershipAdapter(
        {} as never,
        membershipTierModel as never,
        membershipModel as never,
      ),
      {} as never,
      createRevenueCatOptions({}),
      new MongoTransactionAdapter(membershipTierModel.db as never),
    );
  });

  it('defaults new membership tier assignments to the document creation time', () => {
    const path = MembershipSchema.path('tier_assignment_started_at');
    expect(path).toBeDefined();
    expect(path.options.required).toBe(true);
    expect(typeof path.options.default).toBe('function');

    const before = Date.now();
    const MembershipModel = model(
      `MembershipBoundary_${before}`,
      MembershipSchema,
    );
    const document = new MembershipModel({
      user_id: userId,
      tier_id: tierId,
      start_date: new Date('2026-07-01T00:00:00.000Z'),
      end_date: new Date('2026-07-31T23:59:59.999Z'),
    });
    const after = Date.now();
    const value = document.get('tier_assignment_started_at');
    expect(value).toBeInstanceOf(Date);
    expect(value.getTime()).toBeGreaterThanOrEqual(before);
    expect(value.getTime()).toBeLessThanOrEqual(after);
    expect(document.get('source')).toBe('admin');
  });

  it('keeps the tier fence a hidden number in the schema (#4367)', () => {
    const path = MembershipTierSchema.path('assignment_fence');
    expect(path).toBeDefined();
    expect(path.instance).toBe('Number');
    expect(path.options.select).toBe(false);
  });

  it('atomically advances the boundary only when the stored tier differs', async () => {
    await expect(
      service.changeTier(userId.toHexString(), tierId.toHexString(), HQ_ACCESS),
    ).resolves.toMatchObject({ tier_id: tierId });

    expect(membershipModel.findOneAndUpdate).toHaveBeenCalledWith(
      { user_id: userId, source: { $in: ['admin', null] } },
      [
        {
          $set: {
            tier_id: tierId,
            tier_assignment_started_at: {
              $cond: [
                { $eq: ['$tier_id', tierId] },
                '$tier_assignment_started_at',
                '$$NOW',
              ],
            },
          },
        },
      ],
      { returnDocument: 'after', updatePipeline: true, session },
    );
  });

  it('preserves a same-tier missing boundary for the guarded migration to own', async () => {
    await service.changeTier(
      userId.toHexString(),
      tierId.toHexString(),
      HQ_ACCESS,
    );

    const pipeline = membershipModel.findOneAndUpdate.mock.calls[0]?.[1];
    expect(pipeline[0].$set.tier_assignment_started_at.$cond[1]).toBe(
      '$tier_assignment_started_at',
    );
    expect(
      JSON.stringify(pipeline[0].$set.tier_assignment_started_at),
    ).not.toContain('$ifNull');
  });

  it('cancels only an admin-owned or legacy membership', async () => {
    await service.cancelMembership(
      userId.toHexString(),
      'customer request',
      HQ_ACCESS,
    );

    expect(membershipModel.findOneAndUpdate).toHaveBeenCalledWith(
      { user_id: userId, source: { $in: ['admin', null] } },
      {
        $set: expect.objectContaining({
          cancellation_reason: 'customer request',
          status: 'cancelled',
        }),
      },
      { returnDocument: 'after' },
    );
  });

  it.each(['changeTier', 'cancelMembership'] as const)(
    '%s refuses to mutate a provider-managed membership',
    async (operation) => {
      membershipModel.findOneAndUpdate.mockReturnValue(query(null));
      membershipModel.exists.mockReturnValue(
        query({ _id: new Types.ObjectId() }),
      );

      const result =
        operation === 'changeTier'
          ? service.changeTier(
              userId.toHexString(),
              tierId.toHexString(),
              HQ_ACCESS,
            )
          : service.cancelMembership(
              userId.toHexString(),
              'customer request',
              HQ_ACCESS,
            );

      await expect(result).rejects.toBeInstanceOf(ConflictException);
      expect(session.endSession).toHaveBeenCalledTimes(
        operation === 'changeTier' ? 1 : 0,
      );
    },
  );

  it('retains the not-found response when no membership exists', async () => {
    membershipModel.findOneAndUpdate.mockReturnValue(query(null));
    membershipModel.exists.mockReturnValue(query(null));

    await expect(
      service.cancelMembership(
        userId.toHexString(),
        'customer request',
        HQ_ACCESS,
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('writes the tier fence in the assignment transaction before the membership (#4367)', async () => {
    await service.changeTier(
      userId.toHexString(),
      tierId.toHexString(),
      HQ_ACCESS,
    );

    expect(membershipTierModel.updateOne).toHaveBeenCalledWith(
      { _id: tierId },
      { $inc: { assignment_fence: 1 } },
      { session, timestamps: false },
    );
    expect(
      membershipTierModel.updateOne.mock.invocationCallOrder[0],
    ).toBeLessThan(
      membershipModel.findOneAndUpdate.mock.invocationCallOrder[0],
    );
    expect(membershipModel.findOneAndUpdate.mock.calls[0][2]).toEqual({
      returnDocument: 'after',
      updatePipeline: true,
      session,
    });
    expect(session.endSession).toHaveBeenCalledTimes(1);
  });

  it('answers 404 and writes no membership when the tier was deleted first (#4367)', async () => {
    membershipTierModel.updateOne.mockReturnValue(updated(0));

    const error = await service
      .changeTier(userId.toHexString(), tierId.toHexString(), HQ_ACCESS)
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(NotFoundException);
    expect((error as NotFoundException).message).toBe(
      `Tier ${tierId.toHexString()} not found`,
    );
    expect(membershipModel.findOneAndUpdate).not.toHaveBeenCalled();
    expect(session.endSession).toHaveBeenCalledTimes(1);
  });

  it('refuses a fence result without matchedCount 1 as not found, and writes no membership (#4367)', async () => {
    membershipTierModel.updateOne.mockReturnValue({
      exec: jest.fn().mockResolvedValue({ acknowledged: false }),
    });

    await expect(
      service.changeTier(userId.toHexString(), tierId.toHexString(), HQ_ACCESS),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(membershipModel.findOneAndUpdate).not.toHaveBeenCalled();
    expect(session.endSession).toHaveBeenCalledTimes(1);
  });

  it('yields to a tier delete it overlaps: the rerun finds no tier (#4367)', async () => {
    membershipTierModel.updateOne
      .mockReturnValueOnce({
        exec: jest.fn().mockRejectedValue(writeConflict()),
      })
      .mockReturnValueOnce(updated(0));

    await expect(
      service.changeTier(userId.toHexString(), tierId.toHexString(), HQ_ACCESS),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(membershipTierModel.updateOne).toHaveBeenCalledTimes(2);
    expect(membershipModel.findOneAndUpdate).not.toHaveBeenCalled();
    expect(session.endSession).toHaveBeenCalledTimes(1);
  });

  it('answers 404 when the user has no membership, and still ends the session (#4367)', async () => {
    membershipModel.findOneAndUpdate.mockReturnValue(query(null));
    membershipModel.exists.mockReturnValue(query(null));

    const error = await service
      .changeTier(userId.toHexString(), tierId.toHexString(), HQ_ACCESS)
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(NotFoundException);
    expect((error as NotFoundException).message).toBe(
      `Membership for user ${userId.toHexString()} not found`,
    );
    expect(session.endSession).toHaveBeenCalledTimes(1);
  });
});

describe('MembershipService member list filters (#2887)', () => {
  let membershipModel: { find: jest.Mock; countDocuments: jest.Mock };
  let service: MembershipService;

  beforeEach(() => {
    const chain = {
      populate: jest.fn(),
      sort: jest.fn(),
      skip: jest.fn(),
      limit: jest.fn(),
      lean: jest.fn(),
      exec: jest.fn().mockResolvedValue([]),
    };
    for (const step of ['populate', 'sort', 'skip', 'limit', 'lean'] as const) {
      chain[step].mockReturnValue(chain);
    }
    membershipModel = {
      find: jest.fn().mockReturnValue(chain),
      countDocuments: jest
        .fn()
        .mockReturnValue({ exec: jest.fn().mockResolvedValue(0) }),
    };
    service = new MembershipService(
      new MongoMembershipAdapter(
        {} as never,
        {} as never,
        membershipModel as never,
      ),
      {} as never,
      createRevenueCatOptions({}),
      new MongoTransactionAdapter({} as never),
    );
  });

  it('lists every status when no status filter is sent', async () => {
    await service.getMembers({ page: '1', limit: '10' });
    expect(membershipModel.find.mock.calls[0][0]).not.toHaveProperty('status');
  });

  it('filters auto-renewing members on will_renew', async () => {
    await service.getMembers({ autoRenew: 'true' });
    expect(membershipModel.find.mock.calls[0][0]).toMatchObject({
      will_renew: true,
    });
  });

  it('treats a member without will_renew as not auto-renewing', async () => {
    await service.getMembers({ autoRenew: 'false' });
    expect(membershipModel.find.mock.calls[0][0]).toMatchObject({
      will_renew: { $ne: true },
    });
  });

  it('still takes a single status, and rejects a comma-separated list', async () => {
    await service.getMembers({ status: 'cancelled' });
    expect(membershipModel.find.mock.calls[0][0]).toMatchObject({
      status: 'cancelled',
    });

    await expect(
      service.getMembers({ status: 'active,paused,cancelled,expired' }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('returns an empty page for an admin with no assigned countries, whatever the filters', async () => {
    const result = await service.getMembers(
      { autoRenew: 'true', status: 'active' },
      { scope: { kind: 'country', countryCodes: [] }, countrySet: [] },
    );

    expect(result).toEqual({
      data: [],
      meta: { total: 0, page: 1, limit: 20, totalPages: 0 },
    });
    expect(membershipModel.find).not.toHaveBeenCalled();
  });
});

describe('MembershipService tier delete (#4367)', () => {
  // Fixed, with letters, so the letter-case check below means something.
  const tierId = new Types.ObjectId('65f0c0ffee1234567890abcd');
  /** The tier RevenueCat maps in most tests: another one. */
  const gogoPassTierId = new Types.ObjectId('65f0c0ffee1234567890abcf');
  const actor = { id: '65f0c0ffee1234567890abce', label: 'ops' };
  let session: ReturnType<typeof transactionSession>;
  let tierRead: ReturnType<typeof query>;
  let memberCount: { session: jest.Mock; exec: jest.Mock };
  let membershipTierModel: {
    db: { startSession: jest.Mock };
    findById: jest.Mock;
    deleteOne: jest.Mock;
  };
  let membershipModel: { countDocuments: jest.Mock };
  let appendRequired: jest.Mock;
  let recordedSessions: unknown[];
  let service: MembershipService;

  /** The service as the module builds it, with RevenueCat read from `env`. */
  function serviceWith(env: Record<string, string | undefined>) {
    return new MembershipService(
      new MongoMembershipAdapter(
        {} as never,
        membershipTierModel as never,
        membershipModel as never,
      ),
      { appendRequiredInTx: appendRequired } as never,
      createRevenueCatOptions(env),
      new MongoTransactionAdapter(membershipTierModel.db as never),
    );
  }

  beforeEach(() => {
    session = transactionSession();
    tierRead = query({
      _id: tierId,
      name: 'Plus',
      price: 199,
      currency: 'THB',
    });
    memberCount = { session: jest.fn(), exec: jest.fn().mockResolvedValue(0) };
    memberCount.session.mockReturnValue(memberCount);
    membershipTierModel = {
      db: { startSession: jest.fn().mockResolvedValue(session) },
      findById: jest.fn().mockReturnValue(tierRead),
      deleteOne: jest.fn().mockReturnValue(deleted(1)),
    };
    membershipModel = {
      countDocuments: jest.fn().mockReturnValue(memberCount),
    };
    recordedSessions = [];
    appendRequired = jest.fn(async (_entry: unknown, tx: unknown) => {
      if (tx && typeof tx === 'object' && 'kind' in tx) {
        recordedSessions.push(mongoSessionOf(tx as never));
      }
    });
    // RevenueCat maps another tier, so these tests delete an unmapped one.
    service = serviceWith({
      REVENUECAT_GOGOPASS_TIER_ID: gogoPassTierId.toHexString(),
    });
  });

  /** The delete's answer, or the error it was refused with. */
  function outcomeOf(id = tierId.toHexString()) {
    return service.deleteTier(id, actor).catch((caught: unknown) => caught);
  }

  /** True when `outcome` is OD1's refusal, exactly as the service throws it. */
  function expectRevenueCatRefusal(outcome: unknown) {
    expect(outcome).toBeInstanceOf(ConflictException);
    expect((outcome as ConflictException).getStatus()).toBe(409);
    expect((outcome as ConflictException).getResponse()).toEqual({
      code: ADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_CODE,
      message: ADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_MESSAGE,
    });
  }

  describe('OD1: the tier RevenueCat maps (founder, 3 Nov 2026, #4367 answer A)', () => {
    it('refuses it with 409 and the code even with no member on it, deletes nothing, records nothing and ends the session', async () => {
      service = serviceWith({
        REVENUECAT_GOGOPASS_TIER_ID: tierId.toHexString(),
      });
      memberCount.exec.mockResolvedValue(0);

      const outcome = await outcomeOf();

      expectRevenueCatRefusal(outcome);
      expect(tierRead.session).toHaveBeenCalledWith(session);
      expect(membershipTierModel.deleteOne).not.toHaveBeenCalled();
      expect(appendRequired).not.toHaveBeenCalled();
      expect(session.endSession).toHaveBeenCalledTimes(1);
    });

    it('checks it before the member count: members on the mapped tier still get this refusal, and nothing is counted', async () => {
      service = serviceWith({
        REVENUECAT_GOGOPASS_TIER_ID: tierId.toHexString(),
      });
      memberCount.exec.mockResolvedValue(3);

      const outcome = await outcomeOf();

      expectRevenueCatRefusal(outcome);
      expect(membershipModel.countDocuments).not.toHaveBeenCalled();
      expect(membershipTierModel.deleteOne).not.toHaveBeenCalled();
      expect(appendRequired).not.toHaveBeenCalled();
      expect(session.endSession).toHaveBeenCalledTimes(1);
    });

    it('answers 404, not the refusal, when the mapped tier does not exist', async () => {
      service = serviceWith({
        REVENUECAT_GOGOPASS_TIER_ID: tierId.toHexString(),
      });
      membershipTierModel.findById.mockReturnValue(query(null));

      const outcome = await outcomeOf();

      expect(outcome).toBeInstanceOf(NotFoundException);
      expect((outcome as NotFoundException).message).toBe(
        `Tier ${tierId.toHexString()} not found`,
      );
      expect(membershipTierModel.deleteOne).not.toHaveBeenCalled();
      expect(session.endSession).toHaveBeenCalledTimes(1);
    });

    /**
     * Every setting the switch-on branch of `createRevenueCatOptions` needs,
     * as production sets them. That branch reads the tier id on its own, so
     * options built with the switch off never run the code production uses.
     */
    const switchOn = {
      REVENUECAT_ENTITLEMENTS_ENABLED: 'true',
      REVENUECAT_SECRET_API_KEY: 'rc-secret-test-only',
      REVENUECAT_WEBHOOK_AUTHORIZATION: `Bearer ${'a'.repeat(64)}`,
      REVENUECAT_WEBHOOK_HMAC_SECRET: 'b'.repeat(64),
      REVENUECAT_GOGOPASS_PILOT_USER_IDS: '65f0c0ffee1234567890abd0',
      REVENUECAT_GOGOPASS_PRODUCT_IDS: GOGOPASS_LAUNCH_PRODUCT_IDS.join(','),
      REVENUECAT_ACCEPTED_ENVIRONMENT: 'production',
      REVENUECAT_RESTORE_BEHAVIOR: 'keep_original',
    };

    describe.each<[string, Record<string, string>, boolean]>([
      ['off', {}, false],
      ['on, as production runs it', switchOn, true],
    ])('with the RevenueCat switch %s', (_switch, switchEnv, enabled) => {
      /** The service with RevenueCat mapping `configured`, on this branch. */
      function mapping(configured: string) {
        const env = { ...switchEnv, REVENUECAT_GOGOPASS_TIER_ID: configured };
        // The factory took the branch this case names.
        expect(createRevenueCatOptions(env).enabled).toBe(enabled);
        return serviceWith(env);
      }

      it('refuses it', async () => {
        service = mapping(tierId.toHexString());

        expectRevenueCatRefusal(await outcomeOf());
        expect(membershipTierModel.deleteOne).not.toHaveBeenCalled();
      });

      it.each([
        [
          'an upper-case variable',
          tierId.toHexString().toUpperCase(),
          tierId.toHexString(),
        ],
        [
          'an upper-case request id',
          tierId.toHexString(),
          tierId.toHexString().toUpperCase(),
        ],
      ])(
        'matches the tier whatever the letter case: %s',
        async (_label, configured, requested) => {
          service = mapping(configured);

          expectRevenueCatRefusal(await outcomeOf(requested));
          expect(membershipTierModel.deleteOne).not.toHaveBeenCalled();
        },
      );
    });

    it('still deletes a tier no member is on when no RevenueCat tier is configured', async () => {
      service = serviceWith({});

      await expect(outcomeOf()).resolves.toEqual({ deleted: true });
      expect(membershipTierModel.deleteOne).toHaveBeenCalledWith(
        { _id: tierId },
        { session },
      );
      expect(appendRequired).toHaveBeenCalledTimes(1);
    });

    it('reaches the admin as a 409 with the code and the words, through the API filter', async () => {
      service = serviceWith({
        REVENUECAT_GOGOPASS_TIER_ID: tierId.toHexString(),
      });
      const outcome = await outcomeOf();
      const json = jest.fn();
      const status = jest.fn().mockReturnValue({ json });
      const path = `/admin/membership/tiers/${tierId.toHexString()}`;
      const host = {
        switchToHttp: () => ({
          getResponse: () => ({ status }),
          getRequest: () => ({ method: 'DELETE', url: path }),
        }),
      } as unknown as ArgumentsHost;
      const logged = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => {});
      try {
        new SanitisedExceptionFilter().catch(outcome, host);
      } finally {
        logged.mockRestore();
      }

      expect(status).toHaveBeenCalledWith(409);
      expect(json).toHaveBeenCalledWith({
        statusCode: 409,
        message: ADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_MESSAGE,
        code: 'MEMBERSHIP_TIER_REVENUECAT_MAPPED',
        timestamp: expect.any(String),
        path,
      });
    });
  });

  it('deletes a tier no active member is on, with one event in the same transaction', async () => {
    await expect(outcomeOf()).resolves.toEqual({ deleted: true });

    expect(tierRead.session).toHaveBeenCalledWith(session);
    expect(memberCount.session).toHaveBeenCalledWith(session);
    expect(membershipTierModel.deleteOne).toHaveBeenCalledWith(
      { _id: tierId },
      { session },
    );
    expect(appendRequired).toHaveBeenCalledTimes(1);
    expect(appendRequired).toHaveBeenCalledWith(
      {
        actor_type: 'admin',
        actor_id: '65f0c0ffee1234567890abce',
        actor_label: 'ops',
        action: 'membership_tier.deleted',
        entity_type: 'membership_tier',
        entity_id: tierId.toHexString(),
        summary: 'Deleted membership tier "Plus"',
        metadata: { name: 'Plus', price: 199, currency: 'THB' },
      },
      expect.objectContaining({ kind: 'transaction-token' }),
    );
    expect(recordedSessions).toEqual([session]);
    expect(session.endSession).toHaveBeenCalledTimes(1);
  });

  it('counts active memberships on the tier, GoGoPass rows included, between the read and the delete', async () => {
    await expect(outcomeOf()).resolves.toEqual({ deleted: true });

    expect(membershipModel.countDocuments).toHaveBeenCalledWith({
      tier_id: tierId,
      status: 'active',
    });
    const [read] = membershipTierModel.findById.mock.invocationCallOrder;
    const [count] = membershipModel.countDocuments.mock.invocationCallOrder;
    const [removal] = membershipTierModel.deleteOne.mock.invocationCallOrder;
    const [record] = appendRequired.mock.invocationCallOrder;
    expect(read).toBeLessThan(count);
    expect(count).toBeLessThan(removal);
    expect(removal).toBeLessThan(record);
  });

  it.each([1, 2])(
    'refuses with 409 while %i active members are on the tier, and deletes nothing',
    async (members) => {
      memberCount.exec.mockResolvedValue(members);

      const outcome = await outcomeOf();

      expect(outcome).toBeInstanceOf(ConflictException);
      expect((outcome as ConflictException).getResponse()).toMatchObject({
        statusCode: 409,
        message: adminV2MembershipTierInUseMessage(members),
      });
      expect(membershipTierModel.deleteOne).not.toHaveBeenCalled();
      expect(appendRequired).not.toHaveBeenCalled();
      expect(session.endSession).toHaveBeenCalledTimes(1);
    },
  );

  it('answers 404 before it counts when the tier does not exist', async () => {
    membershipTierModel.findById.mockReturnValue(query(null));
    memberCount.exec.mockResolvedValue(3);

    const outcome = await outcomeOf();

    expect(outcome).toBeInstanceOf(NotFoundException);
    expect((outcome as NotFoundException).message).toBe(
      `Tier ${tierId.toHexString()} not found`,
    );
    expect(membershipModel.countDocuments).not.toHaveBeenCalled();
    expect(membershipTierModel.deleteOne).not.toHaveBeenCalled();
    expect(appendRequired).not.toHaveBeenCalled();
    expect(session.endSession).toHaveBeenCalledTimes(1);
  });

  it('answers 404 and records nothing when the tier is gone by the time it deletes', async () => {
    membershipTierModel.deleteOne.mockReturnValue(deleted(0));

    expect(await outcomeOf()).toBeInstanceOf(NotFoundException);
    expect(appendRequired).not.toHaveBeenCalled();
    expect(session.endSession).toHaveBeenCalledTimes(1);
  });

  it('refuses with 409 when a member is assigned between its count and its delete', async () => {
    // changeTier wrote the tier row first, so the delete meets a
    // WriteConflict; the driver reruns the body, which now counts the member.
    membershipTierModel.deleteOne.mockReturnValueOnce({
      exec: jest.fn().mockRejectedValue(writeConflict()),
    });
    memberCount.exec.mockResolvedValueOnce(0).mockResolvedValueOnce(1);

    const outcome = await outcomeOf();

    expect(outcome).toBeInstanceOf(ConflictException);
    expect((outcome as ConflictException).message).toBe(
      adminV2MembershipTierInUseMessage(1),
    );
    expect(session.withTransaction).toHaveBeenCalledTimes(1);
    expect(membershipModel.countDocuments).toHaveBeenCalledTimes(2);
    expect(membershipTierModel.deleteOne).toHaveBeenCalledTimes(1);
    expect(appendRequired).not.toHaveBeenCalled();
    expect(session.endSession).toHaveBeenCalledTimes(1);
  });

  it('rethrows a labelled error that is not a MongoError, without a rerun, as the driver does', async () => {
    // The driver reruns only a MongoError labelled TransientTransactionError;
    // any other error aborts the transaction and is rethrown as it is.
    const lookalike = Object.assign(new Error('WriteConflict'), {
      code: 112,
      codeName: 'WriteConflict',
      errorLabels: ['TransientTransactionError'],
      hasErrorLabel: (label: string) => label === 'TransientTransactionError',
    });
    membershipTierModel.deleteOne.mockReturnValueOnce({
      exec: jest.fn().mockRejectedValue(lookalike),
    });

    expect(await outcomeOf()).toBe(lookalike);
    expect(membershipModel.countDocuments).toHaveBeenCalledTimes(1);
    expect(membershipTierModel.deleteOne).toHaveBeenCalledTimes(1);
    expect(appendRequired).not.toHaveBeenCalled();
    expect(session.endSession).toHaveBeenCalledTimes(1);
  });

  it('rethrows a MongoError that lacks the TransientTransactionError label, without a rerun, as the driver does', async () => {
    // sessions.js:592 continues the retry only for that label. A MongoError
    // carrying another label, UnknownTransactionCommitResult, is rethrown as
    // it is (sessions.js:598-602).
    const otherLabel = new MongoServerError({
      code: 50,
      codeName: 'MaxTimeMSExpired',
      errmsg: 'operation exceeded time limit',
      errorLabels: ['UnknownTransactionCommitResult'],
    });
    membershipTierModel.deleteOne.mockReturnValueOnce({
      exec: jest.fn().mockRejectedValue(otherLabel),
    });

    expect(otherLabel).toBeInstanceOf(MongoError);
    expect(otherLabel.hasErrorLabel('TransientTransactionError')).toBe(false);
    expect(await outcomeOf()).toBe(otherLabel);
    expect(membershipModel.countDocuments).toHaveBeenCalledTimes(1);
    expect(membershipTierModel.deleteOne).toHaveBeenCalledTimes(1);
    expect(appendRequired).not.toHaveBeenCalled();
    expect(session.endSession).toHaveBeenCalledTimes(1);
  });

  it('turns a raw duplicate key that leaves the run into DuplicateKeyError, its cause the store error, without a rerun (#6402 Part 21)', async () => {
    // The transaction port's rule (#6557): no service reads 11000. No write
    // of a tier delete meets a unique key, so this cannot happen there; the
    // answer stays a 500 either way.
    const duplicate = new MongoServerError({
      code: 11000,
      codeName: 'DuplicateKey',
      errmsg: 'E11000 duplicate key',
      errorLabels: ['UnknownTransactionCommitResult'],
    });
    membershipTierModel.deleteOne.mockReturnValueOnce({
      exec: jest.fn().mockRejectedValue(duplicate),
    });

    const outcome = await outcomeOf();

    expect(outcome).toBeInstanceOf(DuplicateKeyError);
    expect((outcome as DuplicateKeyError).cause).toBe(duplicate);
    expect(membershipTierModel.deleteOne).toHaveBeenCalledTimes(1);
    expect(appendRequired).not.toHaveBeenCalled();
    expect(session.endSession).toHaveBeenCalledTimes(1);
  });

  it('refuses a malformed tier id with 400 before it opens a session', async () => {
    const outcome = await outcomeOf('not-a-tier-id');

    expect(outcome).toBeInstanceOf(BadRequestException);
    expect((outcome as BadRequestException).message).toBe(
      'The tier id you provided is not valid.',
    );
    expect(membershipTierModel.db.startSession).not.toHaveBeenCalled();
  });
});

describe('MembershipQueryDto under the global validation pipe (#2887)', () => {
  const pipe = new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS);
  const metadata = { type: 'query' as const, metatype: MembershipQueryDto };

  it('accepts the auto-renew filter the admin Membership page sends', async () => {
    await expect(
      pipe.transform({ page: '1', autoRenew: 'false' }, metadata),
    ).resolves.toMatchObject({ autoRenew: 'false' });
  });

  it('rejects an auto-renew value that is not true or false', async () => {
    await expect(
      pipe.transform({ autoRenew: 'maybe' }, metadata),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('MembershipService tier create and edit, with their event (#3960)', () => {
  /*
   * #3960 (1 Nov ready check, item 2): a tier is a money setting (its price
   * and cashback bonus), so its save and its Platform activity event share one
   * transaction, as the delete's do (#4367): a lost event aborts the save, and
   * a save that fails records nothing.
   */
  const tierId = new Types.ObjectId('65f0c0ffee1234567890abcd');
  const actor = { id: '65f0c0ffee1234567890abce', label: 'ops' };
  let session: ReturnType<typeof transactionSession>;
  let appendRequired: jest.Mock;
  let recordedSessions: unknown[];
  let append: jest.Mock;

  beforeEach(() => {
    session = transactionSession();
    recordedSessions = [];
    appendRequired = jest.fn(async (_entry: unknown, tx: unknown) => {
      if (tx && typeof tx === 'object' && 'kind' in tx) {
        recordedSessions.push(mongoSessionOf(tx as never));
      }
    });
    append = jest.fn().mockResolvedValue(undefined);
  });

  function serviceOver(membershipTierModel: Record<string, unknown>) {
    const tierModel = {
      db: { startSession: jest.fn().mockResolvedValue(session) },
      ...membershipTierModel,
    };
    return new MembershipService(
      new MongoMembershipAdapter({} as never, tierModel as never, {} as never),
      { append, appendRequiredInTx: appendRequired } as never,
      createRevenueCatOptions({}),
      new MongoTransactionAdapter(tierModel.db as never),
    );
  }

  describe('createTier', () => {
    const created = {
      _id: tierId,
      toObject: () => ({
        _id: tierId,
        name: 'Gold',
        price: 99,
        currency: 'THB',
      }),
    };

    it('creates the tier and records membership_tier.created in one transaction', async () => {
      const create = jest.fn().mockResolvedValue([created]);
      const service = serviceOver({ create });

      await expect(
        service.createTier(
          { name: 'Gold', price: 99, currency: 'THB' } as never,
          actor,
        ),
      ).resolves.toEqual({
        _id: tierId,
        name: 'Gold',
        price: 99,
        currency: 'THB',
      });

      expect(create).toHaveBeenCalledWith(
        [{ name: 'Gold', price: 99, currency: 'THB' }],
        { session },
      );
      expect(appendRequired).toHaveBeenCalledTimes(1);
      expect(appendRequired).toHaveBeenCalledWith(
        {
          actor_type: 'admin',
          actor_id: actor.id,
          actor_label: 'ops',
          action: 'membership_tier.created',
          entity_type: 'membership_tier',
          entity_id: tierId.toHexString(),
          summary:
            'name (none) → Gold; price (none) → 99; currency (none) → THB',
          metadata: {
            changes: [
              { field: 'name', from: null, to: 'Gold' },
              { field: 'price', from: null, to: 99 },
              { field: 'currency', from: null, to: 'THB' },
            ],
          },
        },
        expect.objectContaining({ kind: 'transaction-token' }),
      );
      expect(recordedSessions).toEqual([session]);
      expect(append).not.toHaveBeenCalled();
      expect(session.withTransaction).toHaveBeenCalledTimes(1);
      expect(session.endSession).toHaveBeenCalledTimes(1);
    });

    it('fails the save when its event cannot be written, and still ends the session', async () => {
      const lost = new Error('activity insert failed');
      appendRequired.mockRejectedValue(lost);
      const create = jest.fn().mockResolvedValue([created]);
      const service = serviceOver({ create });

      await expect(
        service.createTier(
          { name: 'Gold', price: 99, currency: 'THB' } as never,
          actor,
        ),
      ).rejects.toBe(lost);

      // The create ran in the session the failed event aborts.
      expect(create).toHaveBeenCalledWith(expect.any(Array), { session });
      expect(session.endSession).toHaveBeenCalledTimes(1);
    });
  });

  describe('updateTier', () => {
    const stored = {
      _id: tierId,
      name: 'Plus',
      price: 199,
      currency: 'THB',
      is_active: true,
    };

    function tierModelWith(before: unknown, after: unknown) {
      const read = query(before);
      const write = query(after);
      return {
        read,
        write,
        model: {
          findById: jest.fn().mockReturnValue(read),
          findByIdAndUpdate: jest.fn().mockReturnValue(write),
        },
      };
    }

    it('reads, saves and records membership_tier.updated in one transaction', async () => {
      const tiers = tierModelWith(stored, { ...stored, price: 249 });
      const service = serviceOver(tiers.model);

      await expect(
        service.updateTier(tierId.toHexString(), { price: 249 }, actor),
      ).resolves.toEqual({ ...stored, price: 249 });

      expect(tiers.model.findById).toHaveBeenCalledWith(tierId);
      expect(tiers.read.session).toHaveBeenCalledWith(session);
      expect(tiers.model.findByIdAndUpdate).toHaveBeenCalledWith(
        tierId,
        { $set: { price: 249 } },
        { returnDocument: 'after', session },
      );
      expect(appendRequired).toHaveBeenCalledTimes(1);
      expect(appendRequired).toHaveBeenCalledWith(
        {
          actor_type: 'admin',
          actor_id: actor.id,
          actor_label: 'ops',
          action: 'membership_tier.updated',
          entity_type: 'membership_tier',
          entity_id: tierId.toHexString(),
          summary: 'price 199 → 249',
          metadata: { changes: [{ field: 'price', from: 199, to: 249 }] },
        },
        expect.objectContaining({ kind: 'transaction-token' }),
      );
      expect(recordedSessions).toEqual([session]);
      expect(append).not.toHaveBeenCalled();
      expect(session.withTransaction).toHaveBeenCalledTimes(1);
      expect(session.endSession).toHaveBeenCalledTimes(1);
    });

    it('records nothing for a save that changes nothing', async () => {
      const tiers = tierModelWith(stored, stored);
      const service = serviceOver(tiers.model);

      await expect(
        service.updateTier(tierId.toHexString(), { price: 199 }, actor),
      ).resolves.toEqual(stored);

      expect(tiers.model.findByIdAndUpdate).toHaveBeenCalledTimes(1);
      expect(appendRequired).not.toHaveBeenCalled();
      expect(append).not.toHaveBeenCalled();
    });

    it('fails the save when its event cannot be written, and still ends the session', async () => {
      const lost = new Error('activity insert failed');
      appendRequired.mockRejectedValue(lost);
      const tiers = tierModelWith(stored, { ...stored, price: 249 });
      const service = serviceOver(tiers.model);

      await expect(
        service.updateTier(tierId.toHexString(), { price: 249 }, actor),
      ).rejects.toBe(lost);

      expect(tiers.model.findByIdAndUpdate).toHaveBeenCalledWith(
        tierId,
        { $set: { price: 249 } },
        { returnDocument: 'after', session },
      );
      expect(session.endSession).toHaveBeenCalledTimes(1);
    });

    it('answers 404 with no write and no event when the tier does not exist', async () => {
      const tiers = tierModelWith(null, null);
      const service = serviceOver(tiers.model);

      await expect(
        service.updateTier(tierId.toHexString(), { price: 249 }, actor),
      ).rejects.toBeInstanceOf(NotFoundException);

      expect(tiers.model.findByIdAndUpdate).not.toHaveBeenCalled();
      expect(appendRequired).not.toHaveBeenCalled();
      expect(session.endSession).toHaveBeenCalledTimes(1);
    });

    it('answers 404 and records nothing when the tier is gone by the time it saves', async () => {
      const tiers = tierModelWith(stored, null);
      const service = serviceOver(tiers.model);

      await expect(
        service.updateTier(tierId.toHexString(), { price: 249 }, actor),
      ).rejects.toBeInstanceOf(NotFoundException);

      expect(appendRequired).not.toHaveBeenCalled();
    });
  });
});
