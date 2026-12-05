import {
  ADMIN_GEO_OUT_OF_SCOPE,
  type AdminGeoAccess,
} from 'src/admin/scope/admin-geo-scope';
import { PointService } from './point.service';
import { MongoPointLedgerReadAdapter } from './point-ledger-read.mongo.adapter';

const TH_ACCESS: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};

const EMPTY_ACCESS: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: [] },
  countrySet: [],
};

const TH_USER = '507f1f77bcf86cd799439013';
const VN_USER = '507f1f77bcf86cd799439014';

function makeQuery(result: unknown) {
  return {
    populate: jest.fn().mockReturnValue({
      lean: jest.fn().mockResolvedValue(result),
    }),
  };
}

function makeConversionModel() {
  return {
    find: jest.fn().mockReturnValue({
      lean: jest.fn().mockResolvedValue([]),
    }),
  };
}

function makePointService(
  questModel: {
    find?: jest.Mock;
    findById?: jest.Mock;
  },
  userModel?: { find?: jest.Mock },
  conversionModel?: { find?: jest.Mock },
) {
  const users = (userModel ?? {}) as never;
  const conversions = (conversionModel ?? makeConversionModel()) as never;
  return new PointService(
    users,
    {} as never,
    conversions,
    {} as never,
    { capture: jest.fn() } as never,
    questModel as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    { record: jest.fn() } as never,
    new MongoPointLedgerReadAdapter(
      users,
      {} as never,
      conversions,
      {} as never,
      questModel as never,
    ),
  );
}

describe('PointService geo scope', () => {
  it('hides a Vietnam-only quest from a Thailand country token', async () => {
    const questModel = {
      find: jest.fn().mockReturnValue(
        makeQuery([
          {
            _id: 'th-quest',
            start_date: new Date('2099-01-01T00:00:00.000Z'),
            end_date: new Date('2099-02-01T00:00:00.000Z'),
            tasks: [
              {
                offer: {
                  offer_name: 'Shopee TH',
                  countries_iso: ['TH'],
                },
              },
            ],
          },
          {
            _id: 'vn-quest',
            start_date: new Date('2099-01-01T00:00:00.000Z'),
            end_date: new Date('2099-02-01T00:00:00.000Z'),
            tasks: [
              {
                offer: {
                  offer_name: 'Shopee VN',
                  countries_iso: ['VN'],
                },
              },
            ],
          },
          {
            _id: 'hq-only-quest',
            start_date: new Date('2099-01-01T00:00:00.000Z'),
            end_date: new Date('2099-02-01T00:00:00.000Z'),
            tasks: [],
          },
        ]),
      ),
    };
    const service = makePointService(questModel);

    const scoped = await service.getQuestAdmin(TH_ACCESS);
    expect(scoped.map((quest) => String(quest._id))).toEqual(['th-quest']);

    const hq = await service.getQuestAdmin();
    expect(hq.map((quest) => String(quest._id))).toEqual([
      'th-quest',
      'vn-quest',
      'hq-only-quest',
    ]);
  });

  it('blocks a Thailand token from reading a Vietnam quest leaderboard', async () => {
    const vnQuestId = '507f1f77bcf86cd799439011';
    const findById = jest.fn().mockReturnValue({
      populate: jest.fn().mockReturnThis(),
      lean: jest.fn().mockResolvedValue({
        _id: vnQuestId,
        tasks: [{ offer: { countries_iso: ['VN'] } }],
      }),
    });
    const service = makePointService({ findById });

    await expect(
      service.getQuestAdminLeaderboard(vnQuestId, TH_ACCESS),
    ).rejects.toThrow(ADMIN_GEO_OUT_OF_SCOPE);
  });

  it('keeps worldwide leaderboard ranks and hides out-of-scope emails', async () => {
    const questId = '507f1f77bcf86cd799439015';
    const findById = jest.fn().mockReturnValue({
      populate: jest.fn().mockReturnThis(),
      lean: jest.fn().mockResolvedValue({
        _id: questId,
        start_date: new Date('2026-06-01T00:00:00.000Z'),
        end_date: new Date('2026-06-30T00:00:00.000Z'),
        tasks: [{ offer: { countries_iso: ['TH'] } }],
        rewards: [{ rank: 1, reward: 1200, currency: 'THB' }],
      }),
    });
    const lean = jest.fn().mockResolvedValue([{ _id: TH_USER }]);
    const find = jest.fn().mockReturnValue({
      select: jest.fn().mockReturnValue({ lean }),
    });
    const service = makePointService({ findById }, { find });
    jest.spyOn(service, 'getQuestRankListOfPoint').mockResolvedValue([
      {
        user_id: VN_USER,
        username: 'vn',
        email: 'vn@gogocash.co',
        point: 500,
      },
      {
        user_id: TH_USER,
        username: 'th',
        email: 'th@gogocash.co',
        point: 300,
      },
    ] as never);

    const result = await service.getQuestAdminLeaderboard(questId, TH_ACCESS);

    expect(result.data).toEqual([
      expect.objectContaining({
        rank: 2,
        user_id: TH_USER,
        email: 'th@gogocash.co',
        reward: 0,
        payout_status: 'not_funded',
        payout_conversion_id: null,
      }),
    ]);
    expect(result.data.some((row) => row.user_id === VN_USER)).toBe(false);
    expect(find).toHaveBeenCalledWith(
      expect.objectContaining({
        market: { $in: ['TH', null] },
      }),
    );
  });

  // #5645 review, L1: an assignment with no country reads no worldwide
  // record, so a global quest is out of its scope, refused before any
  // leaderboard row is read.
  it('refuses an empty assignment a global quest and reads no leaderboard row', async () => {
    const questId = '507f1f77bcf86cd799439016';
    const findById = jest.fn().mockReturnValue({
      populate: jest.fn().mockReturnThis(),
      lean: jest.fn().mockResolvedValue({
        _id: questId,
        start_date: new Date('2026-06-01T00:00:00.000Z'),
        end_date: new Date('2026-06-30T00:00:00.000Z'),
        tasks: [{ offer: { countries_iso: ['GLOBAL'] } }],
      }),
    });
    const find = jest.fn();
    const service = makePointService({ findById }, { find });
    const leaderboard = jest.spyOn(service, 'getQuestRankListOfPoint');

    await expect(
      service.getQuestAdminLeaderboard(questId, EMPTY_ACCESS),
    ).rejects.toThrow(ADMIN_GEO_OUT_OF_SCOPE);

    expect(leaderboard).not.toHaveBeenCalled();
    expect(find).not.toHaveBeenCalled();
  });

  it('blocks a Thailand token from reading Vietnam quest deeplink stats', async () => {
    const vnQuestId = '507f1f77bcf86cd799439012';
    const findById = jest.fn().mockReturnValue({
      populate: jest.fn().mockReturnThis(),
      lean: jest.fn().mockResolvedValue({
        _id: vnQuestId,
        tasks: [{ offer: { countries_iso: ['VN'] } }],
      }),
    });
    const service = makePointService({ findById });

    await expect(
      service.getQuestTaskDeeplinkSummary(vnQuestId, TH_ACCESS),
    ).rejects.toThrow(ADMIN_GEO_OUT_OF_SCOPE);
  });
});
