import { Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { BrandedEmailRenderer } from 'src/email/branded-email.renderer';
import { OpsAlertRecipientsService } from './ops-alert-recipients.service';
import { EmailService } from 'src/email/email.service';
import { emailFailureKind } from 'src/email/email-delivery-error';
import { NotificationSkipCounterService } from 'src/notification/notification-skip-counter.service';
import type { AdminV2EmailSkipReason } from '@gogocash/contracts';
import {
  OPS_ALERT_EVENT_CATALOG,
  renderOpsAlertEvent,
  type OpsAlertEventKey,
  type OpsAlertVars,
} from './ops-alert-event.catalog';
import { alertLedgerFrom } from './alert-ledger.mongo.adapter';
import { AlertLedgerPort } from './alert-ledger.port';

export type OpsAlertStatus =
  'sent' | 'skipped_duplicate' | 'skipped_not_configured' | 'failed';

export interface OpsAlertResult {
  readonly status: OpsAlertStatus;
}

/**
 * Where the mail transport stands for one dispatch (see `OpsAlertInput.onSend`):
 * about to be called, took the mail, or refused it.
 */
export type OpsAlertSendPhase = 'started' | 'accepted' | 'failed';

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
  /**
   * Asked right after the ledger claim and again just before the send. A caller
   * that no longer wants this dispatch to send (it gave up on it while it
   * waited on the database, and its retry will send instead) answers true, and
   * the alert is dropped unsent with status `failed`. The claim stays, so
   * nothing replays it: sending news that is out of date is worse than not
   * sending. A hook that throws counts as false, so it can never hold an alert
   * back.
   */
  readonly isStale?: () => boolean;
  /**
   * Told, synchronously, that the mail transport is about to be called
   * (`started`, right after the last `isStale` check, so `isStale` is never
   * asked once it has been said) and then how it answered (`accepted` or
   * `failed`), before the ledger records either. A caller that gives up on a
   * slow dispatch uses it to tell one still stuck before the send, which
   * `isStale` can stop, from one whose mail may already be on its way, and to
   * learn that the mail was taken without waiting for the ledger write. A hook
   * that throws is ignored.
   */
  readonly onSend?: (phase: OpsAlertSendPhase) => void;
}

/** Cheap structural check. Real deliverability is Resend's job, not ours. */
const LOOKS_LIKE_EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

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
  private readonly ledger: AlertLedgerPort;

  constructor(
    ledger: AlertLedgerPort,
    private readonly emailService: EmailService,
    private readonly branded: BrandedEmailRenderer,
    private readonly recipients: OpsAlertRecipientsService,
    config: ConfigService,
    /**
     * #5813: counts the alerts this service skips. Optional so a module that
     * provides this service without it still boots and sends exactly as
     * before (a missing provider is UnknownDependenciesException, a failed
     * health check); `ops-alert.module.spec.ts` pins that `OpsAlertModule`
     * does provide it.
     */
    @Optional()
    private readonly skipCounter?: NotificationSkipCounterService,
  ) {
    this.ledger = alertLedgerFrom(ledger);
    this.recipient = (config.get<string>('env.OPS_ALERT_EMAIL') ?? '').trim();
  }

  /**
   * #5813: counts one skip decision (always under email, the only channel ops
   * alerts use) and moves on. Bookkeeping, never a gate: started and NOT
   * awaited, so a slow or failing counter can neither change the alert's
   * result nor delay it. `record` never throws and returns nothing; this
   * wrapper is the second guard, for a counter that ever does (it also catches
   * a rejected promise). Only the catalog key, the channel and the reason go
   * in and reach the log: never the mailbox, an occurrence or the error text.
   */
  private noteSkip(
    event: OpsAlertEventKey,
    reason: AdminV2EmailSkipReason,
  ): void {
    const counter = this.skipCounter;
    if (!counter) return;
    try {
      const returned: unknown = counter.record({
        event_key: event,
        channel: 'email',
        reason,
      });
      void Promise.resolve(returned).catch((error: unknown) =>
        this.logSkipCountFailure(event, reason, error),
      );
    } catch (error) {
      this.logSkipCountFailure(event, reason, error);
    }
  }

  private logSkipCountFailure(
    event: OpsAlertEventKey,
    reason: AdminV2EmailSkipReason,
    error: unknown,
  ): void {
    this.logger.error(
      `Skip count not recorded for ops alert ${event} (email, ${reason}): ${
        error instanceof Error ? error.name : 'unknown error'
      }`,
    );
  }

  /** `input.isStale`, with a hook that throws read as "not stale". */
  private isOvertaken(input: OpsAlertInput): boolean {
    if (!input.isStale) return false;
    try {
      return input.isStale();
    } catch {
      return false;
    }
  }

  private dropOvertaken(input: OpsAlertInput): OpsAlertResult {
    // The claim stays, as on any other failure after it (invariant 2).
    this.logger.warn(
      `Ops alert ${input.event} was marked stale by its caller before it was sent; dropping it. Its ledger row stays claimed.`,
    );
    return { status: 'failed' };
  }

  /** `input.onSend`, with a hook that throws ignored. */
  private noteSend(input: OpsAlertInput, phase: OpsAlertSendPhase): void {
    if (!input.onSend) return;
    try {
      input.onSend(phase);
    } catch {
      // A bookkeeping hook never decides whether, or what, an alert sends.
    }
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
      this.noteSkip(input.event, 'not_configured');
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
    const claimed = await this.ledger.claim({
      event_key: input.event,
      recipient: this.recipient,
      channel: 'email',
      idempotency_key: idempotencyKey,
      ...(input.batchSize === undefined ? {} : { batch_size: input.batchSize }),
    });
    if (claimed === 'duplicate') {
      this.noteSkip(input.event, 'duplicate');
      return { status: 'skipped_duplicate' };
    }
    // The claim may have waited a long while on the database.
    if (this.isOvertaken(input)) return this.dropOvertaken(input);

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
      // The recipient lookup is a database read too: look again before sending.
      if (this.isOvertaken(input)) return this.dropOvertaken(input);
      // No await between the check above and this call, so a caller that gave
      // up on this dispatch either has it stopped by the check, or is told here
      // that the mail may be on its way.
      this.noteSend(input, 'started');
      try {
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
      } catch (sendError) {
        this.noteSend(input, 'failed');
        throw sendError;
      }
      this.noteSend(input, 'accepted');
    } catch (error) {
      // The claim stays. Re-alerting on a money event is worse than losing one
      // alert; `failed` rows are the operational signal for a manual replay,
      // with the kind of failure beside them (#5722 slice 1.3). `network` and
      // `provider_error` may still have been delivered; see
      // `EmailProviderErrorKind` before replaying one.
      const kind = emailFailureKind(error);
      await this.ledger.markFailed(idempotencyKey, kind);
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
      await this.ledger.markSent(idempotencyKey, providerMessageId, new Date());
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
