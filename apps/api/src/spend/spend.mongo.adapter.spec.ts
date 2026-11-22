import { Types } from 'mongoose';

import { MongoSpendAdapter } from './spend.mongo.adapter';

/**
 * MongoSpendAdapter query shape in CI (#6404 Part 3).
 */
function queryOf(row: unknown) {
  const chain = {
    sort: jest.fn().mockReturnThis(),
    limit: jest.fn().mockReturnThis(),
    lean: jest.fn().mockReturnThis(),
    exec: jest.fn(async () => row),
    then: (ok: (value: unknown) => unknown) => Promise.resolve(row).then(ok),
  };
  return chain;
}

function upsertOf(row: unknown) {
  return {
    lean: jest.fn(async () => row),
    then: (ok: (value: unknown) => unknown) => Promise.resolve(row).then(ok),
    toObject: () => row,
  };
}

describe('MongoSpendAdapter queries (#6404 Part 3)', () => {
  const USER = '640403100000000000000099';
  const calls: string[] = [];

  function model(name: string, handlers: Record<string, jest.Mock>) {
    return new Proxy(handlers, {
      get(target, key) {
        if (key in target) return target[key as string];
        return jest.fn(() => {
          calls.push(`${name}.${String(key)}`);
          return queryOf([]);
        });
      },
    });
  }

  beforeEach(() => {
    calls.length = 0;
  });

  it('findTxForMember uses member and id filter', async () => {
    const txId = '640403100000000000000088';
    const txModel = model('tx', {
      findOne: jest.fn(() => queryOf(null)),
    });
    const adapter = new MongoSpendAdapter(
      model('wallet', {}) as never,
      model('category', {}) as never,
      txModel as never,
    );
    await adapter.findTxForMember(USER, txId);
    expect(txModel.findOne).toHaveBeenCalledWith({
      _id: new Types.ObjectId(txId),
      user_id: new Types.ObjectId(USER),
    });
  });

  it('listTxsInMonth uses occurred_on bounds', async () => {
    const txModel = model('tx', {
      find: jest.fn(() => queryOf([])),
    });
    const adapter = new MongoSpendAdapter(
      model('wallet', {}) as never,
      model('category', {}) as never,
      txModel as never,
    );
    await adapter.listTxsInMonth(USER, '2026-09-01', '2026-09-30');
    expect(txModel.find).toHaveBeenCalledWith({
      user_id: new Types.ObjectId(USER),
      occurred_on: { $gte: '2026-09-01', $lte: '2026-09-30' },
    });
  });

  it('listTxsInMonthPage sorts newest first and limits', async () => {
    const chain = queryOf([]);
    const txModel = model('tx', {
      find: jest.fn(() => chain),
    });
    const adapter = new MongoSpendAdapter(
      model('wallet', {}) as never,
      model('category', {}) as never,
      txModel as never,
    );
    await adapter.listTxsInMonthPage(USER, '2026-09-01', '2026-09-30', 200);
    expect(chain.sort).toHaveBeenCalledWith({ occurred_on: -1, _id: -1 });
    expect(chain.limit).toHaveBeenCalledWith(200);
  });

  it('findImportedDupCandidates excludes autolog source', async () => {
    const txModel = model('tx', {
      find: jest.fn(() => queryOf([])),
    });
    const adapter = new MongoSpendAdapter(
      model('wallet', {}) as never,
      model('category', {}) as never,
      txModel as never,
    );
    await adapter.findImportedDupCandidates(USER, '2026-09-01', 100);
    expect(txModel.find).toHaveBeenCalledWith({
      user_id: new Types.ObjectId(USER),
      occurred_on: '2026-09-01',
      amount_minor: 100,
      source: { $ne: 'autolog' },
    });
  });

  it('createTx forwards the document to create', async () => {
    const oid = new Types.ObjectId();
    const created = {
      _id: oid,
      toObject: () => ({
        _id: oid,
        user_id: new Types.ObjectId(USER),
        wallet_id: new Types.ObjectId('640403100000000000000081'),
        category_id: new Types.ObjectId('640403100000000000000082'),
        type: 'expense',
        amount_minor: 1,
        occurred_on: '2026-09-01',
        note: '',
        merchant: '',
        tags: [],
        source: 'manual',
        import_id: null,
        external_ref: '',
        fingerprint: 'manual:x',
      }),
    };
    const txModel = { create: jest.fn(async () => created) };
    const adapter = new MongoSpendAdapter(
      model('wallet', {}) as never,
      model('category', {}) as never,
      txModel as never,
    );
    const walletId = '640403100000000000000081';
    const categoryId = '640403100000000000000082';
    const doc = {
      user_id: USER,
      wallet_id: walletId,
      category_id: categoryId,
      type: 'expense' as const,
      amount_minor: 1,
      occurred_on: '2026-09-01',
      note: '',
      merchant: '',
      tags: [],
      source: 'manual' as const,
      import_id: null,
      external_ref: '',
      fingerprint: 'manual:x',
    };
    await adapter.createTx(doc);
    expect(txModel.create).toHaveBeenCalledWith({
      ...doc,
      user_id: new Types.ObjectId(USER),
      wallet_id: new Types.ObjectId(walletId),
      category_id: new Types.ObjectId(categoryId),
    });
  });

  it('updateTxFields sends $set on member scope', async () => {
    const txId = '640403100000000000000087';
    const txModel = { updateOne: jest.fn(async () => ({})) };
    const adapter = new MongoSpendAdapter(
      model('wallet', {}) as never,
      model('category', {}) as never,
      txModel as never,
    );
    await adapter.updateTxFields(USER, txId, { note: 'x' });
    expect(txModel.updateOne).toHaveBeenCalledWith(
      {
        _id: new Types.ObjectId(txId),
        user_id: new Types.ObjectId(USER),
      },
      { $set: { note: 'x' } },
    );
  });

  it('deleteTxForMember scopes deleteOne', async () => {
    const txId = '640403100000000000000086';
    const txModel = { deleteOne: jest.fn(async () => ({ deletedCount: 1 })) };
    const adapter = new MongoSpendAdapter(
      model('wallet', {}) as never,
      model('category', {}) as never,
      txModel as never,
    );
    await expect(adapter.deleteTxForMember(USER, txId)).resolves.toBe(1);
    expect(txModel.deleteOne).toHaveBeenCalledWith({
      _id: new Types.ObjectId(txId),
      user_id: new Types.ObjectId(USER),
    });
  });

  it('listCategoriesNewestFirst sorts by createdAt desc', async () => {
    const chain = queryOf([]);
    const categoryModel = model('category', {
      find: jest.fn(() => chain),
    });
    const adapter = new MongoSpendAdapter(
      model('wallet', {}) as never,
      categoryModel as never,
      model('tx', {}) as never,
    );
    await adapter.listCategoriesNewestFirst(USER);
    expect(categoryModel.find).toHaveBeenCalledWith({
      user_id: new Types.ObjectId(USER),
    });
    expect(chain.sort).toHaveBeenCalledWith({ createdAt: -1 });
  });

  it('upsertWalletOnAdd uses setOnInsert defaults', async () => {
    const walletModel = {
      findOneAndUpdate: jest.fn(() =>
        upsertOf({ _id: new Types.ObjectId(), name: 'Cash' }),
      ),
    };
    const adapter = new MongoSpendAdapter(
      walletModel as never,
      model('category', {}) as never,
      model('tx', {}) as never,
    );
    await adapter.upsertWalletOnAdd(USER, 'Cash');
    expect(walletModel.findOneAndUpdate).toHaveBeenCalledWith(
      { user_id: new Types.ObjectId(USER), name: 'Cash' },
      expect.objectContaining({
        $setOnInsert: expect.objectContaining({
          kind: 'cash',
          currency: 'THB',
          source: 'manual',
        }),
      }),
      { upsert: true, returnDocument: 'after' },
    );
  });

  it('upsertCategoryForTx uses type in the filter', async () => {
    const categoryModel = {
      findOneAndUpdate: jest.fn(() =>
        upsertOf({ _id: new Types.ObjectId(), name: 'Food', type: 'expense' }),
      ),
    };
    const adapter = new MongoSpendAdapter(
      model('wallet', {}) as never,
      categoryModel as never,
      model('tx', {}) as never,
    );
    await adapter.upsertCategoryForTx(USER, 'Food', 'expense');
    expect(categoryModel.findOneAndUpdate).toHaveBeenCalledWith(
      {
        user_id: new Types.ObjectId(USER),
        name: 'Food',
        type: 'expense',
      },
      expect.any(Object),
      { upsert: true, returnDocument: 'after' },
    );
  });

  it('upsertCategoryManage uses returnDocument after and upsert', async () => {
    const categoryModel = {
      findOneAndUpdate: jest.fn(() =>
        queryOf({
          _id: new Types.ObjectId(),
          name: 'Music',
          type: 'expense',
        }),
      ),
    };
    const adapter = new MongoSpendAdapter(
      model('wallet', {}) as never,
      categoryModel as never,
      model('tx', {}) as never,
    );
    await adapter.upsertCategoryManage(USER, 'Music', 'expense', {
      source: 'manual',
    });
    expect(categoryModel.findOneAndUpdate).toHaveBeenCalledWith(
      {
        user_id: new Types.ObjectId(USER),
        name: 'Music',
        type: 'expense',
      },
      expect.objectContaining({ $set: { source: 'manual' } }),
      { returnDocument: 'after', upsert: true },
    );
  });

  it('findCategoriesByIds returns empty without calling find when no ids', async () => {
    const categoryModel = { find: jest.fn(() => queryOf([])) };
    const adapter = new MongoSpendAdapter(
      model('wallet', {}) as never,
      categoryModel as never,
      model('tx', {}) as never,
    );
    await expect(adapter.findCategoriesByIds([])).resolves.toEqual([]);
    expect(categoryModel.find).not.toHaveBeenCalled();
  });

  it('findWalletsByIds returns empty without calling find when no ids', async () => {
    const walletModel = { find: jest.fn(() => queryOf([])) };
    const adapter = new MongoSpendAdapter(
      walletModel as never,
      model('category', {}) as never,
      model('tx', {}) as never,
    );
    await expect(adapter.findWalletsByIds([])).resolves.toEqual([]);
    expect(walletModel.find).not.toHaveBeenCalled();
  });
});
