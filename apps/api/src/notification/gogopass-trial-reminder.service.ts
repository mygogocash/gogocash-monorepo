import { NOTIFICATION_ACTIVITY_CHANNEL } from '@gogocash/contracts';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Cron } from '@nestjs/schedule';
import { Model } from 'mongoose';

import { Membership } from 'src/admin/membership/schemas/membership.schema';
import { isLegacyCronJobEnabled } from 'src/common/legacy-cron-gate';
import {
  REVENUECAT_OPTIONS,
  type RevenueCatOptions,
} from 'src/customer-billing/revenuecat.types';
import {
  GOGOPASS_TRIAL_REMINDER_EVENT,
  decideGoGoPassTrialReminder,
  goGoPassTrialReminderEndDateRange,
  isGoGoPassTrialReminderEnabled,
  isWithinGoGoPassTrialReminderSendingHours,
  type GoGoPassTrialReminderCandidate,
  type GoGoPassTrialReminderSkipReason,
} from './gogopass-trial-reminder.policy';
import {
  NotificationService,
  notificationDeliveryIdempotencyKey,
} from './notification.service';
import { NotificationDelivery } from './schemas/notification-delivery.schema';

// mongoose 9 does not root-export FilterQuery; filters are plain objects cast
// at the call site, as elsewhere in this module.
type QueryFilter = Record<string, unknown>;

/** Rows read per query; the scan pages on `_id` so no candidate starves. */
const PAGE_SIZE = 200;
/** Hard bound on one tick's work. A trial stays eligible for ~2 days of ticks. */
const MAX_PAGES_PER_RUN = 10;

const CANDIDATE_FIELDS = {
  _id: 1,
  benefits_terminated_at: 1,
  end_date: 1,
  last_verified_at: 1,
  original_purchase_at: 1,
  provider_entitlement_id: 1,
  provider_environment: 1,
  provider_period_type: 1,
  provider_product_id: 1,
  provider_store: 1,
  source: 1,
  status: 1,
  user_id: 1,
  will_renew: 1,
} as const;

type CandidateRow = GoGoPassTrialReminderCandidate & { _id: unknown };

export type GoGoPassTrialReminderReceipt =
  | { skipped: 'already_running' | 'disabled' | 'quiet_hours' }
  | {
      /** Eligible, but this trial's in-app row already exists: reminded before. */
      alreadyReminded: number;
      dispatched: number;
      eligible: number;
      /** A dispatch rejected (it is designed never to); the next tick retries. */
      failed: number;
      scanned: number;
      skipped: Partial<Record<GoGoPassTrialReminderSkipReason, number>>;
    };

function errorName(error: unknown): string {
  const name = error instanceof Error ? error.name : 'UnknownError';
  return name.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64) || 'UnknownError';
}

/**
 * GoGoPass trial reminder (brief slice C2): a push and an in-app Activity row
 * three Bangkok calendar days before a free trial becomes a paid subscription.
 *
 * - Default OFF: runs only with `GOGOPASS_TRIAL_REMINDER_ENABLED` on AND
 *   RevenueCat entitlements enabled (otherwise Membership rows are not being
 *   verified and cannot back a "you will be charged" message).
 * - Single owner: the legacy-cron stack (`CRON_ENABLED`), hourly, and only
 *   09:00-21:00 Bangkok so nobody is pushed at night.
 * - Idempotent per trial: the occurrence id is the member plus the trial start
 *   (see the policy). The member's in-app row for that occurrence is the "already
 *   reminded" marker, because it is written whatever their push consent says;
 *   NotificationService's per-channel ledger claims still fence concurrent or
 *   repeated dispatches, so no channel can deliver twice.
 * - Push consent, the push kill switch and the push rollout gate are all
 *   NotificationService's, unchanged. The event lists no email channel.
 * - Logs carry counts only, never a member or membership id.
 */
@Injectable()
export class GoGoPassTrialReminderService {
  private readonly logger = new Logger(GoGoPassTrialReminderService.name);
  private running = false;

  constructor(
    @InjectModel(Membership.name)
    private readonly membershipModel: Model<Membership>,
    @InjectModel(NotificationDelivery.name)
    private readonly deliveryModel: Model<NotificationDelivery>,
    private readonly notifications: NotificationService,
    @Inject(REVENUECAT_OPTIONS)
    private readonly revenueCatOptions: RevenueCatOptions,
  ) {}

  @Cron('0 15 * * * *', { timeZone: 'Asia/Bangkok' })
  async remindOnSchedule(): Promise<GoGoPassTrialReminderReceipt | void> {
    if (!isLegacyCronJobEnabled('gogopass_trial_reminder')) return;
    try {
      return await this.runReminders(new Date());
    } catch (error) {
      this.logger.error(`GoGoPass trial reminder failed: ${errorName(error)}`);
      return undefined;
    }
  }

