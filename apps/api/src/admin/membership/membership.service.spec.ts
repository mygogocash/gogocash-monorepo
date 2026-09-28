import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  ValidationPipe,
} from '@nestjs/common';
import {
  MODULE_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from '@nestjs/common/constants';
import { model, Types } from 'mongoose';

import { RevenueCatConfigurationModule } from 'src/customer-billing/revenuecat-configuration.module';
import { REVENUECAT_OPTIONS } from 'src/customer-billing/revenuecat.types';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';

import { AdminModule } from '../admin.module';
import { MembershipQueryDto } from './dto/membership.dto';
import {
  GOGOPASS_TIER_LOCKED_MESSAGE,
  MEMBERSHIP_TIER_IN_USE_MESSAGE,
  MembershipService,
} from './membership.service';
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

describe('MembershipService GoGoPass tier guard', () => {
  const gogopassTierId = new Types.ObjectId();
  const otherTierId = new Types.ObjectId();
  let membershipTierModel: {
    findByIdAndDelete: jest.Mock;
    findByIdAndUpdate: jest.Mock;
  };
  let membershipModel: { exists: jest.Mock };

  function service(tierId: string | undefined = gogopassTierId.toHexString()) {
    return new MembershipService(
      {} as never,
      membershipTierModel as never,
      membershipModel as never,
      tierId === undefined ? undefined : ({ tierId } as never),
    );
  }

  beforeEach(() => {
    membershipTierModel = {
      findByIdAndDelete: jest.fn().mockReturnValue(query({ _id: otherTierId })),
      findByIdAndUpdate: jest
        .fn()
        .mockReturnValue(query({ _id: gogopassTierId, name: 'GoGoPass' })),
    };
    membershipModel = { exists: jest.fn().mockReturnValue(query(null)) };
  });

  it('refuses to delete the tier paid GoGoPass members are projected onto', async () => {
    await expect(
      service().deleteTier(gogopassTierId.toHexString()),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(
      service().deleteTier(gogopassTierId.toHexString()),
    ).rejects.toThrow(GOGOPASS_TIER_LOCKED_MESSAGE);
    expect(membershipTierModel.findByIdAndDelete).not.toHaveBeenCalled();
  });

  it('matches the configured tier id case-insensitively', async () => {
    await expect(
      service(gogopassTierId.toHexString().toUpperCase()).deleteTier(
        gogopassTierId.toHexString(),
      ),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('refuses to delete any tier a membership or entitlement period still references', async () => {
    membershipModel.exists.mockReturnValue(
      query({ _id: new Types.ObjectId() }),
    );

    await expect(
      service().deleteTier(otherTierId.toHexString()),
    ).rejects.toThrow(MEMBERSHIP_TIER_IN_USE_MESSAGE);
    expect(membershipModel.exists).toHaveBeenCalledWith({
      $or: [
        { tier_id: otherTierId },
        { 'provider_entitlement_periods.tier_id': otherTierId },
      ],
    });
    expect(membershipTierModel.findByIdAndDelete).not.toHaveBeenCalled();
  });

  it('still deletes an unused tier, with or without GoGoPass configured', async () => {
    await expect(
      service().deleteTier(otherTierId.toHexString()),
    ).resolves.toEqual({ deleted: true });
    await expect(
      service(undefined).deleteTier(otherTierId.toHexString()),
    ).resolves.toEqual({ deleted: true });
    await expect(
      service('').deleteTier(otherTierId.toHexString()),
    ).resolves.toEqual({ deleted: true });
    expect(membershipTierModel.findByIdAndDelete).toHaveBeenCalledTimes(3);
  });

  it('refuses to deactivate the GoGoPass tier', async () => {
    await expect(
      service().updateTier(gogopassTierId.toHexString(), { is_active: false }),
    ).rejects.toThrow(GOGOPASS_TIER_LOCKED_MESSAGE);
    expect(membershipTierModel.findByIdAndUpdate).not.toHaveBeenCalled();
  });

  it('allows other edits to the GoGoPass tier and deactivating other tiers', async () => {
    await service().updateTier(gogopassTierId.toHexString(), {
      name: 'GoGoPass',
      is_active: true,
    });
    await service().updateTier(otherTierId.toHexString(), {
      is_active: false,
    });
    expect(membershipTierModel.findByIdAndUpdate).toHaveBeenCalledTimes(2);
  });
});

describe('MembershipService GoGoPass tier guard wiring', () => {
  // The options are @Optional, so a lost import would silently switch the
  // guard off rather than fail the boot.
  it('can see the configured tier: AdminModule provides REVENUECAT_OPTIONS', () => {
    expect(Reflect.getMetadata(MODULE_METADATA.IMPORTS, AdminModule)).toContain(
      RevenueCatConfigurationModule,
    );
    const injected = (
      (Reflect.getMetadata(SELF_DECLARED_DEPS_METADATA, MembershipService) as
        Array<{ index: number; param: unknown }> | undefined) ?? []
    ).map((dep) => dep.param);
    expect(injected).toContain(REVENUECAT_OPTIONS);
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
