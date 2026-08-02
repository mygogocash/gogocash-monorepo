import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import { EmailService } from 'src/email/email.service';
import { BrandedEmailRenderer } from 'src/email/branded-email.renderer';
import { User } from 'src/user/schemas/user.schema';
import {
  NOTIFICATION_EVENT_CATALOG,
  type NotificationEventKey,
  type NotificationEventVars,
  renderNotificationEvent,
} from './notification-event.catalog';
import { NotificationDelivery } from './schemas/notification-delivery.schema';
import { NotificationPreference } from './schemas/notification-preference.schema';

export type NotificationDispatchStatus =
  | 'sent'
  | 'skipped_duplicate'
  | 'skipped_opted_out'
  | 'skipped_no_verified_email'
  | 'skipped_unknown_user'
  | 'failed';

export interface NotificationDispatchResult {
  readonly status: NotificationDispatchStatus;
}

export interface NotificationDispatchInput {
  readonly userId: string;
  readonly event: NotificationEventKey;
  /**
   * Stable identity of the business OCCURRENCE, not of the attempt. Two retries
   * of the same withdrawal approval must pass the same value; two different
   * withdrawals must not.
   */
  readonly occurrenceId: string;
  readonly vars?: NotificationEventVars;
}

const EXACT_OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;

function isDuplicateKeyError(err: unknown): boolean {
  return (
    !!err &&
    typeof err === 'object' &&
    'code' in err &&
    (err as { code?: number }).code === 11000
  );
}

/**
 * Fan-out point for user-facing notifications.
 *
 * Three invariants, in this order, because every caller is a money path:
 *  1. NEVER THROWS. A mail outage must not roll back a withdrawal approval, so
 *     every failure resolves to a status instead of propagating.
 *  2. FAILS CLOSED. No preference row, opted out, no verified email, unknown
 *     user -> no send. Absence of consent is not consent.
 *  3. AT MOST ONCE per occurrence. The delivery ledger row is claimed before the
 *     provider call and never released, so a duplicate email is structurally
 *     impossible even under concurrent cron passes.
 */
@Injectable()
export class NotificationService {
  private readonly logger = new Logger(NotificationService.name);

  constructor(
    @InjectModel(User.name) private readonly userModel: Model<User>,
    @InjectModel(NotificationPreference.name)
    private readonly preferenceModel: Model<NotificationPreference>,
    @InjectModel(NotificationDelivery.name)
    private readonly deliveryModel: Model<NotificationDelivery>,
    private readonly emailService: EmailService,
    private readonly branded: BrandedEmailRenderer,
  ) {}

  async dispatch(
    input: NotificationDispatchInput,
  ): Promise<NotificationDispatchResult> {
    try {
      return await this.dispatchEmail(input);
    } catch (err) {
      // Recipient data must not reach the logs; the event key + status is
      // enough to correlate with the delivery ledger.
      this.logger.error(
        `Notification dispatch failed for event ${input.event}: ${
          err instanceof Error ? err.name : 'unknown error'
        }`,
      );
      return { status: 'failed' };
    }
  }

  private async dispatchEmail(
    input: NotificationDispatchInput,
  ): Promise<NotificationDispatchResult> {
    const definition = NOTIFICATION_EVENT_CATALOG[input.event];
    if (!definition) {
      this.logger.error(`Unknown notification event key: ${input.event}`);
      return { status: 'failed' };
    }

    const occurrenceId = input.occurrenceId?.trim() ?? '';
    if (!occurrenceId) {
      // Without an occurrence identity there is no idempotency fence, so a
      // retry would email twice. Refuse rather than risk the duplicate.
      this.logger.error(
        `Notification event ${input.event} was dispatched without an occurrenceId.`,
      );
      return { status: 'failed' };
    }

    const userId = String(input.userId ?? '').trim();
    if (!EXACT_OBJECT_ID_HEX.test(userId)) {
      return { status: 'skipped_unknown_user' };
    }
    const userObjectId = new Types.ObjectId(userId);

    const user = (await this.userModel.findById(userObjectId).lean()) as {
      email?: string;
      email_verified?: boolean;
    } | null;
    if (!user) {
      return { status: 'skipped_unknown_user' };
    }

    const recipient = String(user.email ?? '').trim();
    if (!recipient || user.email_verified !== true) {
      return { status: 'skipped_no_verified_email' };
    }

    if (!definition.alwaysSend) {
      const preference = (await this.preferenceModel
        .findOne({ user_id: userObjectId })
        .lean()) as { email_enabled?: boolean } | null;
      if (preference?.email_enabled !== true) {
        return { status: 'skipped_opted_out' };
      }
    }

    const idempotencyKey = `${input.event}:email:${occurrenceId}`;
    try {
      await this.deliveryModel.create({
        user_id: userObjectId,
        event_key: input.event,
        channel: 'email',
        idempotency_key: idempotencyKey,
        status: 'claimed',
      });
    } catch (err) {
      if (isDuplicateKeyError(err)) {
        return { status: 'skipped_duplicate' };
      }
      throw err;
    }

    const rendered = renderNotificationEvent(input.event, input.vars ?? {});
    try {
      // Rendered after the ledger claim and inside this try: a render failure
      // resolves to `failed` (claim retained) like any transport failure, so
      // the never-throws / fails-closed / at-most-once invariants hold.
      const html = await this.branded.renderNotification({
        subject: rendered.subject,
        lines: rendered.lines,
        category: definition.category,
      });
      const { providerMessageId } = await this.emailService.sendEmail({
        to: recipient,
        subject: rendered.subject,
        html,
        text: rendered.text,
      });
      await this.deliveryModel.updateOne(
        { idempotency_key: idempotencyKey },
        {
          $set: {
            status: 'sent',
            provider_message_id: providerMessageId,
            sent_at: new Date(),
          },
        },
      );
      return { status: 'sent' };
    } catch {
      // The claim stays: re-sending a money notification is worse than losing
      // one. `failed` rows are the operational signal for a manual replay.
      await this.deliveryModel.updateOne(
        { idempotency_key: idempotencyKey },
        { $set: { status: 'failed' } },
      );
      this.logger.error(
        `Notification transport rejected event ${input.event}.`,
      );
      return { status: 'failed' };
    }
  }
}
