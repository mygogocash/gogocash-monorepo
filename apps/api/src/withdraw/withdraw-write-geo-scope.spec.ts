import { ForbiddenException } from '@nestjs/common';
import { Types } from 'mongoose';

import {
  ADMIN_GEO_OUT_OF_SCOPE,
  type AdminGeoAccess,
} from 'src/admin/scope/admin-geo-scope';
import { WithdrawService } from './withdraw.service';

const TH_ACCESS: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};

const EMPTY_ACCESS: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: [] },
  countrySet: [],
};

const USER_ID = '507f1f77bcf86cd799439011';
const WITHDRAW_ID = '507f1f77bcf86cd799439012';
const ACTOR = { id: 'admin-1', label: 'ops@gogocash.co' };

function makeService(userMarket: string | null) {
  const findOneAndUpdate = jest.fn();
  const service = Object.create(WithdrawService.prototype) as WithdrawService;
  const stub = service as unknown as Record<string, unknown>;
  stub['userModel'] = {
    findById: jest.fn(() => ({
      lean: jest
        .fn()
        .mockResolvedValue(userMarket ? { market: userMarket } : null),
    })),
  };
  stub['withdrawModel'] = {
    findById: jest.fn().mockResolvedValue({
      _id: new Types.ObjectId(WITHDRAW_ID),
      method: 'crypto',
      status: 'pending',
      user_id: new Types.ObjectId(USER_ID),
      withdraw_mode: 'auto',
    }),
    findOneAndUpdate,
  };
  return { findOneAndUpdate, service };
}

describe('WithdrawService leftover money-path write geo', () => {
  it('blocks a Vietnam withdrawal approval for a Thailand country token', async () => {
    const { findOneAndUpdate, service } = makeService('VN');

    await expect(
      service.approveWithdrawRequest(WITHDRAW_ID, ACTOR, TH_ACCESS),
    ).rejects.toThrow(ADMIN_GEO_OUT_OF_SCOPE);
    expect(findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('blocks an empty assignment from approving a withdrawal', async () => {
    const { findOneAndUpdate, service } = makeService('TH');

    await expect(
      service.approveWithdrawRequest(WITHDRAW_ID, ACTOR, EMPTY_ACCESS),
    ).rejects.toThrow(ForbiddenException);
    expect(findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('blocks a Vietnam mark-paid for a Thailand country token', async () => {
    const { findOneAndUpdate, service } = makeService('VN');

    await expect(
      service.markWithdrawPaid(
        WITHDRAW_ID,
        {
          acknowledged_amount: 10,
          acknowledged_chain: 'CELO',
          acknowledged_currency: 'USDT',
          acknowledged_recipient: `0x${'a'.repeat(40)}`,
          tx_hash: `0x${'b'.repeat(64)}`,
        },
        ACTOR,
        TH_ACCESS,
      ),
    ).rejects.toThrow(ADMIN_GEO_OUT_OF_SCOPE);
    expect(findOneAndUpdate).not.toHaveBeenCalled();
  });
});
