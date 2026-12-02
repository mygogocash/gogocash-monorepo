import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';

import { User } from '../../user/schemas/user.schema';
import {
  markEmailUndeliverable,
  undeliverableReasonOf,
} from '../email-undeliverable';
import { RESEND_CLIENT, type ResendLike } from '../resend.provider';
import {
  RESEND_OUTCOME_FIELDS,
  parseResendWebhook,
  type ResendDeliveryEvent,
} from './resend-webhook-event';
import {
  isResendWebhookEnabled,
  resendWebhookSecret,
} from './resend-webhook-switch';
import {
  ResendWebhookPort,
  type ResendLedgerOutcome,
  type ResendWebhookOutcome,
} from './resend-webhook.port';

const SWITCHED_OFF = 'Email delivery events are switched off.';
const NOT_READY = 'Email delivery events are temporarily unavailable.';
const BAD_SIGNATURE = 'Invalid email delivery event signature.';
const UNREADABLE = 'Unreadable email delivery event.';

/**
 * #5862 W-3: how long a bounce or complaint that matches no ledger row is
 * sent back for another try (503) instead of being recorded as unmatched.
 * Svix retries a non-2xx answer after about 5 seconds and 5 minutes, so a row
 * written just after the send is found on a retry; an event older than this
 * is recorded as unmatched, as before.
 */
const EARLY_UNMATCHED_RETRY_MS = 10 * 60_000;

/** The two events that can mark an address undeliverable. */
const MARKING_EVENT_TYPES: ReadonlySet<string> = new Set([
  'email.bounced',
  'email.complained',
]);

type LedgerOutcome = ResendWebhookOutcome;

export type ResendWebhookResult =
  | { received: true; outcome: LedgerOutcome | 'ignored' }
  | { received: true; duplicate: true; outcome: LedgerOutcome };

/**
 * The SDK's verifier throws `WebhookVerificationError` for a missing header,
 * a timestamp outside five minutes or a signature that does not match. It is
 * matched by name because the class lives in `standardwebhooks`, which the
 * API does not depend on directly.
 */
function isVerificationFailure(error: unknown): boolean {
  return error instanceof Error && error.name === 'WebhookVerificationError';
}

/** The only thing logged about a failure: a code, never a message. */
function errorCode(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === 'number' || typeof code === 'string') {
    return String(code)
      .replace(/[^A-Za-z0-9_-]/g, '')
      .slice(0, 32);
  }
  return error instanceof Error
    ? error.name.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64)
    : 'unknown';
}

/**
 * `POST /webhooks/resend` (#5724 slice 3.1): Resend's delivery events, stored
 * against `provider_message_id` on both email ledgers.
 *
 * Order, each step failing closed:
 * 1. `RESEND_WEBHOOK_ENABLED` must be the literal `1`, else 503.
 * 2. `RESEND_WEBHOOK_SECRET` and a real Resend client (RESEND_API_KEY) must
 *    exist, else 503.
 * 3. `resend.webhooks.verify` checks the raw body, the `svix-*` headers and
 *    the five-minute window, else 401.
 * 4. Events other than the six outcomes are acknowledged and dropped.
 * 5. The indexes it relies on are built once per process, else 503.
 * 6. An event already recorded (same `svix-id`) answers `duplicate` and
 *    writes nothing.
 * 7. The outcome is written to the member ledger, else the ops-alert ledger,
 *    else nowhere; then the event is recorded once. A message id on neither
 *    ledger is "unmatched": ignored, and counted as its recorded row. #5862
 *    W-3: a bounce or complaint that is unmatched while under ten minutes old
 *    is not recorded and answers 503, so Resend sends it again once its send's
 *    row exists (`arrivedBeforeItsSend`).
 *
 * 8. #5724 slice 3.2: a hard bounce or a complaint on a member email marks
 *    that member's address undeliverable, before the event is recorded, when
 *    the event is about the address the member has now
 *    (`markEmailUndeliverable`). A failed mark write throws, so the event is
 *    not recorded and Resend sends it again.
 *
 * Every read and write of the inbox and the two ledgers goes through
 * `ResendWebhookPort` (#6400 Parts 3 and 25a); only the address mark still
 * takes the member model, until #6400 Part 25b.
 *
 * The ledger write is a `$min` of the outcome's time, so applying it twice
 * changes nothing; a crash between the write and the record is safe, because
 * Resend sends the event again and the write repeats harmlessly. The mark is
 * a compare-and-set that keeps the first mark, so it repeats harmlessly too.
 *
 * Nothing logs an address: the sender, subject and provider messages are
 * never read, the recipient is read only as a fingerprint (see
 * `resend-webhook-event.ts`), and failures log a code only.
 */
