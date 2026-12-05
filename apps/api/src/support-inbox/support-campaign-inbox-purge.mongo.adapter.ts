import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Types, type Model } from 'mongoose';

import {
  CampaignInboxCursor,
  type CampaignInboxCursorDocument,
} from '../notification-campaign/schemas/campaign-inbox-cursor.schema';
import {
  CampaignInboxItem,
  type CampaignInboxItemDocument,
} from '../notification-campaign/schemas/campaign-inbox-item.schema';

import {
  SupportCampaignInboxPurgePort,
  type SupportCampaignInboxExpiredPage,
  type SupportCampaignInboxTarget,
} from './support-campaign-inbox-purge.port';

type IdRow = { _id: Types.ObjectId };

/** The time clauses of a target's rule, and the bound on its ids. */
type ExpiryRule = {
  rule: Record<string, unknown>;
  idBound: Record<string, unknown>;
};

/**
 * `SupportCampaignInboxPurgePort` on MongoDB: the `campaign_inbox_items` and
 * `campaign_inbox_cursors` collections (#6468 Part 10c). Each method sends
 * the command `SupportRetentionService.purgeInPages` sent before the move,
 * call for call: the same model, filter and key order, the same count
 * option, sort, limit and projection, a lean read, and no `.exec()`. A store
 * failure is left to throw. Nothing here logs.
 */
@Injectable()
export class MongoSupportCampaignInboxPurgeAdapter extends SupportCampaignInboxPurgePort {
  constructor(
    @InjectModel(CampaignInboxItem.name)
    private readonly items: Model<CampaignInboxItemDocument>,
    @InjectModel(CampaignInboxCursor.name)
    private readonly cursors: Model<CampaignInboxCursorDocument>,
  ) {
    super();
  }

  async countExpired(
    target: SupportCampaignInboxTarget,
    cutoff: Date,
    limit: number | null,
  ): Promise<number> {
    const model: Model<unknown> = this.modelOf(target);
    return await model.countDocuments(
      this.filterAfter(target, cutoff, null),
      limit === null ? undefined : { limit },
    );
  }

  async listExpiredIds(
    target: SupportCampaignInboxTarget,
    page: SupportCampaignInboxExpiredPage,
  ): Promise<Types.ObjectId[]> {
    const model: Model<unknown> = this.modelOf(target);
    const rows = (await model
      .find(this.filterAfter(target, page.cutoff, page.after))
      .sort({ _id: 1 })
      .limit(page.limit)
      .select({ _id: 1 })
      .lean()) as unknown as IdRow[];
    return rows.map((row) => row._id);
  }

  async deleteExpired(
    target: SupportCampaignInboxTarget,
    cutoff: Date,
    ids: readonly Types.ObjectId[],
  ): Promise<number> {
    const model: Model<unknown> = this.modelOf(target);
    // The rule again, so a row that changed after its page was read (a
    // cursor the member just moved) is kept; not the id bound.
    const removed = await model.deleteMany({
      ...expiryOf(target, cutoff).rule,
      _id: { $in: [...ids] },
    });
    return removed.deletedCount ?? 0;
  }

  async hasExpiredAfter(
    target: SupportCampaignInboxTarget,
    cutoff: Date,
    after: Types.ObjectId | null,
  ): Promise<boolean> {
    const model: Model<unknown> = this.modelOf(target);
    const more = (await model
      .find(this.filterAfter(target, cutoff, after))
      .sort({ _id: 1 })
      .limit(1)
      .select({ _id: 1 })
      .lean()) as unknown as IdRow[];
    return more.length > 0;
  }

  private modelOf(target: SupportCampaignInboxTarget): Model<unknown> {
    return (target === 'items'
      ? this.items
      : this.cursors) as unknown as Model<unknown>;
  }

  /** The rule, with the id bound and the start after an id when there is one. */
  private filterAfter(
    target: SupportCampaignInboxTarget,
    cutoff: Date,
    after: Types.ObjectId | null,
  ): Record<string, unknown> {
    const { rule, idBound } = expiryOf(target, cutoff);
    const id = after ? { ...idBound, $gt: after } : idBound;
    return Object.keys(id).length > 0 ? { ...rule, _id: id } : { ...rule };
  }
}

/**
 * What "expired" means for each target (see the port). An item's `_id` is
 * minted in the same upsert that stamps `created_at`, so its embedded time
 * bounds the scan with the default `_id` index; the `created_at` clause keeps
 * the rule exact. Cursors are paged on `_id` too, with no bound: one pass
 * over the collection per run, in order.
 */
function expiryOf(
  target: SupportCampaignInboxTarget,
  cutoff: Date,
): ExpiryRule {
  if (target === 'items') {
    return {
      rule: { created_at: { $lt: cutoff } },
      idBound: {
        $lt: Types.ObjectId.createFromTime(Math.floor(cutoff.getTime() / 1000)),
      },
    };
  }
  return {
    rule: { read_through_at: { $lt: cutoff }, updatedAt: { $lt: cutoff } },
    idBound: {},
  };
}

/** The purge port, on MongoDB, for the support-inbox module's providers. */
export const SUPPORT_CAMPAIGN_INBOX_PURGE_PORT_PROVIDER: Provider = {
  provide: SupportCampaignInboxPurgePort,
  useClass: MongoSupportCampaignInboxPurgeAdapter,
};
