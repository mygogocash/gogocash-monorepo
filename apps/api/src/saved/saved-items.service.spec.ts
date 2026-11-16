import {
  ConflictException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { Types } from 'mongoose';

import { MongoSavedItemsAdapter } from './saved-items.mongo.adapter';
import {
  SAVED_ITEMS_PER_KIND_CAP,
  SavedItemsService,
} from './saved-items.service';

const USER_ID = '507f1f77bcf86cd799439011';
const USER_OID = new Types.ObjectId(USER_ID);
const NOW = new Date('2026-10-11T00:00:00Z');

/** The `find().select().sort().skip().limit().lean().exec()` chain. */
function findChain(rows: unknown[]) {
  const chain = {
    select: jest.fn().mockReturnThis(),
    sort: jest.fn().mockReturnThis(),
    skip: jest.fn().mockReturnThis(),
    limit: jest.fn().mockReturnThis(),
    lean: jest.fn().mockReturnThis(),
    exec: jest.fn().mockResolvedValue(rows),
  };
  return chain;
}

function makeService(options?: {
  savedRows?: unknown[];
  savedTotal?: number;
  alreadySaved?: boolean;
  shopExists?: boolean;
  liveShops?: Record<string, unknown>[];
}) {
  const chain = findChain(options?.savedRows ?? []);
  const savedModel = {
    exists: jest
      .fn()
      .mockResolvedValue(options?.alreadySaved ? { _id: 'saved-1' } : null),
    countDocuments: jest.fn().mockResolvedValue(options?.savedTotal ?? 0),
    updateOne: jest.fn().mockResolvedValue({ upsertedCount: 1 }),
    deleteOne: jest.fn().mockResolvedValue({ deletedCount: 1 }),
    find: jest.fn().mockReturnValue(chain),
  };
  const shopModel = {
    exists: jest
      .fn()
      .mockResolvedValue(
        options?.shopExists === false ? null : { _id: 'shop-row' },
      ),
  };
  const explore = {
    listShopsByIds: jest.fn().mockResolvedValue(options?.liveShops ?? []),
  };
  const service = new SavedItemsService(
    new MongoSavedItemsAdapter(savedModel as never, shopModel as never),
    explore as never,
  );
  return { service, savedModel, shopModel, explore, chain };
}

describe('SavedItemsService > shops', () => {
  it('saveShop > given a known shop not saved yet > then upserts one row keyed by member, kind and the shop id as a string', async () => {
    const { service, savedModel, shopModel } = makeService();

    const result = await service.saveShop(USER_ID, 2422275);

    expect(result).toEqual({ saved: true, kind: 'shop', ref: '2422275' });
    expect(shopModel.exists).toHaveBeenCalledWith({
      source: 'involve_shopeextra',
      shopId: 2422275,
    });
    const key = { user_id: USER_OID, kind: 'shop', ref: '2422275' };
    expect(savedModel.updateOne).toHaveBeenCalledWith(
      key,
      { $setOnInsert: key },
      { upsert: true },
    );
  });

  it('saveShop > given no Involve shop row with that id > then 404 and nothing is written', async () => {
    const { service, savedModel } = makeService({ shopExists: false });

    await expect(service.saveShop(USER_ID, 77)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(savedModel.updateOne).not.toHaveBeenCalled();
  });

  it('saveShop > given the shop is already saved > then 200 again, without a write or a cap check, even at the cap', async () => {
    const { service, savedModel } = makeService({
      alreadySaved: true,
      savedTotal: SAVED_ITEMS_PER_KIND_CAP,
    });

    await expect(service.saveShop(USER_ID, 101)).resolves.toEqual({
      saved: true,
      kind: 'shop',
      ref: '101',
    });
    expect(savedModel.exists).toHaveBeenCalledWith({
      user_id: USER_OID,
      kind: 'shop',
      ref: '101',
    });
    expect(savedModel.updateOne).not.toHaveBeenCalled();
  });

  it('saveShop > given the member already holds 500 saved shops > then a NEW shop is 409 and nothing is written', async () => {
    const { service, savedModel } = makeService({ savedTotal: 500 });

    await expect(service.saveShop(USER_ID, 101)).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(SAVED_ITEMS_PER_KIND_CAP).toBe(500);
    expect(savedModel.countDocuments).toHaveBeenCalledWith({
      user_id: USER_OID,
      kind: 'shop',
    });
    expect(savedModel.updateOne).not.toHaveBeenCalled();
  });

  it('saveShop > given 499 saved shops > then the 500th new shop is saved', async () => {
    const { service, savedModel } = makeService({ savedTotal: 499 });

    await expect(service.saveShop(USER_ID, 101)).resolves.toEqual({
      saved: true,
      kind: 'shop',
      ref: '101',
    });
    expect(savedModel.updateOne).toHaveBeenCalledTimes(1);
  });

  it('saveShop > given a double tap loses the duplicate-key race > then it is still a success', async () => {
    const { service, savedModel } = makeService();
    savedModel.updateOne.mockRejectedValue(
      Object.assign(new Error('E11000 duplicate key'), { code: 11000 }),
    );

    await expect(service.saveShop(USER_ID, 101)).resolves.toEqual({
      saved: true,
      kind: 'shop',
      ref: '101',
    });
  });

  it('saveShop > given any other store error > then it propagates', async () => {
    const { service, savedModel } = makeService();
    savedModel.updateOne.mockRejectedValue(new Error('mongo unreachable'));

    await expect(service.saveShop(USER_ID, 101)).rejects.toThrow(
      'mongo unreachable',
    );
  });

  it('unsaveShop > given a saved or unsaved shop > then deletes at most that one row and answers saved:false either way', async () => {
    const { service, savedModel } = makeService();

    await expect(service.unsaveShop(USER_ID, 101)).resolves.toEqual({
      saved: false,
      kind: 'shop',
      ref: '101',
    });
    savedModel.deleteOne.mockResolvedValue({ deletedCount: 0 });
    await expect(service.unsaveShop(USER_ID, 101)).resolves.toEqual({
      saved: false,
      kind: 'shop',
      ref: '101',
    });
    expect(savedModel.deleteOne).toHaveBeenCalledWith({
      user_id: USER_OID,
      kind: 'shop',
      ref: '101',
    });
  });

  it('listShops > given saved shops > then pages them newest first and joins the live public rows, each with savedAt', async () => {
    const { service, savedModel, explore, chain } = makeService({
      savedTotal: 3,
      savedRows: [
        { ref: '202', createdAt: new Date('2026-10-10T09:00:00Z') },
        { ref: '999', createdAt: new Date('2026-10-09T09:00:00Z') },
        { ref: '101', createdAt: new Date('2026-10-08T09:00:00Z') },
      ],
      liveShops: [
        { _id: 'row-b', shopId: 202, shopName: 'Bravo' },
        { _id: 'row-a', shopId: 101, shopName: 'Alpha' },
      ],
    });

    const result = await service.listShops(USER_ID, { country: 'TH' }, NOW);

    expect(savedModel.find).toHaveBeenCalledWith({
      user_id: USER_OID,
      kind: 'shop',
    });
    expect(chain.sort).toHaveBeenCalledWith({ createdAt: -1, _id: -1 });
    expect(chain.skip).toHaveBeenCalledWith(0);
    expect(chain.limit).toHaveBeenCalledWith(100);
    expect(savedModel.countDocuments).toHaveBeenCalledWith({
      user_id: USER_OID,
      kind: 'shop',
    });
    expect(explore.listShopsByIds).toHaveBeenCalledWith(
      [202, 999, 101],
      'TH',
      NOW,
    );
    // 999 is no longer live: absent from data, still counted in total.
    expect(result).toEqual({
      page: 1,
      limit: 100,
      total: 3,
      totalPages: 1,
      data: [
        {
          _id: 'row-b',
          shopId: 202,
          shopName: 'Bravo',
          savedAt: '2026-10-10T09:00:00.000Z',
        },
        {
          _id: 'row-a',
          shopId: 101,
          shopName: 'Alpha',
          savedAt: '2026-10-08T09:00:00.000Z',
        },
      ],
    });
  });

  it('listShops > given page and limit > then skips to that page and counts pages from the saved total', async () => {
    const { service, chain } = makeService({ savedTotal: 45 });

    const result = await service.listShops(
      USER_ID,
      { page: 3, limit: 20 },
      NOW,
    );

    expect(chain.skip).toHaveBeenCalledWith(40);
    expect(chain.limit).toHaveBeenCalledWith(20);
    expect(result).toMatchObject({
      page: 3,
      limit: 20,
      total: 45,
      totalPages: 3,
      data: [],
    });
  });
});

describe('SavedItemsService > products', () => {
  it('saveProduct > given a ref > then upserts it as given, without any shop lookup', async () => {
    const { service, savedModel, shopModel } = makeService();

    await expect(service.saveProduct(USER_ID, 'earbuds')).resolves.toEqual({
      saved: true,
      kind: 'product',
      ref: 'earbuds',
    });
    const key = { user_id: USER_OID, kind: 'product', ref: 'earbuds' };
    expect(savedModel.updateOne).toHaveBeenCalledWith(
      key,
      { $setOnInsert: key },
      { upsert: true },
    );
    expect(shopModel.exists).not.toHaveBeenCalled();
  });

  it('saveProduct > given 500 saved products > then a new one is 409, counted per kind', async () => {
    const { service, savedModel } = makeService({ savedTotal: 500 });

    await expect(
      service.saveProduct(USER_ID, 'earbuds'),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(savedModel.countDocuments).toHaveBeenCalledWith({
      user_id: USER_OID,
      kind: 'product',
    });
  });

  it('unsaveProduct > given a ref > then deletes that one row and answers saved:false', async () => {
    const { service, savedModel } = makeService();

    await expect(service.unsaveProduct(USER_ID, 'earbuds')).resolves.toEqual({
      saved: false,
      kind: 'product',
      ref: 'earbuds',
    });
    expect(savedModel.deleteOne).toHaveBeenCalledWith({
      user_id: USER_OID,
      kind: 'product',
      ref: 'earbuds',
    });
  });

  it('listProducts > given saved products > then pages refs newest first with savedAt', async () => {
    const { service, savedModel, chain } = makeService({
      savedTotal: 2,
      savedRows: [
        { ref: 'earbuds', createdAt: new Date('2026-10-10T09:00:00Z') },
        { ref: 'kettle', createdAt: new Date('2026-10-01T09:00:00Z') },
      ],
    });

    const result = await service.listProducts(USER_ID, { page: 1, limit: 1 });

    expect(savedModel.find).toHaveBeenCalledWith({
      user_id: USER_OID,
      kind: 'product',
    });
    expect(chain.sort).toHaveBeenCalledWith({ createdAt: -1, _id: -1 });
    expect(chain.limit).toHaveBeenCalledWith(1);
    expect(result).toEqual({
      page: 1,
      limit: 1,
      total: 2,
      totalPages: 2,
      data: [
        { ref: 'earbuds', savedAt: '2026-10-10T09:00:00.000Z' },
        { ref: 'kettle', savedAt: '2026-10-01T09:00:00.000Z' },
      ],
    });
  });
});

describe('SavedItemsService > member id', () => {
  it('saveShop > given a token subject that is not an ObjectId > then 401 and no read', async () => {
    const { service, savedModel, shopModel } = makeService();

    await expect(service.saveShop('not-an-id', 101)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(shopModel.exists).not.toHaveBeenCalled();
    expect(savedModel.exists).not.toHaveBeenCalled();
  });
});