  async runReminders(
    now: Date,
    env: Record<string, string | undefined> = process.env,
  ): Promise<GoGoPassTrialReminderReceipt> {
    if (
      !isGoGoPassTrialReminderEnabled(env) ||
      !this.revenueCatOptions.enabled
    ) {
      return { skipped: 'disabled' };
    }
    if (!isWithinGoGoPassTrialReminderSendingHours(now)) {
      return { skipped: 'quiet_hours' };
    }
    if (this.running) return { skipped: 'already_running' };
    this.running = true;
    try {
      const receipt = await this.remind(now);
      const skipped = Object.entries(receipt.skipped)
        .map(([reason, count]) => `skip_${reason}=${count}`)
        .join(' ');
      this.logger.log(
        `gogopass_trial_reminder scanned=${receipt.scanned} ` +
          `eligible=${receipt.eligible} dispatched=${receipt.dispatched} ` +
          `already_reminded=${receipt.alreadyReminded} failed=${receipt.failed}` +
          (skipped ? ` ${skipped}` : ''),
      );
      return receipt;
    } finally {
      this.running = false;
    }
  }

  private async remind(
    now: Date,
  ): Promise<Exclude<GoGoPassTrialReminderReceipt, { skipped: string }>> {
    const receipt = {
      alreadyReminded: 0,
      dispatched: 0,
      eligible: 0,
      failed: 0,
      scanned: 0,
      skipped: {} as Partial<Record<GoGoPassTrialReminderSkipReason, number>>,
    };
    const scope = {
      acceptedEnvironment: this.revenueCatOptions.acceptedEnvironment,
      entitlementId: this.revenueCatOptions.entitlementId,
      productIds: this.revenueCatOptions.productIds,
    };
    const range = goGoPassTrialReminderEndDateRange(now);
    // A superset pre-filter; the policy re-checks every field of every row.
    const baseFilter: QueryFilter = {
      source: 'revenuecat',
      status: 'active',
      provider_entitlement_id: scope.entitlementId,
      provider_environment: scope.acceptedEnvironment,
      provider_product_id: { $in: [...scope.productIds] },
      provider_period_type: 'trial',
      will_renew: true,
      end_date: { $gt: range.after, $lt: range.before },
    };

    let lastId: unknown;
    for (let page = 0; page < MAX_PAGES_PER_RUN; page += 1) {
      const filter: QueryFilter =
        lastId === undefined
          ? baseFilter
          : { ...baseFilter, _id: { $gt: lastId } };
      const rows = (await this.membershipModel
        .find(filter as never)
        .select(CANDIDATE_FIELDS)
        .sort({ _id: 1 })
        .limit(PAGE_SIZE)
        .lean()
        .exec()) as unknown as CandidateRow[];
      if (rows.length === 0) break;
      receipt.scanned += rows.length;
      lastId = rows[rows.length - 1]._id;

      const sendable: Array<{
        occurrenceId: string;
        userId: string;
        vars: { endsAt: string; store: string };
      }> = [];
      for (const row of rows) {
        const decision = decideGoGoPassTrialReminder(row, scope, now);
        // Compared to the literal: the API compiles without strictNullChecks,
        // where truthiness does not narrow a boolean discriminant.
        if (decision.send === false) {
          receipt.skipped[decision.reason] =
            (receipt.skipped[decision.reason] ?? 0) + 1;
        } else {
          sendable.push(decision);
        }
      }
      receipt.eligible += sendable.length;

      if (sendable.length > 0) {
        const reminded = await this.alreadyReminded(
          sendable.map((item) => item.occurrenceId),
        );
        for (const item of sendable) {
          if (reminded.has(item.occurrenceId)) {
            receipt.alreadyReminded += 1;
            continue;
          }
          try {
            await this.notifications.dispatch({
              event: GOGOPASS_TRIAL_REMINDER_EVENT,
              occurrenceId: item.occurrenceId,
              userId: item.userId,
              vars: item.vars,
            });
            receipt.dispatched += 1;
          } catch {
            // dispatch() is designed never to throw; if it does, the rest of
            // the batch still runs and the next tick retries this member.
            receipt.failed += 1;
          }
        }
      }

      if (rows.length < PAGE_SIZE) break;
    }
    return receipt;
  }

  /** Occurrence ids whose in-app Activity row already exists. */
  private async alreadyReminded(
    occurrenceIds: readonly string[],
  ): Promise<Set<string>> {
    const keyToOccurrence = new Map(
      occurrenceIds.map((occurrenceId) => [
        notificationDeliveryIdempotencyKey(
          GOGOPASS_TRIAL_REMINDER_EVENT,
          NOTIFICATION_ACTIVITY_CHANNEL,
          occurrenceId,
        ),
        occurrenceId,
      ]),
    );
    const rows = (await this.deliveryModel
      .find({ idempotency_key: { $in: [...keyToOccurrence.keys()] } } as never)
      .select({ idempotency_key: 1 })
      .lean()
      .exec()) as unknown as Array<{ idempotency_key?: unknown }>;
    const reminded = new Set<string>();
    for (const row of rows) {
      const occurrenceId = keyToOccurrence.get(String(row.idempotency_key));
      if (occurrenceId) reminded.add(occurrenceId);
    }
    return reminded;
  }
}
