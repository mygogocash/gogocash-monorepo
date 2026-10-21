import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  ValidationPipe,
} from '@nestjs/common';
import { model, Types } from 'mongoose';

import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';

import { MembershipQueryDto } from './dto/membership.dto';
import { MembershipService } from './membership.service';
import { MembershipSchema } from './schemas/membership.schema';

function query(result: unknown) {
  const chain = {
    populate: jest.fn(),
    lean: jest.fn(),
    exec: jest.fn().mockResolvedValue(result),
  };
  chain.populate.mockReturnValue(chain);
  chain.lean.mockReturnValue(chain);
  return chain;
}

describe('MembershipService tier assignment boundary', () => {
  const userId = new Types.ObjectId();
  const tierId = new Types.ObjectId();
  let membershipTierModel: { findById: jest.Mock };
  let membershipModel: { exists: jest.Mock; findOneAndUpdate: jest.Mock };
  let service: MembershipService;

  beforeEach(() => {
    membershipTierModel = {
      findById: jest.fn().mockReturnValue(query({ _id: tierId })),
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
      {} as never,
      membershipTierModel as never,
      membershipModel as never,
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

  it('atomically advances the boundary only when the stored tier differs', async () => {
    await expect(
      service.changeTier(userId.toHexString(), tierId.toHexString()),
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
      { returnDocument: 'after', updatePipeline: true },
    );
  });

  it('preserves a same-tier missing boundary for the guarded migration to own', async () => {
    await service.changeTier(userId.toHexString(), tierId.toHexString());

    const pipeline = membershipModel.findOneAndUpdate.mock.calls[0]?.[1];
    expect(pipeline[0].$set.tier_assignment_started_at.$cond[1]).toBe(
      '$tier_assignment_started_at',
    );
    expect(
      JSON.stringify(pipeline[0].$set.tier_assignment_started_at),
    ).not.toContain('$ifNull');
  });

  it('cancels only an admin-owned or legacy membership', async () => {
    await service.cancelMembership(userId.toHexString(), 'customer request');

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
          ? service.changeTier(userId.toHexString(), tierId.toHexString())
          : service.cancelMembership(userId.toHexString(), 'customer request');

      await expect(result).rejects.toBeInstanceOf(ConflictException);
    },
  );

  it('retains the not-found response when no membership exists', async () => {
    membershipModel.findOneAndUpdate.mockReturnValue(query(null));
    membershipModel.exists.mockReturnValue(query(null));

    await expect(
      service.cancelMembership(userId.toHexString(), 'customer request'),
    ).rejects.toBeInstanceOf(NotFoundException);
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
      {} as never,
      {} as never,
      membershipModel as never,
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
