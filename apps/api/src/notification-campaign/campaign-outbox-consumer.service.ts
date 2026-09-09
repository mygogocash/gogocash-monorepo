import { randomUUID } from 'node:crypto';

import {
  NOTIFICATION_CAMPAIGN_BATCH_SIZE,
  type NotificationCampaignAudience,
  type NotificationCampaignCopyByLocale,
} from '@gogocash/contracts';
import { Injectable, Logger, Optional } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Interval } from '@nestjs/schedule';
import { Model, Types } from 'mongoose';

import { isLegacyCronEnabled } from 'src/common/legacy-cron-gate';
import { BrandedEmailRenderer } from 'src/email/branded-email.renderer';
import { EmailService } from 'src/email/email.service';
import { PushDispatcherService } from 'src/notification/push-dispatcher.service';
import { isPushEnabled } from 'src/notification/push-enabled';
import { NotificationPreference } from 'src/notification/schemas/notification-preference.schema';
import { User } from 'src/user/schemas/user.schema';
import { normalizeUserLocale } from '@gogocash/contracts';

import {
  buildCampaignAudienceFilter,
  campaignEmailCopy,
  campaignPushPayload,
  campaignWantsChannel,
  emailDeliverableUserMatch,
  normalizeCampaignChannels,
} from './notification-campaign-audience';
import { areNotificationCampaignsEnabled } from './notification-campaign-enabled';
import { NotificationCampaignService } from './notification-campaign.service';
import {
  CampaignOutbox,
  CampaignOutboxDocument,
} from './schemas/campaign-outbox.schema';
import { CampaignRecipient } from './schemas/campaign-recipient.schema';
import {
  NotificationCampaignDoc,
  NotificationCampaignDocument,
} from './schemas/notification-campaign.schema';

const LEASE_MS = 120_000;
const BATCHES_PER_TICK = 3;
const RETENTION_MS = 7 * 24 * 60 * 60_000;
const DUPLICATE_KEY = 11000;

/**
 * How many recipients are dispatched between two campaign-status re-reads.
 *
 * A cancellation can only take effect at a chunk boundary, so this is the real
 * blast radius of "cancel" — 25 members, not a whole batch of 200. The cost is
 * one tiny projected read per chunk, which is nothing next to 25 push sends.
 */
const STATUS_RECHECK_CHUNK = 25;

/**
 * Attempts per BATCH before it is quarantined for an operator.
 *
 * Low on purpose. `attempts` is incremented at lease time, so a process dying
 * mid-batch burns one; three means a genuinely broken batch stops rather than
 * grinding forever. Already-claimed recipients are never re-sent, so giving up
 * loses at most the unclaimed tail of one page.
 */
const CAMPAIGN_BATCH_MAX_ATTEMPTS = 3;

type CampaignSendState = {
  _id: Types.ObjectId;
  market?: string;
  status?: string;
  send_token?: string;
  copy?: NotificationCampaignCopyByLocale;
  audience?: NotificationCampaignAudience;
  channels?: string[];
  path?: string;
};

/**
 * Drains `campaign_outbox`: the fan-out half of the campaign composer.
 *
 * One leased row is ONE PAGE of the audience, so a campaign aimed at every
 * member becomes many small jobs rather than one unbounded loop. Shape copied
 * from `push_outbox` deliberately — leased rows, an `@Interval` drain,
 * `attempts` incremented at lease time, exhausted rows `quarantined` rather than
 * deleted, settled rows dropped after a retention window.
 *
 * There is no job queue in this repo (no BullMQ, no Redis), and `CRON_ENABLED`
 * decides which stack owns this drain. Exactly one of `gogocash-api` /
 * `gogocash-worker` may run it; the lease keeps a misconfiguration from
 * double-leasing a batch, and the per-recipient claim keeps it from
 * double-SENDING even then, but the ownership rule still stands.
 *
 * TWO DRAIN GATES, RE-READ EVERY TICK
 *  - `CRON_ENABLED` — is this the stack that owns scheduled work?
 *  - `NOTIFICATION_CAMPAIGNS_ENABLED` — may campaigns send at all? Flipping it
 *    off PAUSES in-flight fan-outs; nothing is lost, nothing more goes out.
 * `PUSH_ENABLED` is per-channel after lease: a push-only batch parks, an
 * email-only batch still sends. Silently claiming push recipients while the
 * kill switch is off would burn the audience.
 */
