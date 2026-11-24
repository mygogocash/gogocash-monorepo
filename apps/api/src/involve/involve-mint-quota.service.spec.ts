import { Test } from '@nestjs/testing';

import { OpsAlertService } from 'src/ops-alert/ops-alert.service';
import { MongoInvolveMintQuotaAdapter } from './involve-mint-quota.mongo.adapter';
import { InvolveMintQuotaService } from './involve-mint-quota.service';
import { INVOLVE_MINT_QUOTA_RATIONED_CODE } from './involve-mint-quota.policy';
import { InvolveMintQuotaPort } from './involve-mint-quota.port';

describe('InvolveMintQuotaService (#2258)', () => {
  const userId = '507f1f77bcf86cd799439011';
  let service: InvolveMintQuotaService;
  let find: jest.Mock;
  let aggregate: jest.Mock;
  let distinct: jest.Mock;
  let dispatch: jest.Mock;

  beforeEach(async () => {
    find = jest.fn().mockReturnValue({
      select: () => ({
        lean: () => ({ exec: () => Promise.resolve([]) }),
      }),
    });
    aggregate = jest.fn().mockResolvedValue([]);
    distinct = jest.fn().mockResolvedValue([]);
    dispatch = jest.fn().mockResolvedValue({ status: 'sent' });

    const moduleRef = await Test.createTestingModule({
      providers: [
        InvolveMintQuotaService,
        {
          provide: InvolveMintQuotaPort,
          useFactory: () =>
            new MongoInvolveMintQuotaAdapter({
              find,
              aggregate,
              distinct,
            } as never),
        },
        { provide: OpsAlertService, useValue: { dispatch } },
      ],
    }).compile();
    service = moduleRef.get(InvolveMintQuotaService);
    delete process.env.INVOLVE_MINT_QUOTA_CAP;
  });

  it('allows a mint while utilisation is below the high-water mark', async () => {
    await expect(service.assertAllows(userId, 1)).resolves.toBeUndefined();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('refuses a top mint that would starve floors above high water', async () => {
    process.env.INVOLVE_MINT_QUOTA_CAP = '10';
    process.env.INVOLVE_MINT_QUOTA_HIGH_WATER_PCT = '80';
    find.mockReturnValue({
      select: () => ({
        lean: () => ({
          exec: () =>
            Promise.resolve(
              Array.from({ length: 9 }, () => ({ user_id: userId })),
            ),
        }),
      }),
    });
    aggregate.mockResolvedValue([{ _id: userId, n: 6 }]);
    distinct.mockResolvedValue([1, 2, 3, 4, 5, 6]);

    await expect(service.assertAllows(userId, 99)).rejects.toMatchObject({
      response: { code: INVOLVE_MINT_QUOTA_RATIONED_CODE },
    });
    expect(dispatch).toHaveBeenCalled();
  });

  it('surfaces rolling use without rationing', async () => {
    const snap = await service.snapshot();
    expect(snap.cap).toBe(1000);
    expect(snap.used).toBe(0);
    expect(snap.rationing).toBe(false);
    expect(snap.window_days).toBe(30);
  });
});
