import type { SpendTxSource } from '@gogocash/contracts';

/**
 * Spend diary data access for `SpendService` (#6404 Part 3). Wallets,
 * categories and transactions are owned here; Offer reads for missed cashback
 * sit on `SpendMissedCashbackOfferPort`. Each method is the query the service
 * sent before the move, call for call.
 *
 * Ids cross as 24-character hex strings. Adapters convert at the store edge.
 * No Mongoose document and no BSON value comes back through these types.
 */

export type SpendCategoryRow = {
  _id: string;
  name: string;
  type: 'expense' | 'income';
  emoji?: string;
  hue?: string;
};

export type SpendWalletRow = {
  _id: string;
  name: string;
};

export type SpendTxRow = {
  _id: string;
  user_id: string;
  wallet_id: string;
  category_id: string;
  type: 'expense' | 'income' | 'transfer';
  amount_minor: number;
  occurred_on: string;
  note?: string;
  merchant?: string;
  tags?: string[];
  source?: string;
  import_id?: string | null;
  category?: string;
  fingerprint?: string;
  external_ref?: string;
};

export type NewSpendTx = {
  user_id: string;
  wallet_id: string;
  category_id: string;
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
    userId: string,
    txId: string,
  ): Promise<SpendTxRow | null>;

  /** Month window read for summary and list. */
  abstract listTxsInMonth(
    userId: string,
    start: string,
    end: string,
  ): Promise<SpendTxRow[]>;

  /** Unbounded read for month dropdown totals. */
  abstract listAllTxsForMember(userId: string): Promise<SpendTxRow[]>;

  /** Newest-first capped list for the month page. */
  abstract listTxsInMonthPage(
    userId: string,
    start: string,
    end: string,
    limit: number,
  ): Promise<SpendTxRow[]>;

  /** Autolog dedup candidates: same day, amount, non-autolog source. */
  abstract findImportedDupCandidates(
    userId: string,
    occurredOn: string,
    amountMinor: number,
  ): Promise<SpendTxRow[]>;

  abstract createTx(row: NewSpendTx): Promise<SpendTxRow>;

  abstract findTxByFingerprint(
    userId: string,
    fingerprint: string,
  ): Promise<SpendTxRow | null>;

  abstract updateTxFields(
    userId: string,
    txId: string,
    set: Record<string, unknown>,
  ): Promise<void>;

  /** Returns deletedCount from `deleteOne`. */
  abstract deleteTxForMember(userId: string, txId: string): Promise<number>;

  abstract listCategoriesNewestFirst(
    userId: string,
  ): Promise<SpendCategoryRow[]>;

  abstract findCategoriesByIds(ids: string[]): Promise<SpendCategoryRow[]>;

  abstract findWalletsByIds(ids: string[]): Promise<SpendWalletRow[]>;

  /** Wallet upsert on manual `addTx` (Cash default name included). */
  abstract upsertWalletOnAdd(
    userId: string,
    walletName: string,
  ): Promise<SpendWalletRow>;

  /** Category upsert on manual `addTx` and on `updateTx` category change. */
  abstract upsertCategoryForTx(
    userId: string,
    name: string,
    type: 'expense' | 'income',
  ): Promise<SpendCategoryRow>;

  /** Category upsert on `createCategory` with cosmetic `$set` fields. */
  abstract upsertCategoryManage(
    userId: string,
    name: string,
    type: 'expense' | 'income',
    setFields: Record<string, unknown>,
  ): Promise<SpendCategoryRow>;
}
