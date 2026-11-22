import { Types } from 'mongoose';

import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';

import {
  SpendPort,
  type NewSpendTx,
  type SpendCategoryRow,
  type SpendTxRow,
  type SpendWalletRow,
} from './spend.port';

type Row = Record<string, unknown>;

/**
 * In-memory `SpendPort` for contract tests in CI (#6404 Part 3). Unique keys
 * on wallet, category and fingerprint match the MongoDB indexes.
 */
export class FakeSpendPort extends SpendPort {
  readonly wallets: Row[] = [];
  readonly categories: Row[] = [];
  readonly txs: Row[] = [];
  failWith?: Error;

  private fail() {
    if (this.failWith) throw this.failWith;
  }

  async findTxForMember(
    userId: Types.ObjectId,
    txId: Types.ObjectId,
  ): Promise<SpendTxRow | null> {
    this.fail();
    const hit = this.txs.find(
      (row) =>
        String(row._id) === String(txId) &&
        String(row.user_id) === String(userId),
    );
    return (hit as SpendTxRow | undefined) ?? null;
  }

  async listTxsInMonth(
    userId: Types.ObjectId,
    start: string,
    end: string,
  ): Promise<SpendTxRow[]> {
    this.fail();
    return this.txs.filter(
      (row) =>
        String(row.user_id) === String(userId) &&
        String(row.occurred_on) >= start &&
        String(row.occurred_on) <= end,
    ) as SpendTxRow[];
  }

  async listAllTxsForMember(userId: Types.ObjectId): Promise<SpendTxRow[]> {
    this.fail();
    return this.txs.filter(
      (row) => String(row.user_id) === String(userId),
    ) as SpendTxRow[];
  }

  async listTxsInMonthPage(
    userId: Types.ObjectId,
    start: string,
    end: string,
    limit: number,
  ): Promise<SpendTxRow[]> {
    this.fail();
    const rows = (await this.listTxsInMonth(userId, start, end)).sort(
      (a, b) => {
        if (a.occurred_on !== b.occurred_on) {
          return a.occurred_on < b.occurred_on ? 1 : -1;
        }
        return String(b._id).localeCompare(String(a._id));
      },
    );
    return rows.slice(0, limit);
  }

  async findImportedDupCandidates(
    userId: Types.ObjectId,
    occurredOn: string,
    amountMinor: number,
  ): Promise<SpendTxRow[]> {
    this.fail();
    return this.txs.filter(
      (row) =>
        String(row.user_id) === String(userId) &&
        row.occurred_on === occurredOn &&
        row.amount_minor === amountMinor &&
        row.source !== 'autolog',
    ) as SpendTxRow[];
  }

  async createTx(row: NewSpendTx): Promise<SpendTxRow> {
    this.fail();
    const clash = this.txs.some(
      (stored) =>
        String(stored.user_id) === String(row.user_id) &&
        stored.fingerprint === row.fingerprint,
    );
    if (clash) {
      throw new DuplicateKeyError('spend tx fingerprint duplicate');
    }
    const created = { _id: new Types.ObjectId(), ...row };
    this.txs.push(created);
    return created as SpendTxRow;
  }

  async findTxByFingerprint(
    userId: Types.ObjectId,
    fingerprint: string,
  ): Promise<SpendTxRow | null> {
    this.fail();
    const hit = this.txs.find(
      (row) =>
        String(row.user_id) === String(userId) &&
        row.fingerprint === fingerprint,
    );
    return (hit as SpendTxRow | undefined) ?? null;
  }

  async updateTxFields(
    userId: Types.ObjectId,
    txId: Types.ObjectId,
    set: Record<string, unknown>,
  ): Promise<void> {
    this.fail();
    const row = this.txs.find(
      (item) =>
        String(item._id) === String(txId) &&
        String(item.user_id) === String(userId),
    );
    if (row) Object.assign(row, set);
  }

  async deleteTxForMember(
    userId: Types.ObjectId,
    txId: Types.ObjectId,
  ): Promise<number> {
    this.fail();
    const index = this.txs.findIndex(
      (item) =>
        String(item._id) === String(txId) &&
        String(item.user_id) === String(userId),
    );
    if (index < 0) return 0;
    this.txs.splice(index, 1);
    return 1;
  }

  async listCategoriesNewestFirst(
    userId: Types.ObjectId,
  ): Promise<SpendCategoryRow[]> {
    this.fail();
    return this.categories.filter(
      (row) => String(row.user_id) === String(userId),
    ) as SpendCategoryRow[];
  }

  async findCategoriesByIds(
    ids: Types.ObjectId[],
  ): Promise<SpendCategoryRow[]> {
    this.fail();
    const set = new Set(ids.map((id) => String(id)));
    return this.categories.filter((row) =>
      set.has(String(row._id)),
    ) as SpendCategoryRow[];
  }

  async findWalletsByIds(ids: Types.ObjectId[]): Promise<SpendWalletRow[]> {
    this.fail();
    const set = new Set(ids.map((id) => String(id)));
    return this.wallets.filter((row) =>
      set.has(String(row._id)),
    ) as SpendWalletRow[];
  }

  async upsertWalletOnAdd(
    userId: Types.ObjectId,
    walletName: string,
  ): Promise<SpendWalletRow> {
    this.fail();
    let row = this.wallets.find(
      (item) =>
        String(item.user_id) === String(userId) && item.name === walletName,
    );
    if (!row) {
      row = {
        _id: new Types.ObjectId(),
        user_id: userId,
        name: walletName,
        kind: 'cash',
        currency: 'THB',
        source: 'manual',
        import_id: null,
      };
      this.wallets.push(row);
    }
    return row as SpendWalletRow;
  }

  async upsertCategoryForTx(
    userId: Types.ObjectId,
    name: string,
    type: 'expense' | 'income',
  ): Promise<SpendCategoryRow> {
    this.fail();
    let row = this.categories.find(
      (item) =>
        String(item.user_id) === String(userId) &&
        item.name === name &&
        item.type === type,
    );
    if (!row) {
      row = {
        _id: new Types.ObjectId(),
        user_id: userId,
        name,
        type,
        source: 'manual',
      };
      this.categories.push(row);
    }
    return row as SpendCategoryRow;
  }

  async upsertCategoryManage(
    userId: Types.ObjectId,
    name: string,
    type: 'expense' | 'income',
    setFields: Record<string, unknown>,
  ): Promise<SpendCategoryRow> {
    this.fail();
    let row = this.categories.find(
      (item) =>
        String(item.user_id) === String(userId) &&
        item.name === name &&
        item.type === type,
    );
    if (!row) {
      row = { _id: new Types.ObjectId(), user_id: userId, name, type };
      this.categories.push(row);
    }
    Object.assign(row, setFields);
    return row as SpendCategoryRow;
  }
}