@Injectable()
export class CampaignOutboxConsumerService {
  private readonly logger = new Logger(CampaignOutboxConsumerService.name);

  private draining = false;

  constructor(
    @InjectModel(CampaignOutbox.name)
    private readonly outboxModel: Model<CampaignOutboxDocument>,
    @InjectModel(NotificationCampaignDoc.name)
    private readonly campaignModel: Model<NotificationCampaignDocument>,
    @InjectModel(CampaignRecipient.name)
    private readonly recipientModel: Model<CampaignRecipient>,
    @InjectModel(User.name)
    private readonly userModel: Model<User>,
    @InjectModel(NotificationPreference.name)
    private readonly preferenceModel: Model<NotificationPreference>,
    private readonly dispatcher: PushDispatcherService,
    private readonly campaigns: NotificationCampaignService,
    @Optional() private readonly emailService?: EmailService,
    @Optional() private readonly branded?: BrandedEmailRenderer,
  ) {}

  @Interval('campaign-outbox', 15_000)
  async scheduledDrain(): Promise<void> {
    if (!isLegacyCronEnabled()) return;
    if (!areNotificationCampaignsEnabled()) return;
    if (this.draining) return;

    this.draining = true;
    try {
      // Due schedules become outbox work only after the same three gates above
      // pass. The service leases at most five and fresh-counts each one before
      // it can transition to sending.
      await this.campaigns.processDueSchedules();
      for (let processed = 0; processed < BATCHES_PER_TICK; processed += 1) {
        if (!(await this.drainOne())) break;
      }
      await this.pruneCompleted();
    } catch (error) {
      // A scheduled job must not crash the process. The leased row is re-picked
      // once its lease lapses, and already-claimed recipients are never re-sent.
      this.logger.error(
        `Campaign outbox drain failed: ${
          error instanceof Error ? error.name : 'unknown error'
        }`,
      );
    } finally {
      this.draining = false;
    }
  }

