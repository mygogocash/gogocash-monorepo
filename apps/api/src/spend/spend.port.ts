import type { Types } from 'mongoose';

import type { SpendTxSource } from '@gogocash/contracts';

/**
 * Spend diary data access for `SpendService` (#6404 Part 3). Wallets,
 * categories and transactions are owned here; Offer reads for missed cashback
 * sit on `SpendMissedCashbackOfferPort`. Each method is the query the service
 * sent before the move, call for call.
 */

export type SpendCategoryRow = {
  _id: Types.ObjectId;
  name: string;
  type: 'expense' | 'income';
  emoji?: string;
  hue?: string;
};

export type SpendWalletRow = {
  _id: Types.ObjectId;
  name: string;
};

export type SpendTxRow = {
  _id: Types.ObjectId;
  user_id: Types.ObjectId;
  wallet_id: Types.ObjectId;
  category_id: Types.ObjectId;
  type: 'expense' | 'income' | 'transfer';
  amount_minor: number;
  occurred_on: string;
  note?: string;
  merchant?: string;
  tags?: string[];
  source?: string;
  category?: string;
  fingerprint?: string;
  external_ref?: string;
};

export type NewSpendTx = {
  user_id: Types.ObjectId;
  wallet_id: Types.ObjectId;
  category_id: Types.ObjectId;
  type: 'expense' | 'income' | 'transfer';
  amount_minor: number;
  occurred_on: string;
  note: string;
  merchant: string;
  tags: string[];
  source: SpendTxSource;
  import_id: null;
  external_ref: string;
  fingerprint: string;
};

export abstract class SpendPort {
  /** `findOne({ _id, user_id }).lean()` for update and delete guards. */
  abstract findTxForMember(
    userId: Types.ObjectId,
    txId: Types.ObjectId,
  ): Promise<SpendTxRow | null>;

  /** Month window read for summary and list. */
  abstract listTxsInMonth(
    userId: Types.ObjectId,
    start: string,
    end: string,
  ): Promise<SpendTxRow[]>;

  /** Unbounded read for month dropdown totals. */
  abstract listAllTxsForMember(userId: Types.ObjectId): Promise<SpendTxRow[]>;

  /** Newest-first capped list for the month page. */
  abstract listTxsInMonthPage(
    userId: Types.ObjectId,
    start: string,
    end: string,
    limit: number,
  ): Promise<SpendTxRow[]>;

  /** Autolog dedup candidates: same day, amount, non-autolog source. */
  abstract findImportedDupCandidates(
    userId: Types.ObjectId,
    occurredOn: string,
    amountMinor: number,
  ): Promise<SpendTxRow[]>;

  abstract createTx(row: NewSpendTx): Promise<SpendTxRow>;

  abstract findTxByFingerprint(
    userId: Types.ObjectId,
    fingerprint: string,
  ): Promise<SpendTxRow | null>;

  abstract updateTxFields(
    userId: Types.ObjectId,
    txId: Types.ObjectId,
    set: Record<string, unknown>,
  ): Promise<void>;

  /** Returns deletedCount from `deleteOne`. */
  abstract deleteTxForMember(
    userId: Types.ObjectId,
    txId: Types.ObjectId,
  ): Promise<number>;

  abstract listCategoriesNewestFirst(
    userId: Types.ObjectId,
  ): Promise<SpendCategoryRow[]>;

  abstract findCategoriesByIds(
    ids: Types.ObjectId[],
  ): Promise<SpendCategoryRow[]>;

  abstract findWalletsByIds(ids: Types.ObjectId[]): Promise<SpendWalletRow[]>;

  /** Wallet upsert on manual `addTx` (Cash default name included). */
  abstract upsertWalletOnAdd(
    userId: Types.ObjectId,
    walletName: string,
  ): Promise<SpendWalletRow>;

  /** Category upsert on manual `addTx` and on `updateTx` category change. */
  abstract upsertCategoryForTx(
    userId: Types.ObjectId,
    name: string,
    type: 'expense' | 'income',
  ): Promise<SpendCategoryRow>;

  /** Category upsert on `createCategory` with cosmetic `$set` fields. */
  abstract upsertCategoryManage(
    userId: Types.ObjectId,
    name: string,
    type: 'expense' | 'income',
    setFields: Record<string, unknown>,
  ): Promise<SpendCategoryRow>;
}
