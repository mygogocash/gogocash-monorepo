import { ForbiddenException } from '@nestjs/common';
import { Types } from 'mongoose';

import { AdminService } from './admin.service';
import {
  ADMIN_GEO_OUT_OF_SCOPE,
  type AdminGeoAccess,
} from './scope/admin-geo-scope';

const TH_ACCESS: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};

const EMPTY_ACCESS: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: [] },
  countrySet: [],
};

const WITHDRAW_ID = '507f1f77bcf86cd799439012';
const USER_ID = '507f1f77bcf86cd799439011';
const ACTOR = { id: 'admin-1', label: 'ops@gogocash.co' };

function chain(value: unknown) {
  const query = {
    exec: jest.fn().mockResolvedValue(value),
    lean: jest.fn(),
    session: jest.fn(),
  };
  query.lean.mockReturnValue(query);
  query.session.mockReturnValue(query);
  return query;
}

function makeService(userMarket: string | null) {
  const findOneAndUpdate = jest.fn();
  const service = Object.create(AdminService.prototype) as AdminService;
  const stub = service as unknown as Record<string, unknown>;
  stub['withdrawModel'] = {
    findById: jest.fn().mockReturnValue(
      chain({
        _id: new Types.ObjectId(WITHDRAW_ID),
        method: 'bank_transfer',
        status: 'pending',
        user_id: new Types.ObjectId(USER_ID),
      }),
    ),
    findOneAndUpdate,
  };
  stub['userModel'] = {
    findById: jest
      .fn()
      .mockReturnValue(chain(userMarket ? { market: userMarket } : null)),
  };
  stub['connection'] = {
    startSession: async () => ({
      withTransaction: async (body: () => Promise<void>) => body(),
      endSession: async () => undefined,
    }),
  };
  return { findOneAndUpdate, service };
}

describe('AdminService leftover withdraw write geo', () => {
  it('blocks a Vietnam bank-transfer reject for a Thailand country token', async () => {
    const { findOneAndUpdate, service } = makeService('VN');

    await expect(
      service.updateRequestWithdraw(
        {
          id: WITHDRAW_ID,
          rejection_reason: 'Name mismatch',
          status: 'rejected',
        },
        undefined as never,
        ACTOR,
        TH_ACCESS,
      ),
    ).rejects.toThrow(ADMIN_GEO_OUT_OF_SCOPE);
    expect(findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('blocks an empty assignment from updating a withdrawal', async () => {
    const { findOneAndUpdate, service } = makeService('TH');

    await expect(
      service.updateRequestWithdraw(
        {
          id: WITHDRAW_ID,
          rejection_reason: 'Name mismatch',
          status: 'rejected',
        },
        undefined as never,
        ACTOR,
        EMPTY_ACCESS,
      ),
    ).rejects.toThrow(ForbiddenException);
    expect(findOneAndUpdate).not.toHaveBeenCalled();
  });
});
