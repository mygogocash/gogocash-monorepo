import { Types } from 'mongoose';

import { SpendService } from './spend.service';

const USER_ID = '507f1f77bcf86cd799439011';

describe('SpendService diary', () => {
  it('adds a manual expense in satang and reads it back on the month summary and list', async () => {
    const { service, created } = makeService();

    const added = await service.addTx(USER_ID, {
      amount_minor: 29000,
      type: 'expense',
      occurred_on: '2025-12-01',
      category: 'อาหาร',
      note: 'ข้าวมันไก่',
    });
    expect(Types.ObjectId.isValid(added.id)).toBe(true);
    expect(created.txs).toHaveLength(1);
    expect(created.txs[0]).toMatchObject({
      amount_minor: 29000,
      type: 'expense',
      occurred_on: '2025-12-01',
      source: 'manual',
      import_id: null,
    });

    const summary = await service.summary(USER_ID, '2025-12');
    expect(summary).toMatchObject({
      month: '2025-12',
      expense_minor: 29000,
      income_minor: 0,
      tx_count: 1,
    });
    expect(summary.pie).toEqual([{ category: 'อาหาร', amount_minor: 29000 }]);

    const list = await service.listTxs(USER_ID, '2025-12');
    expect(list).toEqual([
      expect.objectContaining({
        id: added.id,
        occurred_on: '2025-12-01',
        type: 'expense',
        amount_minor: 29000,
        category: 'อาหาร',
        source: 'manual',
      }),
    ]);
  });

  it('keeps transfers out of the pie and expense totals', async () => {
    const { service } = makeService();
    await service.addTx(USER_ID, {
      amount_minor: 12050,
      type: 'expense',
      occurred_on: '2025-01-15',
      category: 'อาหาร',
    });
    await service.addTx(USER_ID, {
      amount_minor: 100000,
      type: 'income',
      occurred_on: '2025-01-16',
      category: 'เงินเดือน',
    });
    await service.addTx(USER_ID, {
      amount_minor: 20000,
      type: 'transfer',
      occurred_on: '2025-01-17',
      category: 'Transfer',
    });

    const summary = await service.summary(USER_ID, '2025-01');
    expect(summary.expense_minor).toBe(12050);
    expect(summary.income_minor).toBe(100000);
    expect(summary.tx_count).toBe(3);
    expect(summary.pie).toEqual([{ category: 'อาหาร', amount_minor: 12050 }]);
    expect(summary.pie.some((slice) => slice.category === 'Transfer')).toBe(
      false,
    );
  });

  it('skips autolog when an imported row already has the same merchant, day, and amount', async () => {
    const { service, created } = makeService();
    await service.addTx(USER_ID, {
      amount_minor: 1250,
      type: 'expense',
      occurred_on: '2026-08-01',
      category: 'Shopping',
      merchant: 'Shopee',
      source: 'manual',
    });
    const autolog = await service.addTx(USER_ID, {
      amount_minor: 1250,
      type: 'income',
      occurred_on: '2026-08-01',
      category: 'Cashback',
      merchant: 'Shopee',
      note: 'cashback:C-1',
      source: 'autolog',
    });
    expect(autolog.duplicate).toBe(true);
    expect(created.txs).toHaveLength(1);
    expect(created.txs[0]).toMatchObject({ source: 'manual', type: 'expense' });
  });

  it('still writes autolog income when merchant or amount differs from imported rows', async () => {
    const { service, created } = makeService();
    await service.addTx(USER_ID, {
      amount_minor: 99000,
      type: 'expense',
      occurred_on: '2026-08-01',
      category: 'Shopping',
      merchant: 'Shopee',
    });
    const autolog = await service.addTx(USER_ID, {
      amount_minor: 1250,
      type: 'income',
      occurred_on: '2026-08-01',
      category: 'Cashback',
      merchant: 'Shopee',
      note: 'cashback:C-1',
      source: 'autolog',
    });
    expect(autolog.duplicate).toBe(false);
    expect(created.txs).toHaveLength(2);
    expect(created.txs[1]).toMatchObject({
      source: 'autolog',
      type: 'income',
      amount_minor: 1250,
    });
  });

  it('does not write withdraw collections', async () => {
    const { service, created } = makeService();
    await service.addTx(USER_ID, {
      amount_minor: 100,
      type: 'expense',
      occurred_on: '2025-12-01',
      category: 'Other',
    });
    expect(JSON.stringify(created)).not.toMatch(/withdraw/i);
  });
});

function makeService(): {
  service: SpendService;
  created: {
    txs: Record<string, unknown>[];
    wallets: unknown[];
    categories: unknown[];
  };
} {
  const wallets: Array<{ _id: Types.ObjectId; name: string }> = [];
  const categories: Array<{
    _id: Types.ObjectId;
    name: string;
    type: string;
  }> = [];
  const txs: Array<Record<string, unknown>> = [];

  const walletModel = {
    findOneAndUpdate: jest.fn(
      async (filter: { user_id: Types.ObjectId; name: string }) => {
        let row = wallets.find((item) => item.name === filter.name);
        if (!row) {
          row = { _id: new Types.ObjectId(), name: filter.name };
          wallets.push(row);
        }
        return row;
      },
    ),
  };
  const categoryModel = {
    findOneAndUpdate: jest.fn(
      async (filter: { name: string; type: string }) => {
        let row = categories.find(
          (item) => item.name === filter.name && item.type === filter.type,
        );
        if (!row) {
          row = {
            _id: new Types.ObjectId(),
            name: filter.name,
            type: filter.type,
          };
          categories.push(row);
        }
        return row;
      },
    ),
    find: jest.fn((filter: { _id?: { $in: Types.ObjectId[] } }) => ({
      lean: async () => {
        const ids = new Set((filter._id?.$in ?? []).map((id) => String(id)));
        return categories.filter((row) => ids.has(String(row._id)));
      },
    })),
  };
  const txModel = {
    create: jest.fn(async (doc: Record<string, unknown>) => {
      const created = { _id: new Types.ObjectId(), ...doc };
      txs.push(created);
      return created;
    }),
    find: jest.fn(
      (filter: {
        user_id: Types.ObjectId;
        occurred_on?: string | { $gte: string; $lte: string };
        amount_minor?: number;
        source?: { $ne: string };
      }) => {
        const matched = txs.filter((row) => {
          if (String(row.user_id) !== String(filter.user_id)) return false;
          const on = String(row.occurred_on);
          if (typeof filter.occurred_on === 'string') {
            if (on !== filter.occurred_on) return false;
          } else if (filter.occurred_on) {
            if (on < filter.occurred_on.$gte || on > filter.occurred_on.$lte) {
              return false;
            }
          }
          if (
            typeof filter.amount_minor === 'number' &&
            row.amount_minor !== filter.amount_minor
          ) {
            return false;
          }
          if (filter.source?.$ne && row.source === filter.source.$ne) {
            return false;
          }
          return true;
        });
        const lean = async () => matched;
        return {
          lean,
          sort: () => ({
            limit: () => ({ lean }),
          }),
        };
      },
    ),
  };

  const service = new SpendService(
    walletModel as never,
    categoryModel as never,
    txModel as never,
  );
  return { service, created: { txs, wallets, categories } };
}
