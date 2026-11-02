import { ConflictException } from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import { MARKET_FEE_RULE_REQUIRED_TO_UNPAUSE_MESSAGE } from '@gogocash/contracts';

import { AdminActivityService } from '../admin/activity/admin-activity.service';
import { CountriesService } from '../countries/countries.service';
import { LegalDocument } from '../legal-documents/schemas/legal-document.schema';
import { FeeRate } from '../withdraw/schemas/feeRate.schema';
import { MarketAvailabilityService } from './market-availability.service';
import { MarketAvailabilityEntry } from './schemas/market-availability.schema';

const ACTOR = { id: 'admin-1', label: 'ops' };

function leanExec(result: unknown) {
  return { lean: () => ({ exec: async () => result }) };
}

describe('MarketAvailabilityService.applyPatch', () => {
  const find = jest.fn();
  const updateOne = jest.fn();
  const feeFindOne = jest.fn();
  const legalFind = jest.fn();
  const append = jest.fn();

  beforeEach(() => {
    find.mockReset();
    updateOne.mockReset();
    feeFindOne.mockReset();
    legalFind.mockReset();
    append.mockReset();
    find.mockReturnValue(leanExec([]));
    updateOne.mockResolvedValue({ acknowledged: true });
    legalFind.mockReturnValue(leanExec([]));
    append.mockResolvedValue(undefined);
  });

  async function buildService() {
    const moduleRef = await Test.createTestingModule({
      providers: [
        MarketAvailabilityService,
        {
          provide: getModelToken(MarketAvailabilityEntry.name),
          useValue: { find, updateOne },
        },
        {
          provide: getModelToken(FeeRate.name),
          useValue: { findOne: feeFindOne },
        },
        {
          provide: getModelToken(LegalDocument.name),
          useValue: { find: legalFind },
        },
        { provide: AdminActivityService, useValue: { append } },
        {
          provide: CountriesService,
          useValue: {
            list: jest.fn().mockResolvedValue({
              countries: [
                { iso2: 'TH', fee_lane: 'THB' },
                { iso2: 'VN', fee_lane: 'USD' },
                { iso2: 'PH', fee_lane: 'USD' },
                { iso2: 'LA', fee_lane: 'USD' },
                { iso2: 'ID', fee_lane: 'USD' },
                { iso2: 'SG', fee_lane: 'USD' },
                { iso2: 'MY', fee_lane: 'USD' },
                { iso2: 'MM', fee_lane: 'USD' },
              ],
            }),
            assertRegistered: jest.fn(async (iso2: string) => iso2),
          },
        },
      ],
    }).compile();
    return moduleRef.get(MarketAvailabilityService);
  }

  it('applyPatch > given VN unpause and no authored region rule > then writes via usd-lane-default', async () => {
    feeFindOne.mockReturnValue(leanExec({}));
    const service = await buildService();

    await service.applyPatch({ market: 'VN', withdrawalsEnabled: true }, ACTOR);

    expect(updateOne).toHaveBeenCalledTimes(1);
    expect(append).toHaveBeenCalledTimes(1);
    const view = await service.getView();
    expect(view.readiness.find((row) => row.market === 'VN')).toMatchObject({
      feeRule: 'lane-default',
      feeRuleCurrency: 'USD',
    });
  });

  it('applyPatch > given unpause for a non-USD-lane non-home market with no rule > then 409', async () => {
    feeFindOne.mockReturnValue(leanExec({}));
    const moduleRef = await Test.createTestingModule({
      providers: [
        MarketAvailabilityService,
        {
          provide: getModelToken(MarketAvailabilityEntry.name),
          useValue: {
            find: jest.fn().mockReturnValue(leanExec([])),
            updateOne,
          },
        },
        {
          provide: getModelToken(FeeRate.name),
          useValue: { findOne: feeFindOne },
        },
        {
          provide: getModelToken(LegalDocument.name),
          useValue: { find: jest.fn().mockReturnValue(leanExec([])) },
        },
        {
          provide: AdminActivityService,
          useValue: { append },
        },
        {
          provide: CountriesService,
          useValue: {
            list: jest.fn().mockResolvedValue({
              countries: [
                { iso2: 'TH', fee_lane: 'THB' },
                // Exotic fee_lane so neither region nor usd-lane-default applies.
                { iso2: 'XX', fee_lane: 'EUR' },
              ],
            }),
            assertRegistered: jest.fn(async (iso2: string) => iso2),
          },
        },
      ],
    }).compile();
    const service = moduleRef.get(MarketAvailabilityService);

    await expect(
      service.applyPatch({ market: 'XX', withdrawalsEnabled: true }, ACTOR),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(
      service.applyPatch({ market: 'XX', withdrawalsEnabled: true }, ACTOR),
    ).rejects.toThrow(MARKET_FEE_RULE_REQUIRED_TO_UNPAUSE_MESSAGE);
    expect(updateOne).not.toHaveBeenCalled();
  });

  it('applyPatch > given VN unpause and a USD region rule > then writes', async () => {
    feeFindOne.mockReturnValue(
      leanExec({
        withdraw_regions: [
          {
            countryCode: 'VN',
            currency: 'USD',
            feeWithdraw: 1,
            minimumWithdraw: 5,
          },
        ],
      }),
    );
    const service = await buildService();

    await service.applyPatch({ market: 'VN', withdrawalsEnabled: true }, ACTOR);

    expect(updateOne).toHaveBeenCalledTimes(1);
    expect(append).toHaveBeenCalledTimes(1);
  });

  it('applyPatch > given MM unpause and USD 1 / min 5 > then writes', async () => {
    feeFindOne.mockReturnValue(
      leanExec({
        withdraw_regions: [
          {
            countryCode: 'MM',
            currency: 'USD',
            feeWithdraw: 1,
            minimumWithdraw: 5,
          },
        ],
      }),
    );
    const service = await buildService();

    await service.applyPatch({ market: 'MM', withdrawalsEnabled: true }, ACTOR);

    expect(updateOne).toHaveBeenCalledTimes(1);
  });

  it('applyPatch > given TH unpause > then writes (fee rule not-required)', async () => {
    feeFindOne.mockReturnValue(leanExec({}));
    const service = await buildService();

    await service.applyPatch({ market: 'TH', withdrawalsEnabled: true }, ACTOR);

    expect(updateOne).toHaveBeenCalledTimes(1);
  });

  it('applyPatch > given VN pause and no fee rule > then writes', async () => {
    feeFindOne.mockReturnValue(leanExec({}));
    const service = await buildService();

    await service.applyPatch(
      { market: 'VN', withdrawalsEnabled: false },
      ACTOR,
    );

    expect(updateOne).toHaveBeenCalledTimes(1);
  });

  it('applyPatch > given VN launch and no fee rule > then writes (launch stays advisory)', async () => {
    feeFindOne.mockReturnValue(leanExec({}));
    const service = await buildService();

    await service.applyPatch({ market: 'VN', launched: true }, ACTOR);

    expect(updateOne).toHaveBeenCalledTimes(1);
  });

  it('applyPatch > given holdReason change > appends market_availability.hold_reason_changed', async () => {
    feeFindOne.mockReturnValue(leanExec({}));
    find.mockReturnValue(
      leanExec([{ market: 'VN', hold_reason: 'old reason' }]),
    );
    const service = await buildService();

    await service.applyPatch({ market: 'VN', holdReason: 'new reason' }, ACTOR);

    expect(append).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'market_availability.hold_reason_changed',
        metadata: {
          market: 'VN',
          changes: [
            { field: 'hold_reason', from: 'old reason', to: 'new reason' },
          ],
        },
      }),
    );
  });

  it('applyPatch > close with holdReason > puts reason on launch_changed (#3960)', async () => {
    feeFindOne.mockReturnValue(leanExec({}));
    find.mockReturnValue(
      leanExec([
        {
          market: 'VN',
          launched: true,
          withdrawals_enabled: true,
          hold_reason: '',
        },
      ]),
    );
    const service = await buildService();

    await service.applyPatch(
      { market: 'VN', launched: false, holdReason: 'KYC review' },
      ACTOR,
    );

    expect(append).toHaveBeenCalledTimes(1);
    expect(append).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'market_availability.launch_changed',
        metadata: {
          market: 'VN',
          changes: [
            { field: 'launched', from: true, to: false },
            { field: 'hold_reason', from: null, to: 'KYC review' },
          ],
        },
      }),
    );
  });

  it('applyPatch > pause withdrawals with holdReason > puts reason on withdrawals_changed (#3960)', async () => {
    feeFindOne.mockReturnValue(leanExec({}));
    find.mockReturnValue(
      leanExec([
        {
          market: 'VN',
          launched: true,
          withdrawals_enabled: true,
          hold_reason: 'prior',
        },
      ]),
    );
    const service = await buildService();

    await service.applyPatch(
      {
        market: 'VN',
        withdrawalsEnabled: false,
        holdReason: 'partner outage',
      },
      ACTOR,
    );

    expect(append).toHaveBeenCalledTimes(1);
    expect(append).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'market_availability.withdrawals_changed',
        metadata: {
          market: 'VN',
          changes: [
            { field: 'withdrawals_enabled', from: true, to: false },
            { field: 'hold_reason', from: 'prior', to: 'partner outage' },
          ],
        },
      }),
    );
  });
});
