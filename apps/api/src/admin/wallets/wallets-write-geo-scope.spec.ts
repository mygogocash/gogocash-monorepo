import { ForbiddenException } from '@nestjs/common';

import {
  ADMIN_GEO_OUT_OF_SCOPE,
  type AdminGeoAccess,
} from '../scope/admin-geo-scope';
import { EXTRA_CASHBACK_OFFER_NAME } from './cashback-request-scope';
import { WalletsService } from './wallets.service';

const TH_ACCESS: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};

const EMPTY_ACCESS: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: [] },
  countrySet: [],
};

const USER_ID = '507f1f77bcf86cd799439011';
const ACTOR = { id: 'admin-1', label: 'ops@gogocash.co' };
const ADJUST = {
  amount: 10,
  currency: 'THB',
  reason: 'Correction',
  type: 'credit',
} as const;

function leanExec(value: unknown) {
  return {
    lean: () => ({
      exec: async () => value,
    }),
  };
}

describe('WalletsService leftover money-path write geo', () => {
  it('blocks a Vietnam wallet adjust for a Thailand country token', async () => {
    const startSession = jest.fn();
    const service = Object.create(WalletsService.prototype) as WalletsService;
    const stub = service as unknown as Record<string, unknown>;
    stub['userModel'] = {
      findById: jest.fn(() => leanExec({ _id: USER_ID, market: 'VN' })),
    };
    stub['connection'] = { startSession };

    await expect(
      service.adjust(USER_ID, ADJUST, ACTOR, 'idem-1', TH_ACCESS),
    ).rejects.toThrow(ADMIN_GEO_OUT_OF_SCOPE);
    expect(startSession).not.toHaveBeenCalled();
  });

  it('blocks an empty assignment from adjusting a wallet', async () => {
    const startSession = jest.fn();
    const service = Object.create(WalletsService.prototype) as WalletsService;
    const stub = service as unknown as Record<string, unknown>;
    stub['userModel'] = {
      findById: jest.fn(() => leanExec({ _id: USER_ID, market: 'TH' })),
    };
    stub['connection'] = { startSession };

    await expect(
      service.adjust(USER_ID, ADJUST, ACTOR, 'idem-1', EMPTY_ACCESS),
    ).rejects.toThrow(ForbiddenException);
    expect(startSession).not.toHaveBeenCalled();
  });

  it('blocks a Vietnam extra-cashback resolve for a Thailand country token', async () => {
    const findOneAndUpdate = jest.fn();
    const service = Object.create(WalletsService.prototype) as WalletsService;
    const stub = service as unknown as Record<string, unknown>;
    stub['conversionModel'] = {
      findOne: jest.fn(() => ({
        session: () =>
          leanExec({
            conversion_id: 4242,
            offer_name: EXTRA_CASHBACK_OFFER_NAME,
            user_id: USER_ID,
          }),
      })),
      findOneAndUpdate,
      countDocuments: jest.fn(),
    };
    stub['userModel'] = {
      findById: jest.fn(() => ({
        session: () => leanExec({ market: 'VN' }),
      })),
    };
    stub['connection'] = {
      startSession: async () => ({
        withTransaction: async (body: () => Promise<void>) => body(),
        endSession: async () => undefined,
      }),
    };

    await expect(
      service.resolveCashbackRequest(
        '4242',
        { action: 'approve' },
        ACTOR,
        TH_ACCESS,
      ),
    ).rejects.toThrow(ADMIN_GEO_OUT_OF_SCOPE);
    expect(findOneAndUpdate).not.toHaveBeenCalled();
  });
});
