import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';

import { isMongoDuplicateKey } from 'src/data-access/transaction.mongo.adapter';

import { SupportAiDraft } from './schemas/support-ai-draft.schema';
import { SupportAiSpend } from './schemas/support-ai-spend.schema';
import {
  SupportAiStorePort,
  type NewSupportAiDraft,
  type StoredSupportAiDraft,
} from './support-ai-store.port';

/** Every field a draft carries, for the lean reads. */
const DRAFT_FIELDS =
  '-_id thread_id message_id kind decision bubbles sticker handoff_reason handoff_priority summary_for_staff recheck confidence lookups_used cost_micros created_at expire_at';

/**
 * `SupportAiStorePort` on MongoDB: `support_ai_drafts` (one draft per thread
 * and message, a TTL index on `expire_at`) and `support_ai_spend` (one row
 * per Bangkok month, added to with `$inc`).
 */
@Injectable()
export class MongoSupportAiStoreAdapter extends SupportAiStorePort {
  constructor(
    @InjectModel(SupportAiDraft.name)
    private readonly drafts: Model<SupportAiDraft>,
    @InjectModel(SupportAiSpend.name)
    private readonly spend: Model<SupportAiSpend>,
  ) {
    super();
  }

  async recordDraft(draft: NewSupportAiDraft): Promise<'stored' | 'duplicate'> {
    try {
      await this.drafts.create([draft]);
      return 'stored';
    } catch (error) {
      if (isMongoDuplicateKey(error)) return 'duplicate';
      throw error;
    }
  }

  async latestDraft(
    threadId: string,
    now: Date,
  ): Promise<StoredSupportAiDraft | null> {
    return (await this.drafts
      .findOne({ thread_id: threadId, expire_at: { $gt: now } })
      .sort({ created_at: -1, _id: -1 })
      .select(DRAFT_FIELDS)
      .lean()
      .exec()) as StoredSupportAiDraft | null;
  }

  async deleteExpiredDrafts(now: Date): Promise<number> {
    const result = await this.drafts
      .deleteMany({ expire_at: { $lte: now } })
      .exec();
    return result.deletedCount ?? 0;
  }

  async monthSpendMicros(month: string): Promise<number> {
    const row = (await this.spend
      .findOne({ month })
      .select('-_id cost_micros')
      .lean()
      .exec()) as { cost_micros?: number } | null;
    return row?.cost_micros ?? 0;
  }

  async addSpendMicros(month: string, micros: number): Promise<void> {
    await this.spend
      .updateOne({ month }, { $inc: { cost_micros: micros } }, { upsert: true })
      .exec();
  }
}

/** The inbox AI store's port, on MongoDB, for a module's providers. */
export const SUPPORT_AI_STORE_PORT_PROVIDER: Provider = {
  provide: SupportAiStorePort,
  useClass: MongoSupportAiStoreAdapter,
};
