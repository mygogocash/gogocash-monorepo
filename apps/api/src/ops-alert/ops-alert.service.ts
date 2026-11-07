import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';

import { BrandedEmailRenderer } from 'src/email/branded-email.renderer';
import { OpsAlertRecipientsService } from './ops-alert-recipients.service';
import { EmailService } from 'src/email/email.service';
import { emailFailureKind } from 'src/email/email-delivery-error';
import {
  OPS_ALERT_EVENT_CATALOG,
  renderOpsAlertEvent,
  type OpsAlertEventKey,
  type OpsAlertVars,
} from './ops-alert-event.catalog';
import { OpsAlertDelivery } from './schemas/ops-alert-delivery.schema';

export type OpsAlertStatus =
  'sent' | 'skipped_duplicate' | 'skipped_not_configured' | 'failed';

export interface OpsAlertResult {
  readonly status: OpsAlertStatus;
}

export interface OpsAlertInput {
  readonly event: OpsAlertEventKey;
  /**
   * Stable identity of the business OCCURRENCE, not of the attempt. Two retries
   * for the same withdrawal must pass the same value; two different withdrawals
   * must not.
   */
  readonly occurrenceId: string;
  readonly vars?: OpsAlertVars;
  /** Subject-record count, for batched alerts. Recorded on the ledger row. */
  readonly batchSize?: number;
  /**
   * One string per cell, per record, for an alert whose catalog entry declares
   * a `tableHeader`. Separate from `vars` because it is a LIST — vars are the
   * single facts of one occurrence.
   */
  readonly table?: readonly (readonly string[])[];
}

/** Cheap structural check. Real deliverability is Resend's job, not ours. */
const LOOKS_LIKE_EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function isDuplicateKeyError(err: unknown): boolean {
  return (
    !!err &&
    typeof err === 'object' &&
    'code' in err &&
    (err as { code?: number }).code === 11000
  );
}

/**
 * Fan-out point for INTERNAL operations alerts to the ops mailbox.
 *
 * Note what is absent: there is no `userId` in `OpsAlertInput` and no `User`
 * model injected here. That is the design. `NotificationService` owns member
 * consent, and its second invariant is "absence of consent is not consent"; had
 * ops alerts been added there as a flag, the one function that guards member
 * consent would ship a branch that skips it. Two services means that gate has
 * zero bypasses, and it means an ops alert is structurally incapable of
 * addressing a member.
 *
 * Invariants, matching the member service because callers are money paths:
 *  1. NEVER THROWS. A mail outage must not roll back a withdrawal, so every
 *     failure resolves to a status.
 *  2. AT MOST ONCE per occurrence. The ledger row is claimed before the provider
 *     call and never released, so a duplicate alert is structurally impossible
 *     even under concurrent cron passes.
 *  3. FAILS QUIET, NOT SILENT. A missing recipient returns
 *     `skipped_not_configured` and logs at warn — a misconfigured mailbox must be
 *     discoverable without reading the ledger.
 */
@Injectable()
export class OpsAlertService {
  private readonly logger = new Logger(OpsAlertService.name);
  private readonly recipient: string;

  constructor(
    @InjectModel(OpsAlertDelivery.name)
    private readonly deliveryModel: Model<OpsAlertDelivery>,
    private readonly emailService: EmailService,
    private readonly branded: BrandedEmailRenderer,
    private readonly recipients: OpsAlertRecipientsService,
    config: ConfigService,
  ) {
    this.recipient = (config.get<string>('env.OPS_ALERT_EMAIL') ?? '').trim();
  }

  async dispatch(input: OpsAlertInput): Promise<OpsAlertResult> {
    try {
      return await this.dispatchEmail(input);
    } catch (err) {
      // The event key plus the ledger is enough to correlate; the thrown object
      // may echo provider or recipient detail, so it is not logged.
      this.logger.error(
        `Ops alert dispatch failed for event ${input.event}: ${
          err instanceof Error ? err.name : 'unknown error'
        }`,
      );
      return { status: 'failed' };
    }
  }

