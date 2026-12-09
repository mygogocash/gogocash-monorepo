import { ForbiddenException } from '@nestjs/common';
import { Types } from 'mongoose';

import {
  ADMIN_GEO_OUT_OF_SCOPE,
  type AdminGeoAccess,
} from 'src/admin/scope/admin-geo-scope';
import { WithdrawService } from './withdraw.service';
import { withStandInWithdrawReads } from './testing/stand-in-withdraw-reads';

const TH_ACCESS: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};

const EMPTY_ACCESS: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: [] },
  countrySet: [],
};

const USER_ID = '507f1f77bcf86cd799439011';

function findOneResult(value: unknown) {
  return Object.assign(Promise.resolve(value), {
    exec: () => Promise.resolve(value),
  });
}

function makeService(deps: {
  userModel?: { findOne: jest.Mock };
  userMyCashbackModel?: { findById: jest.Mock };
  feeRateModel?: { findOne: jest.Mock };
  conversionModel?: { aggregate: jest.Mock };
}) {
  const feeRateModel = deps.feeRateModel ?? {
    findOne: jest.fn().mockReturnValue({
      exec: jest.fn().mockResolvedValue({ max_cap: 100, system: 10 }),
    }),
  };
  const conversionModel = deps.conversionModel ?? {
    aggregate: jest.fn().mockResolvedValue([]),
  };
  return {
    conversionModel,
    feeRateModel,
    service: withStandInWithdrawReads(
      new WithdrawService(
        (deps.userModel ?? { findOne: jest.fn() }) as never,
        {} as never,
        feeRateModel as never,
        {} as never,
        conversionModel as never,
        {} as never,
        {} as never,
        {} as never,
        (deps.userMyCashbackModel ?? { findById: jest.fn() }) as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
      ),
    ),
  };
}

describe('WithdrawService admin-by-id geo scope', () => {
  it('blocks a Vietnam member balance for a Thailand country token', async () => {
    const aggregate = jest.fn();
    const { service, conversionModel } = makeService({
      conversionModel: { aggregate },
      userModel: {
        findOne: jest.fn().mockResolvedValue({
          _id: new Types.ObjectId(USER_ID),
          market: 'VN',
        }),
      },
    });

    await expect(service.checkWithdraw(USER_ID, TH_ACCESS)).rejects.toThrow(
      ADMIN_GEO_OUT_OF_SCOPE,
    );
    expect(conversionModel.aggregate).not.toHaveBeenCalled();
  });

  it('does not geo-block a customer or HQ balance read', async () => {
    const { service } = makeService({
      feeRateModel: {
        findOne: jest.fn().mockReturnValue({
          exec: jest.fn().mockResolvedValue(null),
        }),
      },
      userModel: {
        findOne: jest.fn().mockResolvedValue({
          _id: new Types.ObjectId(USER_ID),
          market: 'VN',
        }),
      },
    });

    await expect(service.checkWithdraw(USER_ID)).rejects.toThrow(
      'Withdrawals are temporarily unavailable',
    );
  });

  it('blocks withdraw-detail for an out-of-scope member', async () => {
    const { service, feeRateModel } = makeService({
      userModel: {
        findOne: jest.fn().mockReturnValue(
          findOneResult({
            _id: new Types.ObjectId(USER_ID),
            market: 'VN',
          }),
        ),
      },
    });

    await expect(
      service.listCheckWithdrawNew(USER_ID, TH_ACCESS),
    ).rejects.toThrow(ADMIN_GEO_OUT_OF_SCOPE);
    expect(feeRateModel.findOne).not.toHaveBeenCalled();
  });

  it('blocks an unlinked MyCashback detail for a country token', async () => {
    const { service, feeRateModel } = makeService({
      userModel: {
        findOne: jest.fn().mockReturnValue(findOneResult(null)),
      },
      userMyCashbackModel: {
        findById: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue({
            _id: new Types.ObjectId(USER_ID),
            email: 'unlinked@example.com',
          }),
        }),
      },
    });

    await expect(
      service.listCheckWithdrawNew(USER_ID, TH_ACCESS),
    ).rejects.toThrow(ForbiddenException);
    expect(feeRateModel.findOne).not.toHaveBeenCalled();
  });

  it('blocks MyCashback admin lookup for an out-of-scope member', async () => {
    const find = jest.fn();
    const { service } = makeService({
      userModel: {
        findOne: jest.fn().mockResolvedValue({
          _id: new Types.ObjectId(USER_ID),
          market: 'VN',
          mycashback_linked_ids: [new Types.ObjectId()],
        }),
      },
      userMyCashbackModel: { findById: jest.fn(), find } as never,
    });

    await expect(
      service.checkWithdrawMyCashback(USER_ID, undefined, TH_ACCESS),
    ).rejects.toThrow(ADMIN_GEO_OUT_OF_SCOPE);
    expect(find).not.toHaveBeenCalled();
  });

  it('returns the empty MyCashback snapshot for an in-scope unlinked member', async () => {
    const { service } = makeService({
      userModel: {
        findOne: jest.fn().mockResolvedValue({
          _id: new Types.ObjectId(USER_ID),
          market: 'TH',
        }),
      },
    });

    await expect(
      service.checkWithdrawMyCashback(USER_ID, undefined, TH_ACCESS),
    ).resolves.toEqual(
      expect.objectContaining({
        availableTHB: 0,
        myCashbackUserUnlinked: true,
      }),
    );
  });

  it('blocks empty country assignment from reading a member balance', async () => {
    const aggregate = jest.fn();
    const { service } = makeService({
      conversionModel: { aggregate },
      userModel: {
        findOne: jest.fn().mockResolvedValue({
          _id: new Types.ObjectId(USER_ID),
          market: 'TH',
        }),
      },
    });

    await expect(service.checkWithdraw(USER_ID, EMPTY_ACCESS)).rejects.toThrow(
      ADMIN_GEO_OUT_OF_SCOPE,
    );
    expect(aggregate).not.toHaveBeenCalled();
  });
});
