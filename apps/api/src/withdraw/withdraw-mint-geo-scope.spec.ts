import { ForbiddenException } from '@nestjs/common';

import { WithdrawService } from './withdraw.service';
import { REWARD_CONVERSION_IDEMPOTENCY_INDEX_READY_FLAG } from './schemas/conversion.schema';
import {
  ADMIN_GEO_MINTING_HQ_ONLY,
  type AdminGeoAccess,
} from 'src/admin/scope/admin-geo-scope';

const TH_ACCESS: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};

const ACTOR = { id: 'admin-1', label: 'ops@gogocash.co' };

describe('WithdrawService leftover minting geo', () => {
  const prior = process.env[REWARD_CONVERSION_IDEMPOTENCY_INDEX_READY_FLAG];

  beforeAll(() => {
    process.env[REWARD_CONVERSION_IDEMPOTENCY_INDEX_READY_FLAG] = 'true';
  });

  afterAll(() => {
    if (prior === undefined) {
      delete process.env[REWARD_CONVERSION_IDEMPOTENCY_INDEX_READY_FLAG];
    } else {
      process.env[REWARD_CONVERSION_IDEMPOTENCY_INDEX_READY_FLAG] = prior;
    }
  });

  it('blocks country-token reward minting before looking up the member', async () => {
    const service = Object.create(WithdrawService.prototype) as WithdrawService;
    const findById = jest.fn();
    (service as unknown as Record<string, unknown>)['userModel'] = { findById };

    await expect(
      service.createConversionReward(
        {
          reward_type: 'quest',
          reward_amount: 100,
          reward_currency: 'THB',
          user: '507f1f77bcf86cd799439011',
        },
        'reward-command-2026-08-20-001',
        ACTOR,
        TH_ACCESS,
      ),
    ).rejects.toThrow(ADMIN_GEO_MINTING_HQ_ONLY);
    expect(findById).not.toHaveBeenCalled();
  });

  it('blocks a country token from rewriting the quest reward list', async () => {
    const service = Object.create(WithdrawService.prototype) as WithdrawService;
    const findOne = jest.fn();
    (service as unknown as Record<string, unknown>)['rewardListModel'] = {
      findOne,
    };

    await expect(
      service.createRewardList(
        { list: [{ rank: 1, reward: 1000, currency: 'THB' }] },
        TH_ACCESS,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(findOne).not.toHaveBeenCalled();
  });

  it('blocks a country token from running leftover quest reward minting', async () => {
    const service = Object.create(WithdrawService.prototype) as WithdrawService;
    const findOne = jest.fn();
    (service as unknown as Record<string, unknown>)['questModel'] = { findOne };

    await expect(
      service.adminAddRewardConversionForQuest(TH_ACCESS),
    ).rejects.toThrow(ADMIN_GEO_MINTING_HQ_ONLY);
    expect(findOne).not.toHaveBeenCalled();
  });
});
