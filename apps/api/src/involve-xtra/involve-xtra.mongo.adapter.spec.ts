import { Types } from 'mongoose';

import { MongoInvolveXtraAdapter } from './involve-xtra.mongo.adapter';

/**
 * #6398 Part 8 step 4: the exact command each port method sends (filter, update,
 * options, and query chain). Behaviour on a real MongoDB is the contract spec.
 */
type Step = [string, unknown[]];

function query(answer: unknown) {
  const steps: Step[] = [];
  const chain: Record<string, jest.Mock> = {};
  for (const name of ['select', 'sort', 'skip', 'limit']) {
    chain[name] = jest.fn((...args: unknown[]) => {
      steps.push([name, args]);
      return chain;
    });
  }
  chain.lean = jest.fn((...args: unknown[]) => {
    steps.push(['lean', args]);
    return { exec: () => Promise.resolve(answer) };
  });
  chain.exec = jest.fn(() => Promise.resolve(answer));
  return { chain, steps };
}

const adapterOf = (models: {
  shops?: unknown;
  campaigns?: unknown;
  offers?: unknown;
  fees?: unknown;
}) =>
  new MongoInvolveXtraAdapter(
    models.shops as never,
    models.campaigns as never,
    models.offers as never,
    models.fees as never,
  );

describe('MongoInvolveXtraAdapter commands (#6398 Part 8)', () => {
  it('readSystemFeePercent findOne with system projection lean', async () => {
    const { chain, steps } = query({ system: 25 });
    const findOne = jest.fn(() => chain);
    await adapterOf({ fees: { findOne } }).readSystemFeePercent();
    expect(findOne).toHaveBeenCalledWith();
    expect(steps).toEqual([
      ['select', ['system']],
      ['lean', []],
    ]);
  });

  it('countShops passes the filter through countDocuments', async () => {
    const filter = { source: 'involve_shopeextra', active: true };
    const countDocuments = jest.fn(() => ({ exec: () => Promise.resolve(3) }));
    await adapterOf({ shops: { countDocuments } }).countShops(filter);
    expect(countDocuments).toHaveBeenCalledWith(filter);
  });

  it('findShops uses filter select sort skip limit lean exec', async () => {
    const filter = { shopId: 1 };
    const { chain, steps } = query([]);
    const find = jest.fn(() => chain);
    await adapterOf({ shops: { find } }).findShops(
      filter,
      'shopId shopName',
      { cashbackRate: -1, _id: 1 },
      20,
      10,
    );
    expect(find).toHaveBeenCalledWith(filter);
    expect(steps).toEqual([
      ['select', ['shopId shopName']],
      ['sort', [{ cashbackRate: -1, _id: 1 }]],
      ['skip', [20]],
      ['limit', [10]],
      ['lean', []],
    ]);
  });

  it('findShops omits skip when skip is undefined (coverage read)', async () => {
    const filter = { shopId: 1 };
    const { chain, steps } = query([]);
    const find = jest.fn(() => chain);
    await adapterOf({ shops: { find } }).findShops(
      filter,
      'shopId trackingLink',
      { cashbackRate: -1, _id: 1 },
      undefined,
      1,
    );
    expect(find).toHaveBeenCalledWith(filter);
    expect(steps).toEqual([
      ['select', ['shopId trackingLink']],
      ['sort', [{ cashbackRate: -1, _id: 1 }]],
      ['limit', [1]],
      ['lean', []],
    ]);
  });

  it('findShopsUnpaged uses filter select lean without sort', async () => {
    const filter = { shopId: { $in: [1, 2] } };
    const { chain, steps } = query([]);
    await adapterOf({ shops: { find: () => chain } }).findShopsUnpaged(
      filter,
      'shopId',
    );
    expect(steps).toEqual([
      ['select', ['shopId']],
      ['lean', []],
    ]);
  });

  it('upsertShop updateOne with upsert option', async () => {
    const updateOne = jest
      .fn()
      .mockReturnValue({ exec: () => Promise.resolve({}) });
    const filter = { source: 'x', shopId: 9 };
    const update = { $set: { active: true } };
    await adapterOf({ shops: { updateOne } }).upsertShop(filter, update, true);
    expect(updateOne).toHaveBeenCalledWith(filter, update, { upsert: true });
  });

  it('softDeleteShops updateMany and returns modifiedCount', async () => {
    const updateMany = jest.fn().mockReturnValue({
      exec: () => Promise.resolve({ modifiedCount: 4 }),
    });
    const filter = { active: true, shopId: { $nin: [1] } };
    const update = { $set: { active: false } };
    await expect(
      adapterOf({ shops: { updateMany } }).softDeleteShops(filter, update),
    ).resolves.toBe(4);
    expect(updateMany).toHaveBeenCalledWith(filter, update);
  });

  it('upsertCampaign updateOne with upsert option', async () => {
    const updateOne = jest
      .fn()
      .mockReturnValue({ exec: () => Promise.resolve({}) });
    await adapterOf({ campaigns: { updateOne } }).upsertCampaign(
      { source: 'involve_campaigns', campaignBannerId: 5 },
      { $set: { active: true } },
      true,
    );
    expect(updateOne.mock.calls[0][2]).toEqual({ upsert: true });
  });

  it('resolveOfferObjectId findOne select _id lean', async () => {
    const oid = new Types.ObjectId();
    const { chain, steps } = query({ _id: oid });
    await adapterOf({ offers: { findOne: () => chain } }).resolveOfferObjectId({
      offer_name: 'Shopee Thailand',
    });
    expect(steps).toEqual([
      ['select', ['_id']],
      ['lean', []],
    ]);
  });

  it('countCampaigns passes filter to countDocuments', async () => {
    const filter = { country: 'Thailand' };
    const count = jest.fn(() => ({ exec: () => Promise.resolve(0) }));
    await adapterOf({ campaigns: { countDocuments: count } }).countCampaigns(
      filter,
    );
    expect(count).toHaveBeenCalledWith(filter);
  });

  it('findCampaigns chains like shop pagination', async () => {
    const { chain, steps } = query([]);
    await adapterOf({ campaigns: { find: () => chain } }).findCampaigns(
      { active: true },
      'campaignBannerId',
      { dateEnd: -1 },
      0,
      5,
    );
    expect(steps).toEqual([
      ['select', ['campaignBannerId']],
      ['sort', [{ dateEnd: -1 }]],
      ['skip', [0]],
      ['limit', [5]],
      ['lean', []],
    ]);
  });
});
