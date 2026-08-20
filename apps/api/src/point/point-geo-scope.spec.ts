import {
  ADMIN_GEO_OUT_OF_SCOPE,
  type AdminGeoAccess,
} from 'src/admin/scope/admin-geo-scope';
import { PointService } from './point.service';

const TH_ACCESS: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};

function makeQuery(result: unknown) {
  return {
    populate: jest.fn().mockReturnValue({
      lean: jest.fn().mockResolvedValue(result),
    }),
  };
}

function makePointService(questModel: {
  find?: jest.Mock;
  findById?: jest.Mock;
}) {
  return new PointService(
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    { capture: jest.fn() } as never,
    questModel as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    { record: jest.fn() } as never,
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
