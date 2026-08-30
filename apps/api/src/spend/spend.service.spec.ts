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
    findOne: jest.fn(
      (filter: { _id: Types.ObjectId; user_id: Types.ObjectId }) => ({
        lean: async () =>
          txs.find(
            (row) =>
              String(row._id) === String(filter._id) &&
              String(row.user_id) === String(filter.user_id),
          ) ?? null,
      }),
    ),
    updateOne: jest.fn(
      async (
        filter: { _id: Types.ObjectId; user_id: Types.ObjectId },
        update: { $set: Record<string, unknown> },
      ) => {
        const row = txs.find(
          (item) =>
            String(item._id) === String(filter._id) &&
            String(item.user_id) === String(filter.user_id),
        );
        if (!row) return { matchedCount: 0 };
        Object.assign(row, update.$set);
        return { matchedCount: 1 };
      },
    ),
    deleteOne: jest.fn(
      async (filter: { _id: Types.ObjectId; user_id: Types.ObjectId }) => {
        const index = txs.findIndex(
          (item) =>
            String(item._id) === String(filter._id) &&
            String(item.user_id) === String(filter.user_id),
        );
        if (index < 0) return { deletedCount: 0 };
        txs.splice(index, 1);
        return { deletedCount: 1 };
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

const OTHER_USER_ID = '507f1f77bcf86cd799439012';

/**
 * Owner call 2026-08-30: a member must be able to fix a typo without deleting
 * and retyping the row.
 *
 * The amount is a different matter from the filing. Category and note are the
 * member's own words about their own row, so they are always theirs to change.
 * The AMOUNT of a row GoGoCash filled in — a cashback mirror, or a line the bank
 * sent us — is not: editing it would leave GoGoSpend telling a different story
 * from the wallet the number came from. Those rows can still be deleted, which
 * removes the disagreement instead of hiding it.
 */
describe('SpendService editing', () => {
  it('given a row the member typed > then the amount, date, category and note all change', async () => {
    const { service } = makeService();
    const added = await service.addTx(USER_ID, {
      amount_minor: 6500,
      type: 'expense',
      occurred_on: '2026-08-30',
      category: 'Food',
      note: 'noodles',
    });

    await service.updateTx(USER_ID, added.id, {
      amount_minor: 7000,
      occurred_on: '2026-08-29',
      category: 'Travel',
      note: 'taxi',
    });

    const [row] = await service.listTxs(USER_ID, '2026-08');
    expect(row).toMatchObject({
      amount_minor: 7000,
      occurred_on: '2026-08-29',
      category: 'Travel',
      note: 'taxi',
    });
  });

  it('given a cashback row > then the filing changes but the amount is refused', async () => {
    const { service, created } = makeService();
    const added = await service.addTx(USER_ID, {
      amount_minor: 2400,
      type: 'income',
      occurred_on: '2026-08-30',
      category: 'Cashback',
      merchant: 'Shopee',
      source: 'autolog',
    });

    await service.updateTx(USER_ID, added.id, {
      category: 'Bonus',
      note: 'from the app',
    });
    expect(created.txs[0]).toMatchObject({
      category: 'Bonus',
      note: 'from the app',
      amount_minor: 2400,
    });

    await expect(
      service.updateTx(USER_ID, added.id, { amount_minor: 9999 }),
    ).rejects.toMatchObject({ response: { code: 'SPEND_AMOUNT_LOCKED' } });
    expect(created.txs[0]).toMatchObject({ amount_minor: 2400 });
  });

  it("given another member's row > then it is not found, edited or leaked", async () => {
    const { service } = makeService();
    const added = await service.addTx(USER_ID, {
      amount_minor: 6500,
      type: 'expense',
      occurred_on: '2026-08-30',
      category: 'Food',
    });

    await expect(
      service.updateTx(OTHER_USER_ID, added.id, { amount_minor: 1 }),
    ).rejects.toMatchObject({ response: { code: 'SPEND_TX_NOT_FOUND' } });
  });

  it('given a nonsense id > then it is rejected before any lookup', async () => {
    const { service } = makeService();
    await expect(
      service.updateTx(USER_ID, 'not-an-id', { note: 'x' }),
    ).rejects.toMatchObject({ response: { code: 'SPEND_TX_NOT_FOUND' } });
  });
});

describe('SpendService deleting', () => {
  it('given a row the member owns > then it leaves the list and the month total', async () => {
    const { service } = makeService();
    const added = await service.addTx(USER_ID, {
      amount_minor: 6500,
      type: 'expense',
      occurred_on: '2026-08-30',
      category: 'Food',
    });

    await service.deleteTx(USER_ID, added.id);

    expect(await service.listTxs(USER_ID, '2026-08')).toEqual([]);
    expect(await service.summary(USER_ID, '2026-08')).toMatchObject({
      expense_minor: 0,
      tx_count: 0,
    });
  });

  it('given a cashback row > then it can still be removed', async () => {
    const { service } = makeService();
    const added = await service.addTx(USER_ID, {
      amount_minor: 2400,
      type: 'income',
      occurred_on: '2026-08-30',
      category: 'Cashback',
      merchant: 'Shopee',
      source: 'autolog',
    });

    await service.deleteTx(USER_ID, added.id);
    expect(await service.listTxs(USER_ID, '2026-08')).toEqual([]);
  });

  it("given another member's row > then nothing is deleted", async () => {
    const { service, created } = makeService();
    const added = await service.addTx(USER_ID, {
      amount_minor: 6500,
      type: 'expense',
      occurred_on: '2026-08-30',
      category: 'Food',
    });

    await expect(
      service.deleteTx(OTHER_USER_ID, added.id),
    ).rejects.toMatchObject({ response: { code: 'SPEND_TX_NOT_FOUND' } });
    expect(created.txs).toHaveLength(1);
  });
});
