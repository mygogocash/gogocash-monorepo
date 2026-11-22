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

function newHexId(): string {
  return new Types.ObjectId().toHexString();
}

function eqId(left: unknown, right: string): boolean {
  return String(left).toLowerCase() === right.toLowerCase();
}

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
    userId: string,
    txId: string,
  ): Promise<SpendTxRow | null> {
    this.fail();
    const hit = this.txs.find(
      (row) => eqId(row._id, txId) && eqId(row.user_id, userId),
    );
    return (hit as SpendTxRow | undefined) ?? null;
  }

  async listTxsInMonth(
    userId: string,
    start: string,
    end: string,
  ): Promise<SpendTxRow[]> {
    this.fail();
    return this.txs.filter(
      (row) =>
        eqId(row.user_id, userId) &&
        String(row.occurred_on) >= start &&
        String(row.occurred_on) <= end,
    ) as SpendTxRow[];
  }

  async listAllTxsForMember(userId: string): Promise<SpendTxRow[]> {
    this.fail();
    return this.txs.filter((row) => eqId(row.user_id, userId)) as SpendTxRow[];
  }

  async listTxsInMonthPage(
    userId: string,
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
        return b._id.localeCompare(a._id);
      },
    );
    return rows.slice(0, limit);
  }

  async findImportedDupCandidates(
    userId: string,
    occurredOn: string,
    amountMinor: number,
  ): Promise<SpendTxRow[]> {
    this.fail();
    return this.txs.filter(
      (row) =>
        eqId(row.user_id, userId) &&
        row.occurred_on === occurredOn &&
        row.amount_minor === amountMinor &&
        row.source !== 'autolog',
    ) as SpendTxRow[];
  }

  async createTx(row: NewSpendTx): Promise<SpendTxRow> {
    this.fail();
    const clash = this.txs.some(
      (stored) =>
        eqId(stored.user_id, row.user_id) &&
        stored.fingerprint === row.fingerprint,
    );
    if (clash) {
      throw new DuplicateKeyError('spend tx fingerprint duplicate');
    }
    const created: SpendTxRow = {
      _id: newHexId(),
      user_id: row.user_id,
      wallet_id: row.wallet_id,
      category_id: row.category_id,
      type: row.type,
      amount_minor: row.amount_minor,
      occurred_on: row.occurred_on,
      note: row.note,
      merchant: row.merchant,
      tags: row.tags,
      source: row.source,
      import_id: null,
      external_ref: row.external_ref,
      fingerprint: row.fingerprint,
    };
    this.txs.push(created);
    return created;
  }

  async findTxByFingerprint(
    userId: string,
    fingerprint: string,
  ): Promise<SpendTxRow | null> {
    this.fail();
    const hit = this.txs.find(
      (row) => eqId(row.user_id, userId) && row.fingerprint === fingerprint,
    );
    return (hit as SpendTxRow | undefined) ?? null;
  }

  async updateTxFields(
    userId: string,
    txId: string,
    set: Record<string, unknown>,
  ): Promise<void> {
    this.fail();
    const row = this.txs.find(
      (item) => eqId(item._id, txId) && eqId(item.user_id, userId),
    );
    if (row) Object.assign(row, set);
  }

  async deleteTxForMember(userId: string, txId: string): Promise<number> {
    this.fail();
    const index = this.txs.findIndex(
      (item) => eqId(item._id, txId) && eqId(item.user_id, userId),
    );
    if (index < 0) return 0;
    this.txs.splice(index, 1);
    return 1;
  }

  async listCategoriesNewestFirst(userId: string): Promise<SpendCategoryRow[]> {
    this.fail();
    return this.categories.filter((row) =>
      eqId(row.user_id, userId),
    ) as SpendCategoryRow[];
  }

  async findCategoriesByIds(ids: string[]): Promise<SpendCategoryRow[]> {
    this.fail();
    const set = new Set(ids.map((id) => id.toLowerCase()));
    return this.categories.filter((row) =>
      set.has(String(row._id).toLowerCase()),
    ) as SpendCategoryRow[];
  }

  async findWalletsByIds(ids: string[]): Promise<SpendWalletRow[]> {
    this.fail();
    const set = new Set(ids.map((id) => id.toLowerCase()));
    return this.wallets.filter((row) =>
      set.has(String(row._id).toLowerCase()),
    ) as SpendWalletRow[];
  }

  async upsertWalletOnAdd(
    userId: string,
    walletName: string,
  ): Promise<SpendWalletRow> {
    this.fail();
    let row = this.wallets.find(
      (item) => eqId(item.user_id, userId) && item.name === walletName,
    );
    if (!row) {
      row = {
        _id: newHexId(),
        user_id: userId,
        name: walletName,
      };
      this.wallets.push(row);
    }
    return row as SpendWalletRow;
  }

  async upsertCategoryForTx(
    userId: string,
    name: string,
    type: 'expense' | 'income',
  ): Promise<SpendCategoryRow> {
    this.fail();
    let row = this.categories.find(
      (item) =>
        eqId(item.user_id, userId) && item.name === name && item.type === type,
    );
    if (!row) {
      row = {
        _id: newHexId(),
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
    userId: string,
    name: string,
    type: 'expense' | 'income',
    setFields: Record<string, unknown>,
  ): Promise<SpendCategoryRow> {
    this.fail();
    let row = this.categories.find(
      (item) =>
        eqId(item.user_id, userId) && item.name === name && item.type === type,
    );
    if (!row) {
      row = { _id: newHexId(), user_id: userId, name, type };
      this.categories.push(row);
    }
    Object.assign(row, setFields);
    return row as SpendCategoryRow;
  }
}
