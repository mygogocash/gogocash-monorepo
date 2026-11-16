import {
  CAMPAIGN_UPDATES_PAGE_DEFAULT,
  CAMPAIGN_UPDATES_PAGE_MAX,
  CAMPAIGN_UPDATES_UNREAD_CAP,
  isUserLocale,
  normalizeUserLocale,
  type CampaignUpdateItem,
  type CampaignUpdatesListResponse,
  type CampaignUpdatesSummary,
  type UserLocale,
} from '@gogocash/contracts';
import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import { User } from 'src/user/schemas/user.schema';

import { CampaignInboxCursorPort } from './campaign-inbox-cursor.port';
import { CampaignInboxItemPort } from './campaign-inbox-item.port';
import {
  decodeUpdatesCursor,
  encodeUpdatesCursor,
  toCampaignUpdateItem,
  type MemberCampaignProjection,
} from './campaign-inbox-rules';
import { NotificationCampaignPort } from './notification-campaign.port';

const EXACT_OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;

/** Rows read per scan round, and the round cap, for one member request. */
const SCAN_BATCH = 60;
const MAX_SCAN_ROUNDS = 4;

type InboxRow = {
  _id: Types.ObjectId;
  campaign_id: Types.ObjectId;
  created_at: Date;
};

type VisibleRow = { row: InboxRow; item: CampaignUpdateItem };

type ScanResult = {
  visible: VisibleRow[];
  /** True when every matching row was read. */
  exhausted: boolean;
  /** Last row read, to resume from when the scan stopped early. */
  lastRow: InboxRow | null;
};

function notFound(): NotFoundException {
  return new NotFoundException({
    statusCode: 404,
    code: 'UPDATE_NOT_FOUND',
    message: 'This update is not available.',
  });
}

/**
 * The "GoGoCash updates" feed: writing items during campaign fan-out, and every
 * member read of them.
 *
 * AUTHORIZATION IS THE QUERY. Every member method takes the verified subject
 * and filters `campaign_inbox_items` by it, so a member only ever reaches
 * campaigns they have a row for. The campaign itself is read by id from that
 * row, never from a client-supplied list. The public routes take no user id.
 *
 * Nothing here logs copy or member data: ids and counts only.
 */
@Injectable()
export class CampaignUpdatesService {
  private readonly logger = new Logger(CampaignUpdatesService.name);

  private indexSetup?: Promise<void>;

  constructor(
    private readonly campaigns: NotificationCampaignPort,
    private readonly items: CampaignInboxItemPort,
    private readonly cursors: CampaignInboxCursorPort,
    // The one read left on a model: UserReadPort has no read of `locale` yet.
    @InjectModel(User.name)
    private readonly userModel: Model<User>,
  ) {}

  /**
   * Build the item and cursor indexes once per process.
   *
   * Both schemas are `autoIndex: false`. The unique `(campaign_id, user_id)`
   * index is what makes delivery exactly-once, so delivery refuses to write
   * until it exists — fail closed, like `NotificationCampaignService`.
   */
  async ensureIndexes(): Promise<void> {
    this.indexSetup ??= Promise.all([
      this.items.ensureIndexes(),
      this.cursors.ensureIndexes(),
    ]).then(
      () => undefined,
      (error: unknown) => {
        this.indexSetup = undefined;
        throw error;
      },
    );
    return this.indexSetup;
  }

  /**
   * Put campaign X in each member's feed. Idempotent: an upsert on the unique
   * `(campaign_id, user_id)` pair, so a replayed batch adds nothing. Returns the
   * number of new rows.
   */
  async deliver(
    campaignId: Types.ObjectId,
    userIds: readonly Types.ObjectId[],
    now: Date = new Date(),
  ): Promise<number> {
    if (userIds.length === 0) return 0;
    await this.ensureIndexes();

    const inserted = await this.items.deliver(campaignId, userIds, now);

    this.logger.log(
      `campaign.inbox_items_inserted campaign=${String(campaignId)} inserted=${inserted} batch=${userIds.length}`,
    );
    return inserted;
  }