  /** Lease and process one batch. Returns false when there was nothing to do. */
  async drainOne(now = new Date()): Promise<boolean> {
    const leaseToken = randomUUID();
    const leased = await this.outboxModel.findOneAndUpdate(
      {
        $or: [
          { status: 'retryable', available_at: { $lte: now } },
          // A row whose lease expired: the previous drain died mid-batch. Safe
          // to re-lease because the recipient claim is per (campaign, member)
          // and is never released, so the replay re-sends nothing.
          { status: 'leased', lease_expires_at: { $lte: now } },
        ],
      },
      {
        $set: {
          status: 'leased',
          lease_token: leaseToken,
          lease_expires_at: new Date(now.getTime() + LEASE_MS),
        },
        $inc: { attempts: 1 },
      },
      { returnDocument: 'after', sort: { available_at: 1 } },
    );
    if (!leased) return false;

    const attempts = Math.max(1, Number(leased.attempts ?? 1));
    const campaignId = leased.campaign_id;
    const sendToken = String(leased.send_token ?? '');

    const campaign = await this.readSendState(campaignId);
    if (!this.isLive(campaign, sendToken)) {
      // Cancelled, finished, or a stale attempt's row. Not an error: this is the
      // mid-flight cancel actually working.
      await this.settle(
        leased._id,
        leaseToken,
        'completed',
        'campaign_cancelled',
      );
      return true;
    }

    if (attempts > CAMPAIGN_BATCH_MAX_ATTEMPTS) {
      this.logger.warn(
        `Campaign ${String(campaignId)} batch ${leased.batch_number} quarantined after ${attempts} attempt(s); claimed recipients were not re-sent.`,
      );
      await this.settle(
        leased._id,
        leaseToken,
        'quarantined',
        'attempts_exhausted',
      );
      return true;
    }

    const channels = normalizeCampaignChannels(campaign.channels);
    const wantsPush = campaignWantsChannel(channels, 'push');
    const wantsEmail = campaignWantsChannel(channels, 'email');
    if (wantsPush && !isPushEnabled() && !wantsEmail) {
      await this.parkForKillSwitch(leased._id, leaseToken, now);
      return true;
    }

    const payload = campaignPushPayload({
      campaignId: String(campaignId),
      copy: campaign.copy,
      path: campaign.path,
    });
    if (!payload) {
      // Save-time validation requires English copy, so this can only mean a
      // hand-edited document. Quarantine rather than send an empty lock screen.
      await this.settle(leased._id, leaseToken, 'quarantined', 'no_copy');
      return true;
    }

    const page = await this.readPage(campaign, leased.cursor_after);
    if (page.length === 0) {
      await this.finishCampaign(campaignId, sendToken);
      await this.settle(leased._id, leaseToken, 'completed', 'drained');
      return true;
    }

    const dispatched = await this.dispatchPage({
      campaignId,
      sendToken,
      page,
      payload,
      copy: campaign.copy,
      wantsPush: wantsPush && isPushEnabled(),
      wantsEmail,
    });

    if (dispatched === null) {
      // Cancelled part-way through the page. The cursor is deliberately NOT
      // advanced and no next batch is chained: the campaign is over.
      await this.settle(
        leased._id,
        leaseToken,
        'completed',
        'campaign_cancelled',
      );
      return true;
    }

    if (dispatched > 0) {
      await this.campaignModel.updateOne(
        { _id: campaignId },
        { $inc: { dispatched_count: dispatched } },
      );
    }

    const lastId = String(page[page.length - 1]);
    if (page.length < NOTIFICATION_CAMPAIGN_BATCH_SIZE) {
      // A short page is the end of the audience; finishing here avoids one
      // pointless empty batch.
      await this.finishCampaign(campaignId, sendToken);
    } else {
      await this.campaigns.enqueueBatch({
        campaignId,
        sendToken,
        batchNumber: Number(leased.batch_number ?? 1) + 1,
        cursorAfter: lastId,
      });
    }

    await this.outboxModel.updateOne(
      { _id: leased._id, lease_token: leaseToken },
      {
        $set: { status: 'completed', completed_at: new Date(), dispatched },
        $unset: { lease_token: 1, lease_expires_at: 1 },
      },
    );
    return true;
  }

  /* ---------------------------------------------------------------------- */
  /* Internals                                                              */
  /* ---------------------------------------------------------------------- */

  /**
   * One page of the audience, as ids only.
   *
   * Sorted and paged by `_id` because it is the one field guaranteed present,
   * unique, and immutable — a member cannot move between pages by editing their
   * profile mid-send. The filter comes from `buildCampaignAudienceFilter`, the
   * SAME function the dry-run preview counts through, which is what makes the
   * confirmed number and the walked number the same number.
   */
  private async readPage(
    campaign: CampaignSendState,
    cursorAfter?: string,
  ): Promise<Types.ObjectId[]> {
    const filter = buildCampaignAudienceFilter(
      String(campaign.market ?? 'TH'),
      campaign.audience,
    );
    const cursor =
      cursorAfter && Types.ObjectId.isValid(cursorAfter)
        ? { _id: { $gt: new Types.ObjectId(cursorAfter) } }
        : {};

    const rows = (await this.userModel
      .find({ ...filter, ...cursor })
      .select({ _id: 1 })
      .sort({ _id: 1 })
      .limit(NOTIFICATION_CAMPAIGN_BATCH_SIZE)
      .lean()) as unknown as { _id: Types.ObjectId }[];

    return (rows ?? []).map((row) => row._id);
  }

