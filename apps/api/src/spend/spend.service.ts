import { Injectable, Logger, Optional } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import { AnalyticsService } from 'src/analytics/analytics.service';
import { Offer } from 'src/offer/schemas/offer.schema';
import type { SpendTxSource } from '@gogocash/contracts';

import { spendRowFingerprint } from './mappers/parse-spend-file';
import { SpendCategory } from './schemas/spend-category.schema';
import { SpendTx } from './schemas/spend-tx.schema';
import { SpendWallet } from './schemas/spend-wallet.schema';

export type AddSpendTxInput = {
  amount_minor: number;
  type: 'expense' | 'income' | 'transfer';
  occurred_on: string;
  category: string;
  wallet_name?: string;
  note?: string;
  merchant?: string;
  source?: SpendTxSource;
};

@Injectable()
export class SpendService {
  private readonly logger = new Logger(SpendService.name);

  constructor(
    @InjectModel(SpendWallet.name)
    private readonly walletModel: Model<SpendWallet>,
    @InjectModel(SpendCategory.name)
    private readonly categoryModel: Model<SpendCategory>,
    @InjectModel(SpendTx.name)
    private readonly txModel: Model<SpendTx>,
    @Optional() private readonly analytics?: AnalyticsService,
    @Optional()
    @InjectModel(Offer.name)
    private readonly offerModel?: Model<Offer>,
  ) {}

  async summary(userId: string, month: string) {
    const userOid = new Types.ObjectId(userId);
    const { start, end } = monthBounds(month);
    const txs = await this.txModel
      .find({
        user_id: userOid,
        occurred_on: { $gte: start, $lte: end },
      })
      .lean();
    const expense = txs
      .filter((row) => row.type === 'expense')
      .reduce((sum, row) => sum + row.amount_minor, 0);
    const income = txs
      .filter((row) => row.type === 'income')
      .reduce((sum, row) => sum + row.amount_minor, 0);
    const pieMap = new Map<string, number>();
    for (const row of txs) {
      if (row.type !== 'expense') continue;
      pieMap.set(
        String(row.category_id),
        (pieMap.get(String(row.category_id)) ?? 0) + row.amount_minor,
      );
    }
    const categoryIds = [...pieMap.keys()].map((id) => new Types.ObjectId(id));
    const categories = categoryIds.length
      ? await this.categoryModel.find({ _id: { $in: categoryIds } }).lean()
      : [];
    const nameById = new Map(
      categories.map((cat) => [String(cat._id), cat.name]),
    );
    const pie = [...pieMap.entries()].map(([id, amount_minor]) => ({
      category: nameById.get(id) ?? 'Other',
      amount_minor,
    }));
    return {
      month: start.slice(0, 7),
      expense_minor: expense,
      income_minor: income,
      pie,
      tx_count: txs.length,
    };
  }

  async listTxs(userId: string, month: string) {
    const userOid = new Types.ObjectId(userId);
    const { start, end } = monthBounds(month);
    const txs = await this.txModel
      .find({
        user_id: userOid,
        occurred_on: { $gte: start, $lte: end },
      })
      .sort({ occurred_on: -1, _id: -1 })
      .limit(200)
      .lean();
    const categoryIds = [...new Set(txs.map((row) => String(row.category_id)))];
    const categories = categoryIds.length
      ? await this.categoryModel
          .find({
            _id: { $in: categoryIds.map((id) => new Types.ObjectId(id)) },
          })
          .lean()
      : [];
    const nameById = new Map(
      categories.map((cat) => [String(cat._id), cat.name]),
    );
    const cashbackByMerchant = await this.matchMissedCashback(
      txs.map((row) => row.merchant ?? ''),
    );
    return txs.map((row) => {
      const merchant = row.merchant ?? '';
      const tags = row.tags ?? [];
      return {
        id: String(row._id),
        occurred_on: row.occurred_on,
        type: row.type,
        amount_minor: row.amount_minor,
        category: nameById.get(String(row.category_id)) ?? 'Other',
        merchant,
        note: row.note,
        source: row.source,
        tags,
        compare: tags.includes('compare'),
        missed_cashback: cashbackByMerchant.get(normalizeMerchant(merchant)),
      };
    });
  }