  /** `GET /notifications/updates`: newest first, hidden items skipped. */
  async list(
    subject: string,
    input: { cursor?: string; limit?: number; locale?: string },
  ): Promise<CampaignUpdatesListResponse> {
    const after =
      input.cursor === undefined ? null : decodeUpdatesCursor(input.cursor);
    if (input.cursor !== undefined && !after) {
      throw new BadRequestException({
        statusCode: 400,
        code: 'INVALID_CURSOR',
        message: 'This page link is no longer valid. Reload the updates.',
      });
    }

    const userId = this.toUserId(subject);
    if (!userId) return { items: [], next_cursor: null };

    const limit = clampLimit(input.limit);
    const [locale, readThrough] = await Promise.all([
      this.resolveLocale(userId, input.locale),
      this.readThrough(userId),
    ]);

    const scan = await this.scanVisible(userId, {
      after,
      want: limit + 1,
      locale,
      readThrough,
    });

    if (scan.visible.length > limit) {
      const page = scan.visible.slice(0, limit);
      const last = page[page.length - 1].row;
      return {
        items: page.map((entry) => entry.item),
        next_cursor: encodeUpdatesCursor(last.created_at, last._id),
      };
    }
    return {
      items: scan.visible.map((entry) => entry.item),
      next_cursor:
        !scan.exhausted && scan.lastRow
          ? encodeUpdatesCursor(scan.lastRow.created_at, scan.lastRow._id)
          : null,
    };
  }

  /** `GET /notifications/updates/summary`: the badge and hub preview. */
  async summary(
    subject: string,
    input: { locale?: string },
  ): Promise<CampaignUpdatesSummary> {
    const userId = this.toUserId(subject);
    if (!userId) {
      return { unread_count: 0, has_more_unread: false, latest: null };
    }

    const [locale, readThrough] = await Promise.all([
      this.resolveLocale(userId, input.locale),
      this.readThrough(userId),
    ]);

    const unread = await this.scanVisible(userId, {
      after: null,
      want: CAMPAIGN_UPDATES_UNREAD_CAP + 1,
      locale,
      readThrough,
      deliveredAfter: readThrough,
    });

    let latest = unread.visible[0] ?? null;
    if (!latest) {
      const newest = await this.scanVisible(userId, {
        after: null,
        want: 1,
        locale,
        readThrough,
      });
      latest = newest.visible[0] ?? null;
    }

    return {
      unread_count: Math.min(
        unread.visible.length,
        CAMPAIGN_UPDATES_UNREAD_CAP,
      ),
      has_more_unread:
        unread.visible.length > CAMPAIGN_UPDATES_UNREAD_CAP ||
        !unread.exhausted,
      latest: latest
        ? {
            id: latest.item.id,
            title: latest.item.title,
            sent_at: latest.item.sent_at,
          }
        : null,
    };
  }

  /**
   * `GET /notifications/updates/:campaignId`. 404 unless this member has a
   * row for the campaign AND the campaign is currently visible — the same
   * answer for "not yours" and "does not exist", so ids cannot be probed.
   */
  async getOne(
    subject: string,
    campaignId: string,
    input: { locale?: string },
  ): Promise<CampaignUpdateItem> {
    const id = String(campaignId ?? '').trim();
    const userId = this.toUserId(subject);
    if (!userId || !EXACT_OBJECT_ID_HEX.test(id)) throw notFound();

    const row = await this.items.findForMemberAndCampaign(
      userId,
      new Types.ObjectId(id),
    );
    if (!row) throw notFound();

    const [locale, readThrough, campaigns] = await Promise.all([
      this.resolveLocale(userId, input.locale),
      this.readThrough(userId),
      this.loadCampaigns([row.campaign_id]),
    ]);
    const campaign = campaigns.get(String(row.campaign_id));
    const item = campaign
      ? toCampaignUpdateItem({
          campaign,
          deliveredAt: row.created_at,
          readThrough,
          locale,
          now: new Date(),
        })
      : null;
    if (!item) throw notFound();
    return item;
  }