  /**
   * Claim and dispatch one page, chunk by chunk.
   *
   * Returns the number of members actually dispatched to, or null when the
   * campaign was cancelled part-way through — the caller must then neither
   * advance the cursor nor chain a next batch.
   *
   * Order inside a chunk is: check the member's own opt-in, claim, then send.
   *  - The OPT-IN check comes first because a campaign may never bypass a
   *    member's `push_enabled: false` (which is also the default). The dispatcher
   *    does not read preferences — `NotificationService.dispatch` does, and this
   *    path calls the dispatcher directly, so the check has to live here.
   *  - The CLAIM comes before the send and is never released, exactly like the
   *    email path's `idempotency_key`: one missing push beats one duplicate.
   *  - Opted-out members are deliberately NOT claimed, so a member who opts in
   *    later is simply not in this campaign rather than permanently marked as
   *    delivered.
   */
  private async dispatchPage(args: {
    campaignId: Types.ObjectId;
    sendToken: string;
    page: readonly Types.ObjectId[];
    payload: NonNullable<ReturnType<typeof campaignPushPayload>>;
    copy: NotificationCampaignCopyByLocale | undefined;
    wantsPush: boolean;
    wantsEmail: boolean;
  }): Promise<number | null> {
    let dispatched = 0;

    for (
      let index = 0;
      index < args.page.length;
      index += STATUS_RECHECK_CHUNK
    ) {
      const chunk = args.page.slice(index, index + STATUS_RECHECK_CHUNK);

      const live = await this.readSendState(args.campaignId);
      if (!this.isLive(live, args.sendToken)) return null;

      const pushOptedIn = args.wantsPush
        ? await this.channelOptedInIds(chunk, 'push_enabled')
        : new Set<string>();
      const emailEligible = args.wantsEmail
        ? await this.emailEligibleById(chunk)
        : new Map<string, { email: string; locale?: string }>();

      for (const userId of chunk) {
        const id = String(userId);
        const doPush = args.wantsPush && pushOptedIn.has(id);
        const email = emailEligible.get(id);
        const doEmail = args.wantsEmail && Boolean(email);
        if (!doPush && !doEmail) continue;
        if (!(await this.claim(args.campaignId, userId, args.sendToken))) {
          continue;
        }

        let status = 'skipped';
        if (doPush) {
          const summary = await this.dispatcher.dispatchToUser({
            userId: id,
            dedupeKey: `campaign:${String(args.campaignId)}:${id}`,
            payload: args.payload,
          });
          status = summary.status;
        }
        if (doEmail && email) {
          const emailStatus = await this.dispatchCampaignEmail({
            campaignId: args.campaignId,
            userId: id,
            email: email.email,
            locale: email.locale,
            copy: args.copy,
          });
          if (emailStatus === 'sent') status = 'sent';
        }
        dispatched += 1;

        try {
          await this.recipientModel.updateOne(
            { campaign_id: args.campaignId, user_id: userId },
            { $set: { dispatch_status: status } },
          );
        } catch (error) {
          this.logger.warn(
            `Could not persist dispatch_status for campaign ${String(args.campaignId)} user ${id}: ${
              error instanceof Error ? error.name : 'unknown error'
            }`,
          );
        }
      }
    }

    return dispatched;
  }

  private async channelOptedInIds(
    chunk: readonly Types.ObjectId[],
    field: 'push_enabled' | 'email_enabled',
  ): Promise<Set<string>> {
    const ids = (await this.preferenceModel.distinct('user_id', {
      user_id: { $in: [...chunk] },
      [field]: true,
    })) as unknown as Types.ObjectId[];
    return new Set((ids ?? []).map((id) => String(id)));
  }

  private async emailEligibleById(
    chunk: readonly Types.ObjectId[],
  ): Promise<Map<string, { email: string; locale?: string }>> {
    const optedIn = await this.channelOptedInIds(chunk, 'email_enabled');
    if (optedIn.size === 0) return new Map();
    const rows = (await this.userModel
      .find({
        _id: {
          $in: [...chunk].filter((id) => optedIn.has(String(id))),
        },
        ...emailDeliverableUserMatch(),
      })
      .select({ email: 1, locale: 1 })
      .lean()) as Array<{
      _id: Types.ObjectId;
      email?: string;
      locale?: string;
    }>;
    const out = new Map<string, { email: string; locale?: string }>();
    for (const row of rows ?? []) {
      const email = String(row.email ?? '').trim();
      if (!email) continue;
      out.set(String(row._id), { email, locale: row.locale });
    }
    return out;
  }

