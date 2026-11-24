import { Types } from 'mongoose';

import { MongoUserReadAdapter } from 'src/user/user-read.mongo.adapter';
import { HQ_ACCESS } from '../scope/admin-geo-scope';
import { MongoTrackingLinksAdapter } from './tracking-links.mongo.adapter';
import { TrackingLinksService } from './tracking-links.service';

function chain(result: unknown) {
  const c: Record<string, jest.Mock> = {};
  for (const step of ['populate', 'select', 'sort', 'skip', 'limit', 'lean']) {
    c[step] = jest.fn(() => c);
  }
  c.exec = jest.fn().mockResolvedValue(result);
  return c;
}

describe('TrackingLinksService (#2882)', () => {
  const userId = new Types.ObjectId();
  const createdAt = new Date('2026-09-28T02:41:00.000Z');
  const updatedAt = new Date('2026-09-28T02:42:00.000Z');
  const lastTap = new Date('2026-09-28T02:42:10.000Z');

  let deeplinkModel: { find: jest.Mock; countDocuments: jest.Mock };
  let userModel: { find: jest.Mock };
  let offerModel: { find: jest.Mock };
  let service: TrackingLinksService;

  function givenLinks(rows: unknown[], total = rows.length) {
    deeplinkModel.find.mockReturnValue(chain(rows));
    deeplinkModel.countDocuments.mockReturnValue(chain(total));
  }

  function linkFilter() {
    return deeplinkModel.find.mock.calls[0][0];
  }

  beforeEach(() => {
    deeplinkModel = { find: jest.fn(), countDocuments: jest.fn() };
    userModel = { find: jest.fn().mockReturnValue(chain([])) };
    offerModel = { find: jest.fn().mockReturnValue(chain([])) };
    givenLinks([]);
    // #6402 Part 31: the links and the offer names are read through the
    // port's MongoDB adapter over the same model stand-ins, so every
    // expectation on the filter the models receive holds as it did.
    service = new TrackingLinksService(
      new MongoTrackingLinksAdapter(
        deeplinkModel as never,
        offerModel as never,
      ),
      new MongoUserReadAdapter(userModel as never),
    );
  });

  it('returns real tracking links with the member, brand, clicks and dates', async () => {
    givenLinks([
      {
        _id: 'd1',
        user_id: { _id: userId, email: 'member@example.com' },
        offer_id: 5116,
        merchant_id: 9,
        deeplink: 'https://invol.co/abc',
        source: 'involve',
        click_date: [new Date('2026-09-27T00:00:00.000Z'), lastTap],
        createdAt,
        updatedAt,
      },
    ]);
    offerModel.find.mockReturnValue(
      chain([{ offer_id: 5116, offer_name: 'Makro PRO TH - CPS' }]),
    );

    const result = await service.list({ page: '1', limit: '20' });

    expect(result).toEqual({
      data: [
        {
          _id: 'd1',
          user_id: userId.toHexString(),
          email: 'member@example.com',
          source: 'involve',
          offer_id: 5116,
          offer_name: 'Makro PRO TH - CPS',
          deeplink: 'https://invol.co/abc',
          clicks: 2,
          last_click_at: lastTap,
          createdAt,
          updatedAt,
        },
      ],
      meta: { total: 1, page: 1, limit: 20, totalPages: 1 },
    });
    expect(linkFilter()).toEqual({});
  });

  it("filters to one member's links", async () => {
    await service.list({ userId: userId.toHexString() });
    expect(linkFilter()).toEqual({ $and: [{ user_id: userId }] });
  });

  it('searches by email, user id and source', async () => {
    const other = new Types.ObjectId();
    userModel.find.mockReturnValue(chain([{ _id: other }]));

    await service.list({ search: ' Member@Example ' });

    expect(userModel.find.mock.calls[0][0]).toEqual({
      email: { $regex: 'Member@Example', $options: 'i' },
    });
    expect(linkFilter()).toEqual({
      $and: [
        {
          $or: [{ source: 'member@example' }, { user_id: { $in: [other] } }],
        },
      ],
    });
  });

  it('treats a 24-hex search as a user id', async () => {
    await service.list({ search: userId.toHexString() });
    expect(linkFilter().$and[0].$or).toContainEqual({ user_id: userId });
  });

  it('limits a country admin to members in their markets', async () => {
    const inMarket = new Types.ObjectId();
    userModel.find.mockReturnValue(chain([{ _id: inMarket }]));

    await service.list({}, { ...HQ_ACCESS, countrySet: ['TH'] });

    expect(linkFilter()).toEqual({
      $and: [{ user_id: { $in: [inMarket] } }],
    });
  });

  it('returns nothing for an admin with no assigned market, without querying', async () => {
    const result = await service.list({}, { ...HQ_ACCESS, countrySet: [] });
    expect(result.data).toEqual([]);
    expect(deeplinkModel.find).not.toHaveBeenCalled();
  });
});