  /**
   * `POST /notifications/updates/read`. Moves this member's read cursor to
   * `throughSentAt` (never backwards, never past now). Idempotent.
   */
  async markRead(subject: string, throughSentAt: string): Promise<void> {
    const userId = this.toUserId(subject);
    if (!userId) return;

    const requested = new Date(throughSentAt);
    if (Number.isNaN(requested.getTime())) {
      throw new BadRequestException({
        statusCode: 400,
        code: 'INVALID_CURSOR',
        message: 'The read position is not a valid time.',
      });
    }
    const now = new Date();
    const through = requested.getTime() > now.getTime() ? now : requested;

    await this.ensureIndexes();
    await this.cursors.advanceReadThrough(userId, through);
  }

  /* ---------------------------------------------------------------------- */
  /* Internals                                                              */
  /* ---------------------------------------------------------------------- */

  private async scanVisible(
    userId: Types.ObjectId,
    options: {
      after: { createdAt: Date; id: Types.ObjectId } | null;
      want: number;
      locale: UserLocale;
      readThrough: Date | null;
      deliveredAfter?: Date | null;
    },
  ): Promise<ScanResult> {
    const visible: VisibleRow[] = [];
    const now = new Date();
    let resumeFrom = options.after;
    let lastRow: InboxRow | null = null;

    for (let round = 0; round < MAX_SCAN_ROUNDS; round += 1) {
      const rows = await this.items.listFeedPage(userId, {
        after: resumeFrom,
        deliveredAfter: options.deliveredAfter ?? null,
        limit: SCAN_BATCH,
      });
      if (!rows || rows.length === 0) {
        return { visible, exhausted: true, lastRow };
      }

      const campaigns = await this.loadCampaigns(
        rows.map((row) => row.campaign_id),
      );
      for (let index = 0; index < rows.length; index += 1) {
        const row = rows[index];
        lastRow = row;
        const campaign = campaigns.get(String(row.campaign_id));
        const item = campaign
          ? toCampaignUpdateItem({
              campaign,
              deliveredAt: row.created_at,
              readThrough: options.readThrough,
              locale: options.locale,
              now,
            })
          : null;
        if (!item) continue;
        visible.push({ row, item });
        if (visible.length >= options.want) {
          const moreRowsRemain =
            index < rows.length - 1 || rows.length === SCAN_BATCH;
          return { visible, exhausted: !moreRowsRemain, lastRow };
        }
      }

      if (rows.length < SCAN_BATCH) {
        return { visible, exhausted: true, lastRow };
      }
      resumeFrom = { createdAt: lastRow!.created_at, id: lastRow!._id };
    }
    return { visible, exhausted: false, lastRow };
  }

  private async loadCampaigns(
    ids: readonly Types.ObjectId[],
  ): Promise<Map<string, MemberCampaignProjection>> {
    const unique = [...new Map(ids.map((id) => [String(id), id])).values()];
    const rows = await this.campaigns.listMemberViewByIds(unique);
    return new Map((rows ?? []).map((row) => [String(row._id), row]));
  }

  private async readThrough(userId: Types.ObjectId): Promise<Date | null> {
    const row = await this.cursors.findReadThroughForMember(userId);
    return row?.read_through_at instanceof Date ? row.read_through_at : null;
  }

  /**
   * The locale the client asked for, else the member's stored `User.locale`,
   * else English — the same order as the Activity feed.
   */
  private async resolveLocale(
    userId: Types.ObjectId,
    requested: string | undefined,
  ): Promise<UserLocale> {
    if (isUserLocale(requested)) return requested;
    const user = (await this.userModel
      .findById(userId)
      .select({ locale: 1 })
      .lean()) as unknown as { locale?: string } | null;
    return normalizeUserLocale(user?.locale);
  }

  private toUserId(subject: string): Types.ObjectId | null {
    const trimmed = String(subject ?? '').trim();
    return EXACT_OBJECT_ID_HEX.test(trimmed)
      ? new Types.ObjectId(trimmed)
      : null;
  }
}

function clampLimit(value: number | undefined): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) {
    return CAMPAIGN_UPDATES_PAGE_DEFAULT;
  }
  return Math.min(parsed, CAMPAIGN_UPDATES_PAGE_MAX);
}
