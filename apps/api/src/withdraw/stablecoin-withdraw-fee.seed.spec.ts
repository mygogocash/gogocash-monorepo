import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';

import {
  STABLECOIN_MINIMUM_WITHDRAW_USD,
  STABLECOIN_WITHDRAW_FEE_USD,
  usdLaneCountryCodes,
} from '@gogocash/contracts';

import { FeeRate } from './schemas/feeRate.schema';
import { STABLECOIN_WITHDRAW_FEE_SEED_PORT_PROVIDER } from './stablecoin-withdraw-fee-seed.mongo.adapter';
import {
  hasUsdRegion,
  StablecoinWithdrawFeeSeed,
  usdLaneRule,
} from './stablecoin-withdraw-fee.seed';

describe('StablecoinWithdrawFeeSeed', () => {
  const findOne = jest.fn();
  const updateOne = jest.fn();
  const feeRateId = new Types.ObjectId();

  beforeEach(() => {
    findOne.mockReset();
    updateOne.mockReset();
  });

  async function buildService() {
    const moduleRef = await Test.createTestingModule({
      providers: [
        StablecoinWithdrawFeeSeed,
        STABLECOIN_WITHDRAW_FEE_SEED_PORT_PROVIDER,
        {
          provide: getModelToken(FeeRate.name),
          useValue: { findOne, updateOne },
        },
      ],
    }).compile();
    return moduleRef.get(StablecoinWithdrawFeeSeed);
  }

  it('usdLaneCountryCodes > then is VN PH LA ID SG MY MM, never TH', () => {
    expect([...usdLaneCountryCodes()]).toEqual([
      'VN',
      'PH',
      'LA',
      'ID',
      'SG',
      'MY',
      'MM',
    ]);
    expect(usdLaneCountryCodes()).not.toContain('TH');
  });

  it('seedUsdLaneRules > given no FeeRate document > then writes nothing', async () => {
    findOne.mockReturnValue({ lean: () => ({ exec: async () => null }) });
    const service = await buildService();
    await service.seedUsdLaneRules();
    expect(updateOne).not.toHaveBeenCalled();
  });

  it('seedUsdLaneRules > given an empty region list > then pushes USD 1 / min 5 once per USD-lane country', async () => {
    findOne.mockReturnValue({
      lean: () => ({
        exec: async () => ({ _id: feeRateId, withdraw_regions: [] }),
      }),
    });
    updateOne.mockResolvedValue({ modifiedCount: 1 });
    const service = await buildService();
    await service.seedUsdLaneRules();
    expect(updateOne).toHaveBeenCalledTimes(usdLaneCountryCodes().length);
    expect(updateOne).toHaveBeenCalledWith(
      {
        _id: feeRateId,
        withdraw_regions: {
          $not: { $elemMatch: { countryCode: 'MM', currency: 'USD' } },
        },
      },
      { $push: { withdraw_regions: usdLaneRule('MM') } },
    );
    expect(usdLaneRule('VN')).toMatchObject({
      feeWithdraw: STABLECOIN_WITHDRAW_FEE_USD,
      minimumWithdraw: STABLECOIN_MINIMUM_WITHDRAW_USD,
      currency: 'USD',
    });
  });

  it('seedUsdLaneRules > given an HQ-authored PH USD row > then does not overwrite it', async () => {
    findOne.mockReturnValue({
      lean: () => ({
        exec: async () => ({
          _id: feeRateId,
          withdraw_regions: [
            {
              countryCode: 'PH',
              currency: 'USD',
              feeWithdraw: 2,
              minimumWithdraw: 10,
            },
          ],
        }),
      }),
    });
    updateOne.mockResolvedValue({ modifiedCount: 1 });
    const service = await buildService();
    await service.seedUsdLaneRules();
    const pushed = updateOne.mock.calls.map(
      (
        call: [
          {
            withdraw_regions: { $not: { $elemMatch: { countryCode: string } } };
          },
        ],
      ) => call[0].withdraw_regions.$not.$elemMatch.countryCode,
    );
    expect(pushed).not.toContain('PH');
    expect(
      hasUsdRegion(
        [
          {
            countryCode: 'PH',
            currency: 'USD',
            feeWithdraw: 2,
            minimumWithdraw: 10,
          },
        ],
        'PH',
      ),
    ).toBe(true);
  });
});
