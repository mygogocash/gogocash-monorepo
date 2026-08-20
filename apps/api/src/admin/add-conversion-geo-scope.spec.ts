import { ForbiddenException } from '@nestjs/common';

import { AdminService } from './admin.service';
import { CONVERSION_MERCHANT_ORDER_CLAIMS_READY_FLAG } from 'src/quest-task-engine/merchant-order-claim';
import {
  ADMIN_GEO_MINTING_HQ_ONLY,
  type AdminGeoAccess,
} from './scope/admin-geo-scope';

const TH_ACCESS: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};

const INPUT = {
  offer_id: 1001,
  user: '507f1f77bcf86cd799439011',
  sale_amount: 500,
  payout: 25,
  currency: 'THB',
  order_id: 'order-9',
};

describe('addManualConversion leftover minting geo', () => {
  const prior = process.env[CONVERSION_MERCHANT_ORDER_CLAIMS_READY_FLAG];

  beforeAll(() => {
    process.env[CONVERSION_MERCHANT_ORDER_CLAIMS_READY_FLAG] = 'true';
  });

  afterAll(() => {
    if (prior === undefined) {
      delete process.env[CONVERSION_MERCHANT_ORDER_CLAIMS_READY_FLAG];
    } else {
      process.env[CONVERSION_MERCHANT_ORDER_CLAIMS_READY_FLAG] = prior;
    }
  });

  it('blocks a country token before looking up the member', async () => {
    const service = Object.create(AdminService.prototype) as AdminService;
    const findById = jest.fn();
    (service as unknown as Record<string, unknown>)['userModel'] = { findById };

    await expect(
      service.addManualConversion(
        INPUT,
        { id: 'admin-1', label: 'ops' },
        TH_ACCESS,
      ),
    ).rejects.toThrow(ADMIN_GEO_MINTING_HQ_ONLY);
    expect(findById).not.toHaveBeenCalled();
  });

  it('blocks an empty country assignment', async () => {
    const service = Object.create(AdminService.prototype) as AdminService;

    await expect(
      service.addManualConversion(
        INPUT,
        { id: 'admin-1', label: 'ops' },
        { scope: { kind: 'country', countryCodes: [] }, countrySet: [] },
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});
