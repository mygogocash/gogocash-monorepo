import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import { memberLogRef } from 'src/common/member-log-ref';
import { User } from 'src/user/schemas/user.schema';
import { NotificationService } from './notification.service';
import { isWelcomeEmailEnabled } from './welcome-email-enabled';

/**
 * How recently an account must have been made for its first language sync to
 * count as "a new member signing in" (see {@link WelcomeEmailService.sendToFreshMember}).
 * Generous on purpose: the app syncs within seconds of sign-in, but a member
 * who signs up on a bad connection syncs when it comes back. Short enough that
 * no existing member is ever inside it.
 */
export const WELCOME_FRESH_ACCOUNT_WINDOW_MS = 30 * 60_000;

/** An id dated this far past now is clock skew between servers, not a new account. */
const FUTURE_SKEW_MS = 60_000;

const EXACT_OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;

/**
 * Whether the account was made within the window, from the creation time every
 * ObjectId carries. No read and no schema field: the id is the one fact that
 * exists for every account, and it cannot be edited.
 */
function isFreshAccountId(userId: string, now: Date): boolean {
  if (!EXACT_OBJECT_ID_HEX.test(userId)) return false;
  const ageMs =
    now.getTime() - new Types.ObjectId(userId).getTimestamp().getTime();
  return ageMs >= -FUTURE_SKEW_MS && ageMs <= WELCOME_FRESH_ACCOUNT_WINDOW_MS;
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : 'unknown error';
}

/**
 * The welcome email (#5726 slice 5.6): one per account, sent after the member's
 * email is verified, with nothing promotional in it. Behind
 * `WELCOME_EMAIL_ENABLED` (off by default; the founder switches it on).
 *
 * It sends through `NotificationService.dispatch` and no other way, for three
 * reasons that each matter:
 * - the delivery ledger is what makes it ONCE: the claim key is
 *   `account.welcome:email:<account id>`, unique across the collection, so a
 *   second ask, a retry or two racing requests all lose the insert;
 * - Resend's bounces and complaints are matched to the ledger by message id,
 *   so a welcome sent any other way would never mark a bad address
 *   undeliverable;
 * - the erased-account, undeliverable-address and verified-email gates live
 *   there.
 *
 * Two moments call it, and only these two (the others are not covered, see the
 * PR): the email link, where the code just proved the address, and the first
 * language sync of an account made minutes ago, because the app tells the
 * server its language only through `PATCH /user/locale` after sign-in, and a
 * registration carries none. Welcoming at the registration itself would send
 * every new Thai or Vietnamese member an English email.
 *
 * Every method never throws and answers nothing: a mailer problem must not
 * fail a sign-in, a language change or an email link, so each caller starts it
 * and moves on. Nothing here logs an address or an account id.
 */
@Injectable()
export class WelcomeEmailService {
  private readonly logger = new Logger(WelcomeEmailService.name);

  constructor(
    @InjectModel(User.name) private readonly userModel: Model<User>,
    private readonly notifications: NotificationService,
  ) {}

  /**
   * The member's email was just proven by a code (`POST /auth/link/email-password`
   * newly verified it). The caller decides that it is a first verification;
   * the account may be any age.
   */
  async sendAfterEmailVerified(userId: string): Promise<void> {
    if (!isWelcomeEmailEnabled()) return;
    await this.dispatch(userId);
  }

  /**
   * `PATCH /user/locale` for an account made within
   * {@link WELCOME_FRESH_ACCOUNT_WINDOW_MS} whose email is already verified
   * (a Google, Apple or LINE registration that proved it). The member's
   * language is on the account by now, so the email arrives in it.
   *
   * Every member syncs their language at every sign-in, so the age test is
   * what keeps an existing member from a "welcome" the day the switch goes on.
   * It runs before any read, and an unverified account is not dispatched for at
   * all: a skipped dispatch is counted per event, and a member who has no email
   * yet is not a missed welcome.
   */
  async sendToFreshMember(
    userId: string,
    now: Date = new Date(),
  ): Promise<void> {
    if (!isWelcomeEmailEnabled()) return;
    const id = String(userId ?? '').trim();
    if (!isFreshAccountId(id, now)) return;
    try {
      const member = (await this.userModel
        .findById(id)
        .select({ email_verified: 1 })
        .lean()) as { email_verified?: boolean | null } | null;
      if (member?.email_verified !== true) return;
    } catch (error) {
      this.logger.error(
        `Welcome email not sent: the member read failed (${errorName(error)}) userRef=${memberLogRef(id)}`,
      );
      return;
    }
    await this.dispatch(id);
  }

  private async dispatch(userId: string): Promise<void> {
    const id = String(userId ?? '').trim();
    try {
      await this.notifications.dispatch({
        userId: id,
        event: 'account.welcome',
        // The account's own id: the ledger key is event:channel:occurrence and
        // is unique across every member, so a constant would welcome only the
        // first account ever.
        occurrenceId: id,
        vars: {},
      });
    } catch (error) {
      this.logger.error(
        `Welcome email dispatch failed (${errorName(error)}) userRef=${memberLogRef(id)}`,
      );
    }
  }
}