  private async dispatchEmail(input: OpsAlertInput): Promise<OpsAlertResult> {
    const definition = OPS_ALERT_EVENT_CATALOG[input.event];
    if (!definition) {
      this.logger.error(`Unknown ops alert event key: ${input.event}`);
      return { status: 'failed' };
    }

    if (!LOOKS_LIKE_EMAIL.test(this.recipient)) {
      // Warn rather than error: an unset ops mailbox is a configuration gap, not
      // a fault, but it must not be invisible.
      this.logger.warn(
        `OPS_ALERT_EMAIL is not a usable address; skipping ops alert ${input.event}.`,
      );
      return { status: 'skipped_not_configured' };
    }

    const occurrenceId = input.occurrenceId?.trim() ?? '';
    if (!occurrenceId) {
      // Without an occurrence identity there is no idempotency fence, so a retry
      // would email twice. Refuse rather than risk the duplicate.
      this.logger.error(
        `Ops alert ${input.event} was dispatched without an occurrenceId.`,
      );
      return { status: 'failed' };
    }

    const idempotencyKey = `${input.event}:email:${occurrenceId}`;
    try {
      await this.deliveryModel.create({
        event_key: input.event,
        recipient: this.recipient,
        channel: 'email',
        idempotency_key: idempotencyKey,
        status: 'claimed',
        ...(input.batchSize === undefined
          ? {}
          : { batch_size: input.batchSize }),
      });
    } catch (err) {
      if (isDuplicateKeyError(err)) {
        return { status: 'skipped_duplicate' };
      }
      throw err;
    }

    const rendered = renderOpsAlertEvent(
      input.event,
      input.vars ?? {},
      input.table,
    );
    let providerMessageId: string;
    try {
      // Rendered after the ledger claim and inside this try, so a render failure
      // resolves to `failed` (claim retained) exactly like a transport failure.
      const html = await this.branded.renderOpsAlert({
        subject: rendered.subject,
        lines: rendered.lines,
        tag: definition.tag,
        rows: rendered.rows,
        items: rendered.items,
        tableHeader: rendered.tableHeader,
        table: rendered.table,
        footerRows: rendered.footerRows,
        closingLines: rendered.closingLines,
        cta: rendered.cta,
      });
      // The shared mailbox plus whoever holds the roles this alert is addressed
      // to. Resolved per send rather than cached: promoting or removing an
      // admin changes who is paged, with no second place to edit.
      const to = await this.recipients.recipientsFor(
        input.event,
        this.recipient,
      );
      ({ providerMessageId } = await this.emailService.sendEmail({
        to,
        subject: rendered.subject,
        html,
        text: rendered.text,
        tags: { event: input.event, category: 'ops' },
        // #5722 slice 1.3: the transport's retries carry one Resend
        // idempotency key, derived from this occurrence's claim.
        idempotencyKey,
      }));
    } catch (error) {
      // The claim stays. Re-alerting on a money event is worse than losing one
      // alert; `failed` rows are the operational signal for a manual replay,
      // with the kind of failure beside them (#5722 slice 1.3). `network` and
      // `provider_error` may still have been delivered; see
      // `EmailProviderErrorKind` before replaying one.
      const kind = emailFailureKind(error);
      await this.deliveryModel.updateOne(
        { idempotency_key: idempotencyKey },
        { $set: { status: 'failed', provider_error_kind: kind } },
      );
      this.logger.error(
        `Ops alert transport rejected event ${input.event} (${kind}).`,
      );
      return { status: 'failed' };
    }

    // Resend took the alert. Recorded outside the send's try (#5722 review
    // round 1): a failed write here must not become a `failed` row, the
    // manual-replay signal, which would page the mailbox twice. The row stays
    // `claimed`, which nothing replays.
    try {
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
    } catch (error) {
      this.logger.error(
        `Ops alert sent but not recorded for event ${input.event}: ${
          error instanceof Error ? error.name : 'unknown error'
        }; the row stays claimed.`,
      );
    }
    return { status: 'sent' };
  }
}
