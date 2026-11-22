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

function newHexId(): string {
  return new Types.ObjectId().toHexString();
}

function eqId(left: unknown, right: string): boolean {
  return String(left).toLowerCase() === right.toLowerCase();
}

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
  type WalletStored = SpendWalletRow & { user_id: string };
  type CategoryStored = SpendCategoryRow & { user_id: string };
  const wallets: WalletStored[] = [];
  const categories: CategoryStored[] = [];
  const txs: StoredTx[] = [];

  const spend: SpendPort = {
    async findTxForMember(userId, txId) {
      return (
        txs.find((row) => eqId(row._id, txId) && eqId(row.user_id, userId)) ??
        null
      );
    },
    async listTxsInMonth(userId, start, end) {
      return txs.filter(
        (row) =>
          eqId(row.user_id, userId) &&
          row.occurred_on >= start &&
          row.occurred_on <= end,
      );
    },
    async listAllTxsForMember(userId) {
      return txs.filter((row) => eqId(row.user_id, userId));
    },
    async listTxsInMonthPage(userId, start, end, limit) {
      return txs
        .filter(
          (row) =>
            eqId(row.user_id, userId) &&
            row.occurred_on >= start &&
            row.occurred_on <= end,
        )
        .sort((a, b) => {
          if (a.occurred_on !== b.occurred_on) {
            return a.occurred_on < b.occurred_on ? 1 : -1;
          }
          return b._id.localeCompare(a._id);
        })
        .slice(0, limit);
    },
    async findImportedDupCandidates(userId, occurredOn, amountMinor) {
      return txs.filter(
        (row) =>
          eqId(row.user_id, userId) &&
          row.occurred_on === occurredOn &&
          row.amount_minor === amountMinor &&
          row.source !== 'autolog',
      );
    },
    async createTx(row: NewSpendTx) {
      const clash = txs.some(
        (stored) =>
          eqId(stored.user_id, row.user_id) &&
          stored.fingerprint === row.fingerprint,
      );
      if (clash) {
        throw new DuplicateKeyError('spend tx fingerprint duplicate');
      }
      const created: StoredTx = {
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
      txs.push(created);
      return created;
    },
    async findTxByFingerprint(userId, fingerprint) {
      return (
        txs.find(
          (row) => eqId(row.user_id, userId) && row.fingerprint === fingerprint,
        ) ?? null
      );
    },
    async updateTxFields(userId, txId, set) {
      const row = txs.find(
        (item) => eqId(item._id, txId) && eqId(item.user_id, userId),
      );
      if (!row) return;
      Object.assign(row, set);
    },
    async deleteTxForMember(userId, txId) {
      const index = txs.findIndex(
        (item) => eqId(item._id, txId) && eqId(item.user_id, userId),
      );
      if (index < 0) return 0;
      txs.splice(index, 1);
      return 1;
    },
    async listCategoriesNewestFirst(userId) {
      return categories.filter((row) => eqId(row.user_id, userId));
    },
    async findCategoriesByIds(ids) {
      const set = new Set(ids.map((id) => id.toLowerCase()));
      return categories.filter((row) => set.has(row._id.toLowerCase()));
    },
    async findWalletsByIds(ids) {
      const set = new Set(ids.map((id) => id.toLowerCase()));
      return wallets.filter((row) => set.has(row._id.toLowerCase()));
    },
    async upsertWalletOnAdd(userId, walletName) {
      let row = wallets.find(
        (item) => eqId(item.user_id, userId) && item.name === walletName,
      );
      if (!row) {
        row = { _id: newHexId(), user_id: userId, name: walletName };
        wallets.push(row);
      }
      return row;
    },
    async upsertCategoryForTx(userId, name, type) {
      let row = categories.find(
        (item) =>
          eqId(item.user_id, userId) &&
          item.name === name &&
          item.type === type,
      );
      if (!row) {
        row = { _id: newHexId(), user_id: userId, name, type };
        categories.push(row);
      }
      return row;
    },
    async upsertCategoryManage(userId, name, type, setFields) {
      let row = categories.find(
        (item) =>
          eqId(item.user_id, userId) &&
          item.name === name &&
          item.type === type,
      );
      if (!row) {
        row = { _id: newHexId(), user_id: userId, name, type };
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
