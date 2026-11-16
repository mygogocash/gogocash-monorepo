import { DEFAULT_USER_LOCALE, type UserLocale } from '@gogocash/contracts';
import { Injectable } from '@nestjs/common';
import { Types } from 'mongoose';

import { CampaignInboxCursorPort } from './campaign-inbox-cursor.port';
import { CampaignInboxItemPort } from './campaign-inbox-item.port';
import { resolveCampaignUpdateCopy } from './campaign-inbox-rules';
import {
  NotificationCampaignPort,
  type NotificationCampaignCopyRow,
} from './notification-campaign.port';

export type CampaignInboxMemberExport = {
  /** The "GoGoCash updates" this member received. */
  campaignUpdates: Record<string, unknown>[];
  /** How far they have read the feed, or null when they never opened it. */
  campaignUpdatesReadState: Record<string, unknown> | null;
};

type Row = Record<string, unknown>;

/**
 * The member's own "GoGoCash updates" records, for the two PDPA duties that
 * are hand-maintained lists elsewhere: the export (PdpaGatherService) and the
 * erasure (UserService.purgeDueAccountDeletions). Both collections are keyed by
 * `user_id` and neither is covered by any automatic sweep (the 12-month
 * retention sweep in plan §14 is built later and ships off), so leaving one out
 * would go unnoticed.
 *
 * Its own tiny module (`CampaignInboxDataModule`) provides only the three
 * ports it reads (item, cursor, campaign copy), so UserModule and PdpaModule can import it without pulling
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
    private readonly items: CampaignInboxItemPort,
    private readonly cursors: CampaignInboxCursorPort,
    private readonly campaigns: NotificationCampaignPort,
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
      this.items.listForMember(oid),
      this.cursors.findForMember(oid),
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
      this.items.deleteForMember(userId),
      this.cursors.deleteForMember(userId),
    ]);
    return { items, cursors };
  }

  private async loadCampaigns(
    ids: readonly Types.ObjectId[],
  ): Promise<Map<string, NotificationCampaignCopyRow>> {
    if (ids.length === 0) return new Map();
    const unique = [...new Map(ids.map((id) => [String(id), id])).values()];
    const rows = await this.campaigns.listCopyByIds(unique);
    return new Map((rows ?? []).map((row) => [String(row._id), row]));
  }
}

/** Drops undefined keys so an absent optional field is absent, not `null`-ish. */
function defined(record: Row): Row {
  return Object.fromEntries(
    Object.entries(record).filter(([, value]) => value !== undefined),
  );
}
