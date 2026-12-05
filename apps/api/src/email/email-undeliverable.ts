import { createHash } from 'node:crypto';
import type { Model, Types } from 'mongoose';

import type { User } from '../user/schemas/user.schema';

/**
 * Undeliverable addresses (#5724 slice 3.2).
 *
 * A hard bounce (Resend bounce type `Permanent`) or a complaint on a member
 * email marks the member's address undeliverable on the `users` document:
 * `email_undeliverable_at` (the first time), `email_undeliverable_reason` and
 * `email_undeliverable_fingerprint`, the address it names. While the member
 * still has that address, member notices to it resolve
 * `skipped_undeliverable` with no provider call (`NotificationService`).
 *
 * The mark is per address, not per member. The fingerprint is compared with
 * the address the member has at send time, so once the address changes, by
 * any path (the member's own change, an admin contact save, a sign-in that
 * fills it), notices send again. A correct code to the address proves it
 * receives mail and lifts the mark, in two places:
 * - POST /auth/email/verify-otp clears a mark on the address the account
 *   holds now ({@link clearEmailUndeliverable});
 * - the three writers that store a code-proven address, the email change
 *   (`UserService.replaceVerifiedEmail`), the email link
 *   (`UserService.claimVerifiedEmail`) and the admin's withdraw-page contact
 *   save (`UserContactOtpService.updateWithdrawUser`, a code the member
 *   relays), lift any mark in the same write ({@link UNDELIVERABLE_MARK_UNSET}).
 *   Their code runs before the address is on the account, so the verify-otp
 *   clear cannot find it: without this, changing back to an address that
 *   bounced before would keep its old mark (#5724 review round 1, M1; round
 *   2, F1). The contact save also drops the mark when it clears the email.
 * `email_undeliverable_cleared_at` then keeps a late event about an email sent
 * before that proof from marking it again.
 *
 * Only an address stored trimmed and lower-cased is marked, and a mark applies
 * only while the stored address is in that form ({@link isMarkableAddress}).
 * The verify-otp clear finds the account by the stored address as typed or
 * lower-cased, and the app sends it lower-cased, so a stored address with
 * capitals could otherwise be marked but never cleared by the member's code
 * (#5724 review round 2, F2). Such an address fails open: notices to it send,
 * as before this slice.
 *
 * `EMAIL_UNDELIVERABLE_SKIP_ENABLED=0` stops marks already written from
 * holding notices back, without a deploy ({@link undeliverableSkipEnabled}).
 *
 * Nothing here logs, stores or returns an address. The fingerprint is a
 * sha256 of the trimmed, lower-cased address, kept on the same document as
 * the address itself, never exported, and removed with it on erasure.
 */

export const EMAIL_UNDELIVERABLE_REASONS = [
  'hard_bounce',
  'complaint',
] as const;
export type EmailUndeliverableReason =
  (typeof EMAIL_UNDELIVERABLE_REASONS)[number];

/** One address, whatever its case or surrounding spaces; null when blank. */
export function emailAddressFingerprint(address: unknown): string | null {
  if (typeof address !== 'string') return null;
  const normalized = address.trim().toLowerCase();
  if (!normalized) return null;
  return createHash('sha256').update(normalized).digest('hex');
}

/**
 * Why a Resend event makes the address undeliverable, or null when it does
 * not. Only a `Permanent` bounce (any sub-type, including Resend's own
 * suppression list) and a complaint count; a `Transient` or `Undetermined`
 * bounce, a delay, a failed or a suppressed send do not.
 */
export function undeliverableReasonOf(event: {
  type: string;
  bounceType?: string;
  /** Not read: every `Permanent` sub-type counts. */
  bounceSubType?: string;
}): EmailUndeliverableReason | null {
  if (event.type === 'email.complained') return 'complaint';
  if (
    event.type === 'email.bounced' &&
    event.bounceType?.trim().toLowerCase() === 'permanent'
  ) {
    return 'hard_bounce';
  }
  return null;
}

/**
 * Whether a stored address can carry a mark: a string already trimmed and
 * lower-cased, the form every code clear can find through the `email` index.
 */
function isMarkableAddress(address: unknown): address is string {
  return (
    typeof address === 'string' &&
    address !== '' &&
    address === address.trim().toLowerCase()
  );
}

type MarkedUser = {
  email?: unknown;
  email_undeliverable_at?: unknown;
  email_undeliverable_reason?: unknown;
  email_undeliverable_fingerprint?: unknown;
};

/**
 * The mark that applies to the member now: set, and naming the address the
 * member has. A mark for an address the member no longer has is ignored, and
 * so is one on a stored address with capitals or spaces, which the member's
 * code could not clear (#5724 review round 2, F2).
 */
export function activeUndeliverableMark(
  user: MarkedUser | null | undefined,
): { at: Date; reason: EmailUndeliverableReason } | null {
  if (!user || !(user.email_undeliverable_at instanceof Date)) return null;
  if (!isMarkableAddress(user.email)) return null;
  const current = emailAddressFingerprint(user.email);
  if (!current || current !== user.email_undeliverable_fingerprint) {
    return null;
  }
  const reason = EMAIL_UNDELIVERABLE_REASONS.includes(
    user.email_undeliverable_reason as EmailUndeliverableReason,
  )
    ? (user.email_undeliverable_reason as EmailUndeliverableReason)
    : 'hard_bounce';
  return { at: user.email_undeliverable_at, reason };
}

