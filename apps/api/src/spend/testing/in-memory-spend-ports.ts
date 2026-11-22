import { Types } from 'mongoose';

import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import {
  SpendMissedCashbackOfferPort,
  type SpendMissedCashbackOfferRow,
} from '../spend-missed-cashback-offer.port';
import {
  SpendPort,
  type NewSpendTx,
  type SpendCategoryRow,
  type SpendTxRow,
  type SpendWalletRow,
} from '../spend.port';

type StoredTx = SpendTxRow & { fingerprint: string; external_ref?: string };

/** In-memory spend ports for unit tests (#6404 Part 3). */
export function createInMemorySpendPorts(offerNames: string[] = []): {
  spend: SpendPort;
  offers: SpendMissedCashbackOfferPort | undefined;
  state: {
    txs: StoredTx[];
    wallets: SpendWalletRow[];
    categories: SpendCategoryRow[];
  };
} {
  type WalletStored = SpendWalletRow & { user_id: Types.ObjectId };
  type CategoryStored = SpendCategoryRow & { user_id: Types.ObjectId };
  const wallets: WalletStored[] = [];
  const categories: CategoryStored[] = [];
  const txs: StoredTx[] = [];

  const spend: SpendPort = {
    async findTxForMember(userId, txId) {
      return (
        txs.find(
          (row) =>
            String(row._id) === String(txId) &&
            String(row.user_id) === String(userId),
        ) ?? null
      );
    },
    async listTxsInMonth(userId, start, end) {
      return txs.filter(
        (row) =>
          String(row.user_id) === String(userId) &&
          row.occurred_on >= start &&
          row.occurred_on <= end,
      );
    },
    async listAllTxsForMember(userId) {
      return txs.filter((row) => String(row.user_id) === String(userId));
    },
    async listTxsInMonthPage(userId, start, end, limit) {
      return txs
        .filter(
          (row) =>
            String(row.user_id) === String(userId) &&
            row.occurred_on >= start &&
            row.occurred_on <= end,
        )
        .sort((a, b) => {
          if (a.occurred_on !== b.occurred_on) {
            return a.occurred_on < b.occurred_on ? 1 : -1;
          }
          return String(b._id).localeCompare(String(a._id));
        })
        .slice(0, limit);
    },
    async findImportedDupCandidates(userId, occurredOn, amountMinor) {
      return txs.filter(
        (row) =>
          String(row.user_id) === String(userId) &&
          row.occurred_on === occurredOn &&
          row.amount_minor === amountMinor &&
          row.source !== 'autolog',
      );
    },
    async createTx(row: NewSpendTx) {
      const clash = txs.some(
        (stored) =>
          String(stored.user_id) === String(row.user_id) &&
          stored.fingerprint === row.fingerprint,
      );
      if (clash) {
        throw new DuplicateKeyError('spend tx fingerprint duplicate');
      }
      const created = { _id: new Types.ObjectId(), ...row } as StoredTx;
      txs.push(created);
      return created;
    },
    async findTxByFingerprint(userId, fingerprint) {
      return (
        txs.find(
          (row) =>
            String(row.user_id) === String(userId) &&
            row.fingerprint === fingerprint,
        ) ?? null
      );
    },
    async updateTxFields(userId, txId, set) {
      const row = txs.find(
        (item) =>
          String(item._id) === String(txId) &&
          String(item.user_id) === String(userId),
      );
      if (!row) return;
      Object.assign(row, set);
    },
    async deleteTxForMember(userId, txId) {
      const index = txs.findIndex(
        (item) =>
          String(item._id) === String(txId) &&
          String(item.user_id) === String(userId),
      );
      if (index < 0) return 0;
      txs.splice(index, 1);
      return 1;
    },
    async listCategoriesNewestFirst(userId) {
      return categories.filter((row) => String(row.user_id) === String(userId));
    },
    async findCategoriesByIds(ids) {
      const set = new Set(ids.map((id) => String(id)));
      return categories.filter((row) => set.has(String(row._id)));
    },
    async findWalletsByIds(ids) {
      const set = new Set(ids.map((id) => String(id)));
      return wallets.filter((row) => set.has(String(row._id)));
    },
    async upsertWalletOnAdd(userId, walletName) {
      let row = wallets.find(
        (item) =>
          String(item.user_id) === String(userId) && item.name === walletName,
      );
      if (!row) {
        row = { _id: new Types.ObjectId(), user_id: userId, name: walletName };
        wallets.push(row);
      }
      return row;
    },
    async upsertCategoryForTx(userId, name, type) {
      let row = categories.find(
        (item) =>
          String(item.user_id) === String(userId) &&
          item.name === name &&
          item.type === type,
      );
      if (!row) {
        row = { _id: new Types.ObjectId(), user_id: userId, name, type };
        categories.push(row);
      }
      return row;
    },
    async upsertCategoryManage(userId, name, type, setFields) {
      let row = categories.find(
        (item) =>
          String(item.user_id) === String(userId) &&
          item.name === name &&
          item.type === type,
      );
      if (!row) {
        row = { _id: new Types.ObjectId(), user_id: userId, name, type };
        categories.push(row);
      }
      Object.assign(row, setFields);
      return row;
    },
  };

  const offers: SpendMissedCashbackOfferPort | undefined = offerNames.length
    ? {
        async listActiveOffersForMatch(): Promise<
          SpendMissedCashbackOfferRow[]
        > {
          return offerNames.map((offer_name, index) => ({
            offer_name,
            merchant_id: index + 1,
          }));
        },
      }
    : undefined;

  return {
    spend,
    offers,
    state: { txs, wallets, categories },
  };
}

export type InMemorySpendServiceBundle = ReturnType<
  typeof createInMemorySpendPorts
>;
