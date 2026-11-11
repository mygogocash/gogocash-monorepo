import { DEFAULT_USER_LOCALE, type UserLocale } from '@gogocash/contracts';
import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import mongoose, { Model, Types } from 'mongoose';

import { resolveCampaignUpdateCopy } from './campaign-inbox-rules';
import {
  CampaignInboxCursor,
  type CampaignInboxCursorDocument,
} from './schemas/campaign-inbox-cursor.schema';
import {
  CampaignInboxItem,
  type CampaignInboxItemDocument,
} from './schemas/campaign-inbox-item.schema';
import {
  NotificationCampaignDoc,
  type NotificationCampaignDocument,
} from './schemas/notification-campaign.schema';

export type CampaignInboxMemberExport = {
  /** The "GoGoCash updates" this member received. */
  campaignUpdates: Record<string, unknown>[];
  /** How far they have read the feed, or null when they never opened it. */
  campaignUpdatesReadState: Record<string, unknown> | null;
};

type Row = Record<string, unknown>;

type ItemRow = {
  campaign_id: Types.ObjectId;
  created_at?: Date;
};

type CampaignRow = {
  _id: Types.ObjectId;
  category?: string;
  copy?: Record<string, { title: string; body: string; cta_label?: string }>;
};

/**
 * The member's own "GoGoCash updates" records, for the two PDPA duties that
 * are hand-maintained lists elsewhere: the export (PdpaGatherService) and the
 * erasure (UserService.purgeDueAccountDeletions). Both collections are keyed by
 * `user_id` and neither is covered by any automatic sweep (the 12-month
 * retention sweep in plan §14 is built later and ships off), so leaving one out
 * would go unnoticed.
 *
 * Its own tiny module (`CampaignInboxDataModule`) registers only the three
 * schemas it reads, so UserModule and PdpaModule can import it without pulling
 * in the campaign fan-out, push or email graph.
 *
 * `campaign_recipients` is deliberately NOT here: it is the campaign's
 * send-evidence ledger and is kept (plan §14; anonymising its `user_id` is a
 * legal call noted in `knowledge/compliance/data-rights.md`).
 *
 * Export is allowlisted field by field: the campaign id, its category, the
 * title the member saw and when it was delivered. No operator fields (author,
 * approver, retract reason) ever leave through it.
 */
@Injectable()
export class CampaignInboxMemberDataService {
  constructor(
    @InjectModel(CampaignInboxItem.name)
    private readonly itemModel: Model<CampaignInboxItemDocument>,
    @InjectModel(CampaignInboxCursor.name)
    private readonly cursorModel: Model<CampaignInboxCursorDocument>,
    @InjectModel(NotificationCampaignDoc.name)
    private readonly campaignModel: Model<NotificationCampaignDocument>,
  ) {}

  async gatherForUser(
    userId: string,
    locale: UserLocale = DEFAULT_USER_LOCALE,
  ): Promise<CampaignInboxMemberExport> {
    if (!Types.ObjectId.isValid(userId)) {
      return { campaignUpdates: [], campaignUpdatesReadState: null };
    }
    const oid = new Types.ObjectId(userId);
    const [items, cursor] = await Promise.all([
      this.itemModel
        .find({ user_id: oid })
        .select({ campaign_id: 1, created_at: 1 })
        .sort({ created_at: -1, _id: -1 })
        .lean() as unknown as Promise<ItemRow[]>,
      this.cursorModel
        .findOne({ user_id: oid })
        .select({ read_through_at: 1, updatedAt: 1 })
        .lean() as unknown as Promise<{
        read_through_at?: Date;
        updatedAt?: Date;
      } | null>,
    ]);

    const campaigns = await this.loadCampaigns(
      (items ?? []).map((item) => item.campaign_id),
    );
    return {
      campaignUpdates: (items ?? []).map((item) => {
        const campaign = campaigns.get(String(item.campaign_id));
        const copy = resolveCampaignUpdateCopy(campaign?.copy, locale);
        return defined({
          campaignId: String(item.campaign_id),
          category: campaign?.category,
          title: copy?.title,
          deliveredAt: item.created_at,
        });
      }),
      campaignUpdatesReadState: cursor
        ? defined({
            readThroughAt: cursor.read_through_at,
            updatedAt: cursor.updatedAt,
          })
        : null,
    };
  }

  /**
   * Erasure. Store errors propagate on purpose: the caller skips the
   * anonymizing write and retries the whole account on the next run, rather
   * than marking it erased while these rows survive.
   */
  async purgeForUser(
    userId: Types.ObjectId,
  ): Promise<{ items: number; cursors: number }> {
    const [items, cursors] = await Promise.all([
      this.itemModel.deleteMany({ user_id: userId }),
      this.cursorModel.deleteMany({ user_id: userId }),
    ]);
    return {
      items: items.deletedCount ?? 0,
      cursors: cursors.deletedCount ?? 0,
    };
  }

  private async loadCampaigns(
    ids: readonly Types.ObjectId[],
  ): Promise<Map<string, CampaignRow>> {
    if (ids.length === 0) return new Map();
    const unique = [...new Map(ids.map((id) => [String(id), id])).values()];
    const rows = (await this.campaignModel
      .find({ _id: mongoose.trusted({ $in: unique }) })
      .select({ category: 1, copy: 1 })
      .lean()) as unknown as CampaignRow[];
    return new Map((rows ?? []).map((row) => [String(row._id), row]));
  }
}

/** Drops undefined keys so an absent optional field is absent, not `null`-ish. */
function defined(record: Row): Row {
  return Object.fromEntries(
    Object.entries(record).filter(([, value]) => value !== undefined),
  );
}