/**
 * The brake for marks already written (#5724 review round 1, L1). Fail-open:
 * only `0` (surrounding spaces ignored) turns the skip off, so notices send to
 * marked addresses again; the marks stay on the documents. Unset and every
 * other value keep the skip on. Read on every send, never at module load.
 * Turning `RESEND_WEBHOOK_ENABLED` off is the other half: it stops new marks.
 */
const EMAIL_UNDELIVERABLE_SKIP_ENABLED_ENV = 'EMAIL_UNDELIVERABLE_SKIP_ENABLED';

export function undeliverableSkipEnabled(
  env: NodeJS.Dict<string> = process.env,
): boolean {
  return env[EMAIL_UNDELIVERABLE_SKIP_ENABLED_ENV]?.trim() !== '0';
}

/**
 * The `$unset` that lifts a mark. Used with `$set:
 * { email_undeliverable_cleared_at: <the proof time> }` by every write that
 * rests on a correct code to the address.
 */
export const UNDELIVERABLE_MARK_UNSET = Object.freeze({
  email_undeliverable_at: '',
  email_undeliverable_reason: '',
  email_undeliverable_fingerprint: '',
} as const);

/**
 * One mark to write (#6400 Part 25b): the address `markEmailUndeliverable`
 * read and checked, its fingerprint, and the event's reason, time and send
 * time. The store writes it in one compare-and-set
 * (`ResendWebhookPort.markMemberAddressUndeliverable`).
 */
export type UndeliverableAddressMark = {
  readonly userId: Types.ObjectId;
  /** The address just read: the write applies only while the member has it. */
  readonly email: string;
  /** `emailAddressFingerprint(email)`. */
  readonly fingerprint: string;
  readonly reason: EmailUndeliverableReason;
  /** The event's time. The caller's, never the store's clock. */
  readonly at: Date;
  /** When the email the event is about was sent; null when the row has none. */
  readonly sentAt: Date | null;
};

export type MarkUndeliverableOutcome =
  | 'marked'
  | 'unchanged'
  | 'not_current_address'
  /** The stored address has capitals or spaces (#5724 review round 2, F2). */
  | 'not_normalized';

/**
 * What the mark reads and writes (#6400 Part 25b): the two methods of
 * `ResendWebhookPort`, so this decision stays the same on every store.
 */
type UndeliverableMarkStore = {
  findMemberAddress(
    userId: Types.ObjectId,
  ): Promise<{ email?: unknown } | null>;
  markMemberAddressUndeliverable(
    mark: UndeliverableAddressMark,
  ): Promise<'marked' | 'unchanged'>;
};

/**
 * Marks the member's address, when the event is about the address the member
 * has now (its recipient's fingerprint matches) and that address is stored
 * trimmed and lower-cased ({@link isMarkableAddress}). One compare-and-set
 * (`ResendWebhookPort.markMemberAddressUndeliverable`):
 * - `email` is the address just read, so a change that lands meanwhile wins;
 * - an address already marked keeps its first time and reason;
 * - an address cleared at or after the email was sent is not marked again
 *   (a row with no send time can mark only an address never cleared).
 */
export async function markEmailUndeliverable(
  store: UndeliverableMarkStore,
  input: {
    userId: Types.ObjectId;
    reason: EmailUndeliverableReason;
    at: Date;
    sentAt: Date | null;
    recipientFingerprint: string | undefined;
  },
): Promise<MarkUndeliverableOutcome> {
  const user = await store.findMemberAddress(input.userId);
  const email = typeof user?.email === 'string' ? user.email : null;
  const fingerprint = emailAddressFingerprint(email);
  if (
    !fingerprint ||
    !input.recipientFingerprint ||
    fingerprint !== input.recipientFingerprint
  ) {
    return 'not_current_address';
  }
  // #5724 review round 2, F2: a mark the member's code cannot clear is never
  // written; the address fails open.
  if (!isMarkableAddress(email)) return 'not_normalized';
  return store.markMemberAddressUndeliverable({
    userId: input.userId,
    email,
    fingerprint,
    reason: input.reason,
    at: input.at,
    sentAt: input.sentAt,
  });
}

/**
 * Clears the mark on one address: a correct code to it proves it receives
 * mail. Found through the `email` index (the address as typed and
 * lower-cased) and the fingerprint, so only a mark naming that address is
 * touched. A mark is only ever on an address stored lower-cased
 * ({@link isMarkableAddress}), so the lower-cased spelling always finds it,
 * whatever case the member types. Returns how many were cleared.
 *
 * It finds only an account that holds the address now. A code that comes
 * before the address is stored (an email change, a link or the admin's
 * contact save) is covered by the writer that stores it, which lifts the mark
 * itself.
 */
export async function clearEmailUndeliverable(
  users: Model<User>,
  address: string,
  now: Date,
): Promise<number> {
  const fingerprint = emailAddressFingerprint(address);
  if (!fingerprint) return 0;
  const typed = address.trim();
  const result = await users.updateMany(
    {
      email: { $in: [...new Set([typed, typed.toLowerCase()])] },
      email_undeliverable_fingerprint: fingerprint,
    },
    {
      $set: { email_undeliverable_cleared_at: now },
      $unset: { ...UNDELIVERABLE_MARK_UNSET },
    },
  );
  return result.modifiedCount;
}