  async addTx(userId: string, input: AddSpendTxInput) {
    const userOid = new Types.ObjectId(userId);
    const walletName = input.wallet_name?.trim() || 'Cash';
    const categoryName = input.category.trim() || 'Other';
    const wallet = await this.walletModel.findOneAndUpdate(
      { user_id: userOid, name: walletName },
      {
        $setOnInsert: {
          user_id: userOid,
          name: walletName,
          kind: 'cash',
          currency: 'THB',
          source: 'manual',
          import_id: null,
        },
      },
      { upsert: true, returnDocument: 'after' },
    );
    const categoryType = input.type === 'income' ? 'income' : 'expense';
    const category = await this.categoryModel.findOneAndUpdate(
      { user_id: userOid, name: categoryName, type: categoryType },
      {
        $setOnInsert: {
          user_id: userOid,
          name: categoryName,
          type: categoryType,
          source: 'manual',
        },
      },
      { upsert: true, returnDocument: 'after' },
    );
    if (!wallet || !category) {
      throw new Error('spend wallet or category upsert failed');
    }
    const source: SpendTxSource =
      input.source === 'autolog' ? 'autolog' : 'manual';
    const merchant = input.merchant ?? '';
    const note = input.note ?? '';
    if (source === 'autolog') {
      const importedDup = await this.findImportedDup(
        userOid,
        input.occurred_on,
        input.amount_minor,
        merchant,
      );
      if (importedDup) {
        return { id: importedDup, duplicate: true };
      }
    }
    const tags = withCompareTag([], categoryName, merchant, note);
    const row = {
      occurred_on: input.occurred_on,
      type: input.type,
      amount_minor: input.amount_minor,
      category: categoryName,
      wallet_name: walletName,
      merchant,
      note,
      tags,
    };
    const fingerprint = spendRowFingerprint(source, row);
    try {
      const created = await this.txModel.create({
        user_id: userOid,
        wallet_id: wallet._id,
        category_id: category._id,
        type: input.type,
        amount_minor: input.amount_minor,
        occurred_on: input.occurred_on,
        note,
        merchant,
        tags,
        source,
        import_id: null,
        fingerprint,
      });
      this.analytics
        ?.capture(
          'spend_tx_added',
          { userId, distinctId: userId, platform: 'api' },
          { source },
        )
        ?.catch((error: unknown) => {
          this.logger.error(
            `Analytics emit failed for spend_tx_added: ${
              error instanceof Error ? error.name : 'unknown error'
            }`,
          );
        });
      return { id: String(created._id), duplicate: false };
    } catch (error) {
      if (!isDuplicateKey(error)) throw error;
      const existing = await this.txModel
        .findOne({ user_id: userOid, fingerprint })
        .lean();
      return { id: String(existing?._id ?? fingerprint), duplicate: true };
    }
  }

  private async findImportedDup(
    userOid: Types.ObjectId,
    occurredOn: string,
    amountMinor: number,
    merchant: string,
  ): Promise<string | null> {
    const candidates = await this.txModel
      .find({
        user_id: userOid,
        occurred_on: occurredOn,
        amount_minor: amountMinor,
        source: { $ne: 'autolog' },
      })
      .lean();
    const needle = normalizeMerchant(merchant);
    const hit = candidates.find(
      (row) => normalizeMerchant(String(row.merchant ?? '')) === needle,
    );
    return hit ? String(hit._id) : null;
  }

  private async matchMissedCashback(
    merchants: string[],
  ): Promise<Map<string, { href: string; offer_name: string }>> {
    const found = new Map<string, { href: string; offer_name: string }>();
    if (!this.offerModel) return found;
    const unique = [
      ...new Set(
        merchants.map(normalizeMerchant).filter((name) => name.length >= 3),
      ),
    ];
    if (unique.length === 0) return found;
    const offers = await this.offerModel
      .find({ status: 'approved' })
      .select({ offer_name: 1, merchant_id: 1 })
      .limit(2000)
      .lean();
    for (const merchant of unique) {
      const match = offers.find((offer) => {
        const name = normalizeMerchant(String(offer.offer_name ?? ''));
        return (
          name.length >= 3 &&
          (name.includes(merchant) || merchant.includes(name))
        );
      });
      if (match) {
        found.set(merchant, {
          href: `/offer/${match.merchant_id}`,
          offer_name: String(match.offer_name),
        });
      }
    }
    return found;
  }
}

const COMPARE_HINT =
  /hotel|flight|airbnb|agoda|booking|klook|travel|trip|โรงแรม|ตั๋ว|เที่ยว|เครื่องบิน|vé máy bay|khách sạn/i;

function withCompareTag(
  tags: string[],
  category: string,
  merchant: string,
  note: string,
): string[] {
  if (tags.includes('compare')) return tags;
  if (COMPARE_HINT.test(`${category} ${merchant} ${note}`)) {
    return [...tags, 'compare'];
  }
  return tags;
}

function normalizeMerchant(value: string): string {
  return value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^a-z0-9\u0e00-\u0e7f]+/g, '');
}

function isDuplicateKey(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: number }).code === 11000
  );
}

function monthBounds(month: string): { start: string; end: string } {
  const match = /^(\d{4})-(\d{2})$/.exec(month.trim());
  const now = new Date();
  const year = match ? Number(match[1]) : now.getUTCFullYear();
  const mon = match ? Number(match[2]) : now.getUTCMonth() + 1;
  const start = `${String(year).padStart(4, '0')}-${String(mon).padStart(2, '0')}-01`;
  const last = new Date(Date.UTC(year, mon, 0)).getUTCDate();
  const end = `${String(year).padStart(4, '0')}-${String(mon).padStart(2, '0')}-${String(last).padStart(2, '0')}`;
  return { start, end };
}