@Injectable()
export class ResendWebhookService {
  private readonly logger = new Logger(ResendWebhookService.name);
  private indexSetup?: Promise<void>;
  private indexSetupError?: unknown;

  constructor(
    private readonly store: ResendWebhookPort,
    @Inject(RESEND_CLIENT) private readonly resend: ResendLike,
    @InjectModel(User.name) private readonly users: Model<User>,
  ) {}

  async handle(input: {
    rawBody: Buffer | undefined;
    headers: { id?: string; timestamp?: string; signature?: string };
  }): Promise<ResendWebhookResult> {
    if (!isResendWebhookEnabled()) {
      throw new ServiceUnavailableException(SWITCHED_OFF);
    }
    const secret = resendWebhookSecret();
    const verifier = this.resend.webhooks;
    if (!secret || !verifier) {
      this.logger.error(
        `resend_webhook_not_configured secret=${secret ? 'set' : 'missing'} client=${verifier ? 'set' : 'missing'}`,
      );
      throw new ServiceUnavailableException(NOT_READY);
    }
    if (!Buffer.isBuffer(input.rawBody)) {
      throw new BadRequestException(UNREADABLE);
    }

    let payload: unknown;
    try {
      payload = verifier.verify({
        payload: input.rawBody.toString('utf8'),
        headers: {
          id: input.headers.id ?? '',
          timestamp: input.headers.timestamp ?? '',
          signature: input.headers.signature ?? '',
        },
        webhookSecret: secret,
      });
    } catch (error) {
      if (isVerificationFailure(error)) {
        throw new UnauthorizedException(BAD_SIGNATURE);
      }
      if (error instanceof SyntaxError) {
        // Signed with our secret, but not JSON.
        throw new BadRequestException(UNREADABLE);
      }
      // The SDK could not read the secret itself (not base64, empty).
      this.logger.error(
        `resend_webhook_secret_unusable reason=${errorCode(error)}`,
      );
      throw new ServiceUnavailableException(NOT_READY);
    }

    // The same clock the signature window was checked against.
    const receivedAt = new Date(Date.now());
    const parsed = parseResendWebhook(payload, receivedAt);
    if (parsed.kind === 'unreadable') {
      throw new BadRequestException(UNREADABLE);
    }
    if (parsed.kind === 'ignored') {
      return { received: true, outcome: 'ignored' };
    }

    await this.ensureIndexes();
    // Non-empty: the verifier refuses a missing svix-id.
    const webhookId = String(input.headers.id).trim();
    const seen = await this.store.findByWebhookId(webhookId);
    if (seen?.outcome) {
      return { received: true, duplicate: true, outcome: seen.outcome };
    }

    const event = parsed.event;
    const outcome = await this.applyToLedgers(event);
    if (outcome === 'unmatched' && arrivedBeforeItsSend(event, receivedAt)) {
      // #5862 W-3: nothing recorded, so Svix's retry is not a duplicate.
      this.logger.warn(
        `resend_webhook_early_unmatched type=${event.type} tag_event=${event.tagEvent ?? 'none'} tag_category=${event.tagCategory ?? 'none'}`,
      );
      throw new ServiceUnavailableException(NOT_READY);
    }
    const { created } = await this.store.insertOnce({
      webhook_id: webhookId,
      event_type: event.type,
      ...(event.emailId ? { provider_message_id: event.emailId } : {}),
      occurred_at: event.occurredAt,
      outcome,
      ...(event.tagEvent ? { tag_event: event.tagEvent } : {}),
      ...(event.tagCategory ? { tag_category: event.tagCategory } : {}),
    });
    if (!created) {
      // The same event delivered twice at once: the other request recorded it.
      return { received: true, duplicate: true, outcome };
    }
    if (outcome === 'unmatched') {
      this.logger.warn(
        `resend_webhook_unmatched type=${event.type} tag_event=${event.tagEvent ?? 'none'} tag_category=${event.tagCategory ?? 'none'}`,
      );
    }
    return { received: true, outcome };
  }

