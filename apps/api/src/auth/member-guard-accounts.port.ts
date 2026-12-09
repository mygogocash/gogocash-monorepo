/**
 * MemberGuardAccountsPort: the four member account reads `FirebaseAuthGuard`
 * (`auth/firebase-auth.guard.ts`) makes on a signed-in request, behind the
 * data-access layer (#6399 Part 10):
 * - `readSessionState`: the session state of a backend access token's
 *   subject (`resolveSessionVersion`, also reached by
 *   `OptionalFirebaseAuthGuard` through `liveSessionVersion`);
 * - `readMergedLoginHop`: one hop of a closed (merged) account's chain to
 *   the kept account (the `forwardMergedLogin` loader);
 * - `findLoginByUid`: the account a Firebase login's uid names, as its main
 *   login or as its linked social login;
 * - `findLoginByVerifiedEmail`: the verified-email fallback, asked only when
 *   no account holds the uid.
 * `MongoMemberGuardAccountsAdapter` is the MongoDB side, and every adapter
 * runs `member-guard-accounts.port.contract.ts`.
 *
 * Every read is raw: it answers the projected fields as stored, with no
 * schema default or cast. A `disabled` stored as text stays text, a
 * `session_version` stored as text stays text, and a `merged_into_user_id`
 * stored as text stays text, so the guard's own checks (`=== true`,
 * `readSessionVersion`, `readMergedPointer`) decide on the stored value. A
 * field the row lacks stays absent, a stored null stays null, and no field
 * outside the projection comes back. The guard decides everything on what it
 * reads; nothing here does.
 *
 * Every call reads the store: nothing is kept between calls. The guard
 * keeps its own caches.
 *
 * Ids: the store reads `subject` and `id` as ids. A text that is not an id's
 * text rejects with Mongoose's `CastError` before anything is sent, and the
 * guard refuses it as it refuses a failed read.
 *
 * Failures: a store failure rejects with the store's own error, unchanged.
 * No read answers null for a store that is down, so the guard keeps refusing
 * the request (and never caches a refusal for a failed session read). No
 * method logs.
 */

import type { Types } from 'mongoose';

/** `readSessionState`'s fields, as stored. */
export type MemberSessionStateRow = Readonly<{
  _id: Types.ObjectId;
  disabled?: unknown;
  session_version?: unknown;
  merged_into_user_id?: unknown;
}>;

/** One hop to a kept account: the fields the guard checks on it, as stored. */
export type MemberMergedLoginHopRow = {
  _id: unknown;
  merged_into_user_id?: unknown;
  disabled?: unknown;
  anonymized_at?: unknown;
  sessions_revoked_at?: unknown;
  verified_phone_e164?: unknown;
  id_firebase?: unknown;
  id_password?: unknown;
  id_google?: unknown;
  id_facebook?: unknown;
  provider?: unknown;
  retired_password_uids?: unknown;
};

/** The account a Firebase login reaches: the guard's login fields, as stored. */
export type MemberLoginRow = {
  _id: Types.ObjectId;
  id_firebase?: unknown;
  id_google?: unknown;
  id_facebook?: unknown;
  id_password?: unknown;
  retired_password_uids?: unknown;
  disabled?: unknown;
  sessions_revoked_at?: unknown;
  verified_phone_e164?: unknown;
  provider?: unknown;
  merged_into_user_id?: unknown;
};

/** The field that holds a linked Google or Facebook login. */
export type MemberLinkedSocialField = 'id_google' | 'id_facebook';

export abstract class MemberGuardAccountsPort {
  /**
   * The account `subject` names (a backend access token's subject): its
   * `_id`, `disabled`, `session_version` and `merged_into_user_id`, as
   * stored, or null when no account has that id.
   */
  abstract readSessionState(
    subject: string,
  ): Promise<MemberSessionStateRow | null>;

  /**
   * The account `id` names (the next hop of a merge chain): its `_id` and the
   * eleven fields a kept account is checked on, as stored, or null when no
   * account has that id.
   */
  abstract readMergedLoginHop(
    id: Types.ObjectId,
  ): Promise<MemberMergedLoginHopRow | null>;

  /**
   * The first account whose `id_firebase` is `uid` or, when
   * `linkedSocialField` is given, whose `linkedSocialField` is `uid`; or
   * null. Exact matches only: no other login field and no case folding.
   */
  abstract findLoginByUid(
    uid: unknown,
    linkedSocialField: MemberLinkedSocialField | null,
  ): Promise<MemberLoginRow | null>;

  /**
   * The first account that stores `email` exactly and `email_verified: true`;
   * or null. An account whose address nobody proved is never answered.
   */
  abstract findLoginByVerifiedEmail(
    email: unknown,
  ): Promise<MemberLoginRow | null>;
}