  private async dispatchCampaignEmail(args: {
    campaignId: Types.ObjectId;
    userId: string;
    email: string;
    locale?: string;
    copy: NotificationCampaignCopyByLocale | undefined;
  }): Promise<'sent' | 'failed'> {
    if (!this.emailService || !this.branded) return 'failed';
    const rendered = campaignEmailCopy(
      args.copy,
      normalizeUserLocale(args.locale),
    );
    if (!rendered) return 'failed';
    try {
      const html = await this.branded.renderNotification({
        subject: rendered.subject,
        lines: rendered.lines,
        category: 'campaign',
        locale: normalizeUserLocale(args.locale),
      });
      await this.emailService.sendEmail({
        to: args.email,
        subject: rendered.subject,
        html,
        text: rendered.text,
      });
      return 'sent';
    } catch (error) {
      this.logger.error(
        `Campaign email failed for ${String(args.campaignId)}: ${
          error instanceof Error ? error.name : 'unknown error'
        }`,
      );
      return 'failed';
    }
  }

  private async parkForKillSwitch(
    id: Types.ObjectId,
    leaseToken: string,
    now: Date,
  ): Promise<void> {
    await this.outboxModel.updateOne(
      { _id: id, lease_token: leaseToken },
      {
        $set: {
          status: 'retryable',
          available_at: new Date(now.getTime() + 15_000),
        },
        $inc: { attempts: -1 },
        $unset: { lease_token: 1, lease_expires_at: 1 },
      },
    );
  }

  /**
   * Take the (campaign, member) claim. False means someone already holds it, so
   * this member has already been dispatched to for this campaign.
   */
  private async claim(
    campaignId: Types.ObjectId,
    userId: Types.ObjectId,
    sendToken: string,
  ): Promise<boolean> {
    try {
      await this.recipientModel.create({
        campaign_id: campaignId,
        user_id: userId,
        send_token: sendToken,
        claimed_at: new Date(),
      });
      return true;
    } catch (error) {
      if ((error as { code?: number })?.code === DUPLICATE_KEY) return false;
      throw error;
    }
  }

  private async readSendState(
    campaignId: Types.ObjectId,
  ): Promise<CampaignSendState> {
    const row = (await this.campaignModel
      .findById(campaignId)
      .select({
        status: 1,
        send_token: 1,
        market: 1,
        copy: 1,
        audience: 1,
        channels: 1,
        path: 1,
      })
      .lean()) as unknown as CampaignSendState | null;
    return row ?? ({ _id: campaignId } as CampaignSendState);
  }

  /**
   * A batch may only send while its campaign is still `sending` under the SAME
   * send token. A token mismatch means this row belongs to an older attempt.
   */
  private isLive(campaign: CampaignSendState, sendToken: string): boolean {
    return (
      sendToken.length > 0 &&
      campaign.status === 'sending' &&
      String(campaign.send_token ?? '') === sendToken
    );
  }

  /** Close the campaign, but only if it is still the attempt we were running. */
  private async finishCampaign(
    campaignId: Types.ObjectId,
    sendToken: string,
  ): Promise<void> {
    await this.campaignModel.updateOne(
      { _id: campaignId, status: 'sending', send_token: sendToken },
      { $set: { status: 'sent', sent_at: new Date() } },
    );
  }

  private async settle(
    id: unknown,
    leaseToken: string,
    status: 'completed' | 'quarantined',
    errorClass?: string,
  ): Promise<void> {
    await this.outboxModel.updateOne(
      { _id: id, lease_token: leaseToken },
      {
        $set: {
          status,
          completed_at: new Date(),
          ...(errorClass ? { error_class: errorClass } : {}),
        },
        $unset: { lease_token: 1, lease_expires_at: 1 },
      },
    );
  }

  /**
   * Drop settled batches after the retention window.
   *
   * `quarantined` rows are NOT pruned: they are the record that part of a
   * campaign did not go out, and deleting them deletes the evidence an operator
   * needs to decide whether to re-send.
   */
  private async pruneCompleted(): Promise<void> {
    await this.outboxModel.deleteMany({
      status: 'completed',
      completed_at: { $lte: new Date(Date.now() - RETENTION_MS) },
    });
  }
}