  private async applyToLedgers(
    event: ResendDeliveryEvent,
  ): Promise<LedgerOutcome> {
    if (!event.emailId) return 'unmatched';
    const outcome = ledgerOutcome(event);
    const member = await this.store.recordMemberOutcome(event.emailId, outcome);
    if (member === 'matched') {
      await this.markIfUndeliverable(event, event.emailId);
      return 'notification';
    }
    const ops = await this.store.recordOpsAlertOutcome(event.emailId, outcome);
    if (ops === 'matched') return 'ops_alert';
    return 'unmatched';
  }

  /**
   * #5724 slice 3.2: a hard bounce or a complaint on a member email marks the
   * member's address undeliverable. Ops alerts mark nobody: they go to staff.
   * Only the row's member id and send time are read, and only on those two
   * events. Logs the reason and the outcome, never an address or a member.
   */
  private async markIfUndeliverable(
    event: ResendDeliveryEvent,
    providerMessageId: string,
  ): Promise<void> {
    const reason = undeliverableReasonOf(event);
    if (!reason) return;
    const row = await this.store.findMemberSend(providerMessageId);
    if (!row?.user_id) return;
    const outcome = await markEmailUndeliverable(this.users, {
      userId: row.user_id,
      reason,
      at: event.occurredAt,
      sentAt: row.sent_at ?? row.createdAt ?? null,
      recipientFingerprint: event.recipientFingerprint,
    });
    this.logger.log(
      `resend_webhook_undeliverable reason=${reason} outcome=${outcome} tag_event=${event.tagEvent ?? 'none'}`,
    );
  }

  /**
   * The inbox's unique and expiry indexes, and the `provider_message_id`
   * lookup on both ledgers, built before the first write in this process (a
   * deploy builds no index). Until that succeeds nothing is read or written,
   * the route answers 503, and Resend sends the event again later. A failed
   * build is tried again on the next event.
   */
  private async ensureIndexes(): Promise<void> {
    if (!this.indexSetup) {
      this.indexSetupError = undefined;
      this.indexSetup = this.store.ensureStorage().then(
        () => undefined,
        (error: unknown) => {
          this.indexSetupError = error;
          this.logger.error(
            `resend_webhook_index_setup_failed code=${errorCode(error)}`,
          );
        },
      );
    }
    const attempt = this.indexSetup;
    await attempt;
    if (this.indexSetupError) {
      if (this.indexSetup === attempt) this.indexSetup = undefined;
      throw new ServiceUnavailableException(NOT_READY);
    }
  }
}

/**
 * #5862 W-3: a bounce or complaint with a message id that matched no ledger
 * row and happened less than `EARLY_UNMATCHED_RETRY_MS` ago, by its own time:
 * its send's row may not be written yet. An event with no message id can
 * never match, and one whose time did not parse or lies further in the future
 * than the window cannot be dated, so those are recorded as unmatched.
 */
function arrivedBeforeItsSend(
  event: ResendDeliveryEvent,
  receivedAt: Date,
): boolean {
  if (!MARKING_EVENT_TYPES.has(event.type) || !event.emailId) return false;
  if (!event.occurredAtFromEvent) return false;
  const age = receivedAt.getTime() - event.occurredAt.getTime();
  return age < EARLY_UNMATCHED_RETRY_MS && age > -EARLY_UNMATCHED_RETRY_MS;
}

/**
 * The event's outcome as the ledgers keep it: the outcome time its type sets,
 * and the plain-word details it carried. The adapter writes the time as a
 * `$min` and only the non-empty details.
 */
function ledgerOutcome(event: ResendDeliveryEvent): ResendLedgerOutcome {
  return {
    field: RESEND_OUTCOME_FIELDS[event.type],
    at: event.occurredAt,
    bounceType: event.bounceType,
    bounceSubType: event.bounceSubType,
    failedReason: event.failedReason,
    suppressedType: event.suppressedType,
  };
}
