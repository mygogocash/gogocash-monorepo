import { Injectable, Logger, Optional } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import { EmailService } from 'src/email/email.service';
import { emailFailureKind } from 'src/email/email-delivery-error';
import {
  activeUndeliverableMark,
  type EmailUndeliverableReason,
  undeliverableSkipEnabled,
} from 'src/email/email-undeliverable';
import { BrandedEmailRenderer } from 'src/email/branded-email.renderer';
import { memberLogRef } from 'src/common/member-log-ref';
import { User } from 'src/user/schemas/user.schema';
import {
  NOTIFICATION_ACTIVITY_CHANNEL,
  isNotificationActivityEventKey,
  normalizeUserLocale,
  resolveNotificationActivityPath,
  type AdminV2EmailSkipChannel,
  type AdminV2EmailSkipReason,
} from '@gogocash/contracts';
import {
  NOTIFICATION_EVENT_CATALOG,
  type NotificationEventKey,
  type NotificationEventVars,
} from './notification-event.catalog';
import { renderNotificationCopy } from './notification-copy.catalog';
import { verifiedEmailRecipient } from './verified-email-recipient';
import { isLineNotifyAvailable } from './line-notify-enabled';
import { LineNotifyTransport } from './line-notify.transport';
import { NotificationSkipCounterService } from './notification-skip-counter.service';
import { PushDispatcherService } from './push-dispatcher.service';
import { isPushEnabled, isPushRolloutAllowed } from './push-enabled';
import { NotificationDelivery } from './schemas/notification-delivery.schema';
import { NotificationPreference } from './schemas/notification-preference.schema';

export type NotificationDispatchStatus =
  | 'sent'
  | 'skipped_duplicate'
  | 'skipped_opted_out'
  | 'skipped_no_verified_email'
  /**
   * #5724 slice 3.2: the member's address had a hard bounce or a complaint
   * (`activeUndeliverableMark`), so no provider call was made.
   */
  | 'skipped_undeliverable'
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

/**
 * #5862 review round 1, follow-up A: the member fields every channel reads,
 * read once per dispatch by `_id`. `anonymized_at` stops every channel for an
 * erased account; the rest are the email channel's address, verification,
 * language and undeliverable mark, push's rollout market and LINE's id. A
 * field a channel starts to read must be added here: `DispatchMember` is
 * built from these keys, so reading any other field does not compile.
 */
const DISPATCH_MEMBER_FIELDS = {
  anonymized_at: 1,
  email: 1,
  email_verified: 1,
  locale: 1,
  email_undeliverable_at: 1,
  email_undeliverable_reason: 1,
  email_undeliverable_fingerprint: 1,
  market: 1,
  id_line: 1,
} as const;

/** The member as the projection returns it: only those fields, each optional. */
type DispatchMember = Partial<Pick<User, keyof typeof DISPATCH_MEMBER_FIELDS>>;

/**
 * The member as dispatch read it: `read: false` when it did not (no read was
 * needed, or the read failed), and then each channel reads the member itself,
 * as it did before; `member: null` when no account has the id.
 */
type DispatchMemberRead =
  | { readonly read: true; readonly member: DispatchMember | null }
  | { readonly read: false };

const MEMBER_NOT_READ: DispatchMemberRead = { read: false };

/**
 * The catalog categories LINE may carry. Every catalog event is in one of these
 * today; checked anyway so a future non-transactional category added to the
 * catalog cannot reach LINE by default.
 */
