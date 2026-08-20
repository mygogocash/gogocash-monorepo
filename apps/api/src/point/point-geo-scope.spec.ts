import { PointService } from './point.service';
import type { AdminGeoAccess } from 'src/admin/scope/admin-geo-scope';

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

function makePointService(questModel: { find: jest.Mock }) {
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
});