const LINE_TRANSACTIONAL_CATEGORIES: ReadonlySet<string> = new Set([
  'money',
  'rewards',
  'security',
]);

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
 *
 * The in-app channel is governed by (1) and (3) but deliberately NOT by (2).
 * Nothing is sent, so there is no consent to fail closed on: the row is the
 * member's own record of their own money, readable only by them behind their own
 * token. Gating it on `email_enabled` would mean a member who turned emails off
 * also lost the in-app history of their own withdrawals — which is the exact
 * member the Activity screen exists for.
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
    /**
     * Optional so the email path stands alone.
     *
     * The module always provides it; declaring it optional means a harness (or a
     * future module that only needs email) constructs a service whose push
     * channel is a no-op rather than a broken dependency. Email correctness must
     * not depend on push being wired.
     */
    @Optional()
    private readonly pushDispatcher?: PushDispatcherService,
    /** Optional for the same reason as push: email must not depend on it. */
    @Optional()
    private readonly lineNotify?: LineNotifyTransport,
    /**
     * #5813: counts the sends this service skips. Optional so a module that
     * provides this service without it still boots (a missing provider would
     * otherwise be UnknownDependenciesException, a failed health check) and
     * sends exactly as before; `notification.module.spec.ts` pins that the
     * modules that matter do provide it.
     */
    @Optional()
    private readonly skipCounter?: NotificationSkipCounterService,
  ) {}

  /**
   * #5813: counts one skip decision by message, channel and reason, and moves
   * on. Bookkeeping, never a gate: it is started and NOT awaited, so a slow or
   * failing counter can neither change a result nor delay a send, and nothing
   * reads it back to decide what to send. `record` never throws and returns
   * nothing; this wrapper is the second guard, for a counter that ever does
   * (it also catches a rejected promise). Only the catalog key, the channel
   * and the reason go in, and only they reach the log: never the member, an
   * address, an occurrence or the error text.
   */
  private noteSkip(
    event: NotificationEventKey,
    channel: AdminV2EmailSkipChannel,
    reason: AdminV2EmailSkipReason,
  ): void {
    const counter = this.skipCounter;
    if (!counter) return;
    try {
      const returned: unknown = counter.record({
        event_key: event,
        channel,
        reason,
      });
      void Promise.resolve(returned).catch((error: unknown) =>
        this.logSkipCountFailure(event, channel, reason, error),
      );
    } catch (error) {
      this.logSkipCountFailure(event, channel, reason, error);
    }
  }

  private logSkipCountFailure(
    event: NotificationEventKey,
    channel: AdminV2EmailSkipChannel,
    reason: AdminV2EmailSkipReason,
    error: unknown,
  ): void {
    this.logger.error(
      `Skip count not recorded for event ${event} (${channel}, ${reason}): ${
        error instanceof Error ? error.name : 'unknown error'
      }`,
    );
  }

  async dispatch(
    input: NotificationDispatchInput,
  ): Promise<NotificationDispatchResult> {
    // #5862 review round 1, follow-up A: an erased account gets nothing, on
    // any channel. Erasure deletes the member's ledger rows, and with them the
    // duplicate-send check, so a late money event wrote a new in-app row with
    // its amounts and shop name and pushed again. One read by `_id`, which
    // every channel below reuses: a live member's notice costs no extra read.
    // A failed read stops nothing: the channels read the member themselves,
    // as they did before, so a read error never blocks a live member's notice.
    const memberRead = await this.readDispatchMember(input);
    if (memberRead.read && memberRead.member?.anonymized_at) {
      this.logger.log(
        `Notification ${input.event} not sent: the account is erased (userRef=${memberLogRef(input.userId)})`,
      );
      // #5813: one decision for every channel, counted once under email, the
      // channel whose status this returns. Push, LINE and in-app write nothing
      // for an erased account either, and are not counted.
      this.noteSkip(input.event, 'email', 'unknown_user');
      return { status: 'skipped_unknown_user' };
    }
    // FIRST, and before every consent gate: the member's own record of the
    // occurrence must exist even when we are not allowed to contact them about
    // it. Like push, it cannot change the email result and cannot throw.
    await this.runActivityChannel(input, memberRead);
    const email = await this.runEmailChannel(input, memberRead);
    // Push runs AFTER email and cannot change its result. The two channels have
    // separate ledger claims, separate opt-ins, and separate failure handling,
    // so a push outage can never downgrade an email that was already sent — and
    // the returned status keeps meaning exactly what it always meant: the email.
    await this.runPushChannel(input, memberRead);
    // LINE follows the same contract as push: its own claim, its own opt-in,
    // never throws, never changes the returned email status.
    await this.runLineChannel(input, memberRead);
    return email;
  }

  /**
   * The one read of the member for a dispatch. Made only when the email
   * channel would have read the member anyway (a catalog event, an
   * occurrence id and a valid member id), so it replaces that read and adds
   * none. Never throws: a failed read is logged by error name and answers
   * `read: false`.
   */
  private async readDispatchMember(
    input: NotificationDispatchInput,
  ): Promise<DispatchMemberRead> {
    if (!NOTIFICATION_EVENT_CATALOG[input.event]) return MEMBER_NOT_READ;
    if (!input.occurrenceId?.trim()) return MEMBER_NOT_READ;
    const userId = String(input.userId ?? '').trim();
    if (!EXACT_OBJECT_ID_HEX.test(userId)) return MEMBER_NOT_READ;
    try {
      return {
        read: true,
        member: await this.findDispatchMember(new Types.ObjectId(userId)),
      };
    } catch (err) {
      this.logger.error(
        `Member read failed for event ${input.event}; each channel reads the member itself: ${
          err instanceof Error ? err.name : 'unknown error'
        }`,
      );
      return MEMBER_NOT_READ;
    }
  }

  private async findDispatchMember(
    userObjectId: Types.ObjectId,
  ): Promise<DispatchMember | null> {
    return (await this.userModel
      .findById(userObjectId)
      .select(DISPATCH_MEMBER_FIELDS)
      .lean()) as DispatchMember | null;
  }

  /**
   * The member dispatch read, or a fresh read when it did not. A fresh read
   * answers an erased account as no account, so a channel that reads the
   * member itself after a failed first read still sends nothing to one.
   */
  private async memberFor(
    memberRead: DispatchMemberRead,
    userObjectId: Types.ObjectId,
  ): Promise<DispatchMember | null> {
    if (memberRead.read) return memberRead.member;
    const member = await this.findDispatchMember(userObjectId);
    return member?.anonymized_at ? null : member;
  }

  private async runEmailChannel(
    input: NotificationDispatchInput,
    memberRead: DispatchMemberRead,
  ): Promise<NotificationDispatchResult> {
    try {
      return await this.dispatchEmail(input, memberRead);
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

  private async runActivityChannel(
    input: NotificationDispatchInput,
    memberRead: DispatchMemberRead,
  ): Promise<void> {
    try {
      await this.dispatchActivity(input, memberRead);
    } catch (err) {
      // Same contract as push: a ledger write must never roll back the money
      // transition that caused it. A missing Activity row is a missing list
      // entry; a thrown error here would be a failed withdrawal.
      this.logger.error(
        `In-app channel failed for event ${input.event}: ${
          err instanceof Error ? err.name : 'unknown error'
        }`,
      );
    }
  }

  /**
   * The in-app channel: the row the member's Activity screen reads.
   *
   * Keeps only the gates that are about IDENTITY — an unknown event has no copy,
   * a missing occurrence id has no idempotency fence, a non-ObjectId subject has
   * no owner. It deliberately drops every gate that is about CONSENT
   * (`email_verified`, `email_enabled`, `push_enabled`, the rollout allowlist),
   * because nothing is sent and there is nobody to consent to.
   *
   * Written `sent` on insert rather than `claimed`: with no provider to call,
   * the row IS the delivery, and leaving it `claimed` would invent a pending
   * state that nothing will ever resolve.
   */
  private async dispatchActivity(
    input: NotificationDispatchInput,
    memberRead: DispatchMemberRead,
  ): Promise<void> {
    const definition = NOTIFICATION_EVENT_CATALOG[input.event];
    if (!definition) return;
    // #5726 slice 5.6: an event that is not on the Activity screen (the
    // welcome) writes no row. Absent means it has one.
    if (definition.inApp === false) return;

    const occurrenceId = input.occurrenceId?.trim() ?? '';
    if (!occurrenceId) return;

    const userId = String(input.userId ?? '').trim();
    if (!EXACT_OBJECT_ID_HEX.test(userId)) return;

    // #5862 review round 2, R2-L3: the first read failed, so read again
    // before writing. An erased account gets no row, which nothing would
    // purge later.
    if (
      !memberRead.read &&
      (await this.erasedOnSecondRead(input, new Types.ObjectId(userId)))
    ) {
      return;
    }

    try {
      await this.deliveryModel.create({
        user_id: new Types.ObjectId(userId),
        event_key: input.event,
        channel: NOTIFICATION_ACTIVITY_CHANNEL,
        idempotency_key: `${input.event}:${NOTIFICATION_ACTIVITY_CHANNEL}:${occurrenceId}`,
        status: 'sent',
        sent_at: new Date(),
        // Stored so the list can re-render this sentence later, in whatever
        // language the member is reading then. Mongoose strips anything the
        // subdocument does not declare.
        vars: input.vars ?? {},
      });
    } catch (err) {
      // A retried occurrence loses the insert. The member already has the row.
      if (isDuplicateKeyError(err)) return;
      throw err;
    }
  }

  /**
   * The in-app channel's own read of the member, made only when the first
   * read failed. True only when the read finds the account erased. Never
   * throws: a second failure answers false and the row is written, so a read
   * error never drops a live member's record.
   */
  private async erasedOnSecondRead(
    input: NotificationDispatchInput,
    userObjectId: Types.ObjectId,
  ): Promise<boolean> {
    try {
      const member = await this.findDispatchMember(userObjectId);
      if (!member?.anonymized_at) return false;
      this.logger.log(
        `In-app row for ${input.event} not written: the account is erased (userRef=${memberLogRef(input.userId)})`,
      );
      return true;
    } catch (err) {
      this.logger.error(
        `Member read failed again for event ${input.event}; the in-app row is written: ${
          err instanceof Error ? err.name : 'unknown error'
        }`,
      );
      return false;
    }
  }

  private async runPushChannel(
    input: NotificationDispatchInput,
    memberRead: DispatchMemberRead,
  ): Promise<void> {
    try {
      await this.dispatchPush(input, memberRead);
    } catch (err) {
      this.logger.error(
        `Push channel failed for event ${input.event}: ${
          err instanceof Error ? err.name : 'unknown error'
        }`,
      );
    }
  }

  /**
   * The push channel.
   *
   * Every gate below must pass, in this order. Catalog entries may opt in, but
   * omitted rollout allowlists still keep every transactional push dark.
   *
   * Fails closed at every gate: an unknown event, a missing occurrence id, a
   * missing preference row, an opted-out member, the kill switch, a missing
   * secret, or zero devices all resolve to "send nothing". There is no branch
   * that sends anyway.
   */
  private async dispatchPush(
    input: NotificationDispatchInput,
    memberRead: DispatchMemberRead,
  ): Promise<void> {
    if (!this.pushDispatcher) return;

    const definition = NOTIFICATION_EVENT_CATALOG[input.event];
    if (!definition?.channels.includes('push')) return;
    // A push opens the page its Activity row opens, so an event with no row
    // has nowhere to send the tap and no push (the welcome, #5726 slice 5.6,
    // lists none anyway). Refused here rather than sent with a guessed path.
    const activityEvent = input.event;
    if (!isNotificationActivityEventKey(activityEvent)) return;
    // #5813: the skips counted below are consent, rollout, kill-switch and
    // repeat decisions. A push with no occurrence id or a malformed member id
    // is a malformed call, not a skip, and counts nothing; neither does a
    // push to a member with no registered device, which writes a `failed`
    // ledger row the ledger already counts.
    if (!isPushEnabled()) {
      this.noteSkip(input.event, 'push', 'channel_off');
      return;
    }

    const occurrenceId = input.occurrenceId?.trim() ?? '';
    // No occurrence identity means no idempotency fence and no retry dedupe, so
    // a replay could push twice. Refuse, exactly as the email path does.
    if (!occurrenceId) return;

    const userId = String(input.userId ?? '').trim();
    if (!EXACT_OBJECT_ID_HEX.test(userId)) return;
    const userObjectId = new Types.ObjectId(userId);

    if (!definition.alwaysSend) {
      const preference = (await this.preferenceModel
        .findOne({ user_id: userObjectId })
        .lean()) as { push_enabled?: boolean } | null;
      // Absence of a preference row is absence of consent.
      if (preference?.push_enabled !== true) {
        this.noteSkip(input.event, 'push', 'opted_out');
        return;
      }
    }

    const rolloutUser = await this.memberFor(memberRead, userObjectId);
    if (!rolloutUser) {
      this.noteSkip(input.event, 'push', 'unknown_user');
      return;
    }
    if (!isPushRolloutAllowed({ userId, market: rolloutUser.market })) {
      this.noteSkip(input.event, 'push', 'not_in_rollout');
      return;
    }

    const idempotencyKey = `${input.event}:push:${occurrenceId}`;
    try {
      await this.deliveryModel.create({
        user_id: userObjectId,
        event_key: input.event,
        channel: 'push',
        idempotency_key: idempotencyKey,
        status: 'claimed',
      });
    } catch (err) {
      // Claimed by a concurrent pass, or already sent. Either way this
      // occurrence has been handled; the retry outbox owns any replay.
      if (isDuplicateKeyError(err)) {
        this.noteSkip(input.event, 'push', 'duplicate');
        return;
      }
      throw err;
    }

    const summary = await this.pushDispatcher.dispatchToUser({
      userId,
      // The channel-scoped claim key doubles as the retry dedupe key, so a retry
      // row is keyed to the same occurrence the claim fenced.
      dedupeKey: idempotencyKey,
      // Rendered per DEVICE locale by the dispatcher. `renderNotificationCopy`
      // is the single source of copy for both channels; nothing here writes or
      // translates a string.
      //
      // `path` is where a tap lands. It comes from the same contracts mapping
      // the Activity row uses, so the push and the row for one occurrence open
      // the same page, and a new event cannot get one without the other.
      payload: (locale) => ({
        ...renderNotificationCopy(input.event, input.vars ?? {}, locale).push,
        path: resolveNotificationActivityPath(activityEvent),
      }),
    });

    // The claim is never released, matching email: a duplicate money push is
    // worse than a missing one. Transient per-device failures are already queued
    // in `push_outbox`, which carries its own attempt counter.
    await this.deliveryModel.updateOne(
      { idempotency_key: idempotencyKey },
      {
        $set:
          summary.sent > 0
            ? { status: 'sent', sent_at: new Date() }
            : { status: 'failed' },
      },
    );

    if (summary.sent === 0 && summary.attempted > 0) {
      this.logger.warn(
        `Push delivered to no device for event ${input.event} (attempted=${summary.attempted}, retried=${summary.retried}, pruned=${summary.pruned}).`,
      );
    }
  }

  private async runLineChannel(
    input: NotificationDispatchInput,
    memberRead: DispatchMemberRead,
  ): Promise<void> {
    try {
      await this.dispatchLine(input, memberRead);
    } catch (err) {
      this.logger.error(
        `LINE channel failed for event ${input.event}: ${
          err instanceof Error ? err.name : 'unknown error'
        }`,
      );
    }
  }

  /**
   * The LINE channel: one Messaging API Push of the event's copy, as plain text.
   *
   * Transactional only. This is reached solely from `dispatch`, whose input is
   * a catalog event; campaigns fan out through their own drain and cannot reach
   * the LINE transport (policy forbids LINE promo, broadcast and multicast).
   *
   * Every gate fails closed, in this order: the event lists `line` and is in a
   * transactional category, `LINE_NOTIFY_ENABLED` is on with a token, an
   * occurrence id and a valid member id exist, the member has
   * `line_enabled: true`, and a linked `id_line`. `alwaysSend` does NOT bypass
   * the opt-in here: it guarantees the email, and LINE is an extra channel the
   * member has to choose.
   *
   * At most once per occurrence, like email and push: the claim is taken before
   * the provider call and never released.
   */
  private async dispatchLine(
    input: NotificationDispatchInput,
    memberRead: DispatchMemberRead,
  ): Promise<void> {
    if (!this.lineNotify) return;

    const definition = NOTIFICATION_EVENT_CATALOG[input.event];
    if (!definition?.channels.includes('line')) return;
    if (!LINE_TRANSACTIONAL_CATEGORIES.has(definition.category)) return;
    // #5813: counted below: the kill switch or a missing token, consent, no
    // linked LINE account and a repeat. A call with no occurrence id or a
    // malformed member id is a malformed call, not a skip, and counts nothing.
    if (!isLineNotifyAvailable()) {
      this.noteSkip(input.event, 'line', 'channel_off');
      return;
    }

    const occurrenceId = input.occurrenceId?.trim() ?? '';
    if (!occurrenceId) return;

    const userId = String(input.userId ?? '').trim();
    if (!EXACT_OBJECT_ID_HEX.test(userId)) return;
    const userObjectId = new Types.ObjectId(userId);

    const preference = (await this.preferenceModel
      .findOne({ user_id: userObjectId })
      .lean()) as { line_enabled?: boolean } | null;
    if (preference?.line_enabled !== true) {
      this.noteSkip(input.event, 'line', 'opted_out');
      return;
    }

    const user = await this.memberFor(memberRead, userObjectId);
    const lineUserId = String(user?.id_line ?? '').trim();
    if (!lineUserId) {
      this.noteSkip(
        input.event,
        'line',
        user ? 'no_line_account' : 'unknown_user',
      );
      return;
    }

    const idempotencyKey = `${input.event}:line:${occurrenceId}`;
    try {
      await this.deliveryModel.create({
        user_id: userObjectId,
        event_key: input.event,
        channel: 'line',
        idempotency_key: idempotencyKey,
        status: 'claimed',
      });
    } catch (err) {
      if (isDuplicateKeyError(err)) {
        this.noteSkip(input.event, 'line', 'duplicate');
        return;
      }
      throw err;
    }

    // Same copy as the email, in the member's language, without the email's
    // sign-off (which is about email notifications).
    const rendered = renderNotificationCopy(
      input.event,
      input.vars ?? {},
      normalizeUserLocale(user?.locale),
    );
    const text = `${rendered.subject}\n\n${rendered.lines.join('\n')}`;
    const sent = await this.lineNotify.pushText(lineUserId, text);

    await this.deliveryModel.updateOne(
      { idempotency_key: idempotencyKey },
      {
        $set: sent
          ? { status: 'sent', sent_at: new Date() }
          : { status: 'failed' },
      },
    );
  }

  private async dispatchEmail(
    input: NotificationDispatchInput,
    memberRead: DispatchMemberRead,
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
      this.noteSkip(input.event, 'email', 'unknown_user');
      return { status: 'skipped_unknown_user' };
    }
    const userObjectId = new Types.ObjectId(userId);

    const user = await this.memberFor(memberRead, userObjectId);
    if (!user) {
      this.noteSkip(input.event, 'email', 'unknown_user');
      return { status: 'skipped_unknown_user' };
    }

    // The channel rule is shared with the payout-details expiry job (#3473).
    const recipient = verifiedEmailRecipient(user);
    if (recipient === null) {
      this.noteSkip(input.event, 'email', 'no_verified_email');
      return { status: 'skipped_no_verified_email' };
    }

    if (!definition.alwaysSend) {
      const preference = (await this.preferenceModel
        .findOne({ user_id: userObjectId })
        .lean()) as { email_enabled?: boolean } | null;
      if (preference?.email_enabled !== true) {
        this.noteSkip(input.event, 'email', 'opted_out');
        return { status: 'skipped_opted_out' };
      }
    }

    const idempotencyKey = `${input.event}:email:${occurrenceId}`;

    // #5724 slice 3.2: after consent, so only an email we would otherwise
    // have sent is recorded as skipped. `alwaysSend` does not bypass it: a
    // hard-bounced address cannot receive the email, and a complaint means
    // the member asked us to stop. EMAIL_UNDELIVERABLE_SKIP_ENABLED=0 stops
    // marks already written from applying, without a deploy (review round 1,
    // L1); the marks stay on the documents.
    const undeliverable = undeliverableSkipEnabled()
      ? activeUndeliverableMark(user)
      : null;
    if (undeliverable) {
      // #5813: counted beside the ledger skip row below, which keeps one row
      // per occurrence; the counter takes each decision.
      this.noteSkip(input.event, 'email', 'undeliverable');
      await this.recordUndeliverableSkip(
        input,
        userObjectId,
        idempotencyKey,
        undeliverable.reason,
      );
      return { status: 'skipped_undeliverable' };
    }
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
        this.noteSkip(input.event, 'email', 'duplicate');
        return { status: 'skipped_duplicate' };
      }
      throw err;
    }

    // Legacy user documents predate `User.locale` and carry no value, so the
    // stored field is never trusted raw: `normalizeUserLocale` maps absent or
    // unrecognised values to English rather than rendering a blank language.
    const locale = normalizeUserLocale(user.locale);
    const rendered = renderNotificationCopy(
      input.event,
      input.vars ?? {},
      locale,
    );
    let providerMessageId: string;
    try {
      // Rendered after the ledger claim and inside this try: a render failure
      // resolves to `failed` (claim retained) like any transport failure, so
      // the never-throws / fails-closed / at-most-once invariants hold.
      const html = await this.branded.renderNotification({
        subject: rendered.subject,
        lines: rendered.lines,
        category: definition.category,
        // The locale the copy actually rendered in, not the one requested: an
        // untranslated key falls back to English, and the template chrome must
        // follow the body rather than contradict it.
        locale: rendered.locale,
        // The event's own fine print, when it has one (the welcome, which is
        // sent whether or not email notifications are on). Absent keeps the
        // shared opt-out line.
        finePrint: rendered.finePrint,
      });
      ({ providerMessageId } = await this.emailService.sendEmail({
        to: recipient,
        subject: rendered.subject,
        html,
        text: rendered.text,
        tags: { event: input.event, category: definition.category },
        // #5722 slice 1.3: the transport's retries carry one Resend
        // idempotency key, derived from this occurrence's claim.
        idempotencyKey,
      }));
    } catch (error) {
      // The claim stays: re-sending a money notification is worse than losing
      // one. `failed` rows are the operational signal for a manual replay, and
      // `provider_error_kind` says what kind of failure it was (#5722 slice
      // 1.3): the transport has already retried what was worth retrying.
      // `network` and `provider_error` may still have been delivered; see
      // `EmailProviderErrorKind` before replaying one.
      const kind = emailFailureKind(error);
      await this.deliveryModel.updateOne(
        { idempotency_key: idempotencyKey },
        { $set: { status: 'failed', provider_error_kind: kind } },
      );
      this.logger.error(
        `Notification transport rejected event ${input.event} (${kind}).`,
      );
      return { status: 'failed' };
    }

    // Resend took the email. Recorded outside the send's try (#5722 review
    // round 1): a failed write here must not become a `failed` row, the
    // manual-replay signal, which would email the member twice. The row stays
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
        `Notification sent but not recorded for event ${input.event}: ${
          error instanceof Error ? error.name : 'unknown error'
        }; the row stays claimed.`,
      );
    }
    return { status: 'sent' };
  }

  /**
   * #5724 slice 3.2: records that a member email was not sent because the
   * address is marked undeliverable. The row's key is the occurrence's key
   * plus `:undeliverable`, so the occurrence's own claim stays free: once the
   * mark is cleared, a retry of the same occurrence still sends. A second skip
   * of the same occurrence finds the row already there and writes nothing.
   *
   * Never throws: the caller resolves `skipped_undeliverable` either way, and
   * a `failed` status would read as the manual-replay signal. A failed write
   * logs the event key and the error name, never an address.
   */
  private async recordUndeliverableSkip(
    input: NotificationDispatchInput,
    userObjectId: Types.ObjectId,
    idempotencyKey: string,
    reason: EmailUndeliverableReason,
  ): Promise<void> {
    try {
      await this.deliveryModel.create({
        user_id: userObjectId,
        event_key: input.event,
        channel: 'email',
        idempotency_key: `${idempotencyKey}:undeliverable`,
        status: 'skipped',
        skip_reason: 'undeliverable',
        undeliverable_reason: reason,
      });
    } catch (error) {
      if (isDuplicateKeyError(error)) return;
      this.logger.error(
        `Notification skipped for event ${input.event} (undeliverable address) but not recorded: ${
          error instanceof Error ? error.name : 'unknown error'
        }.`,
      );
    }
  }
}
