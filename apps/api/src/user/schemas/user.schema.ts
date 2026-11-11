import {
  DEFAULT_USER_LOCALE,
  USER_LOCALES,
  type UserLocale,
} from '@gogocash/contracts';
import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Schema as MongooseSchema, Types } from 'mongoose';

import {
  EMAIL_UNDELIVERABLE_REASONS,
  type EmailUndeliverableReason,
} from '../../email/email-undeliverable';

export type UserDocument = HydratedDocument<User>;

export class ConsentData {
  @Prop({ required: false })
  marketing_communications: boolean;

  @Prop({ required: false })
  analytics: boolean;

  @Prop({ required: false })
  b2b_aggregated_insights: boolean;

  @Prop({ required: false })
  ai_credit_scoring: boolean;
}
@Schema({ timestamps: true })
export class User {
  // P1-TX: monotonic counter bumped inside the withdraw transaction. It exists
  // only to create write contention on this doc so two concurrent withdrawals
  // for the same user serialize (the loser hits a WriteConflict + retries +
  // re-checks the balance) — closing the balance-read/insert TOCTOU.
  @Prop({ type: Number, required: false, default: 0 })
  withdraw_lock_seq: number;

  // Serializes quest award-cap checks for one beneficiary. The counter has no
  // business meaning; incrementing it inside the award transaction turns
  // concurrent count-and-award attempts into a MongoDB write conflict/retry.
  @Prop({ type: Number, required: false, default: 0 })
  quest_task_award_lock_seq: number;

  // #1880 — the customer half of the admin `session_version` mechanism
  // (user-admin.schema.ts). Minted into both the access and refresh token and
  // compared on every authenticated request, so incrementing it revokes every
  // session for this account. Without it a stolen 30-day refresh token could
  // not be revoked by any means short of disabling the whole account.
  //
  // Absent on every row predating this field, which normalizes to 0 — the same
  // value legacy tokens carry — so shipping this signs nobody out.
  @Prop({ type: Number, required: false, default: 0 })
  session_version: number;

  // SEC-7 — when this account last signed out everywhere. Written in the same
  // atomic update as the `session_version` bump. Firebase ID tokens carry no
  // session_version, so the guard and `signInFirebase` refuse a Firebase login
  // whose `auth_time` is older than this. Absent means "never revoked", so
  // shipping it signs nobody out. No Mongoose default, on purpose: a default
  // would read as a revocation at the moment the row was loaded.
  @Prop({ type: Date, required: false })
  sessions_revoked_at?: Date;

  @Prop({ required: false, unique: false, default: '' })
  address: string;

  @Prop({ required: false, unique: false, default: '' })
  id_crossmint: string;

  @Prop({ required: true, unique: true })
  id_firebase: string;

  @Prop()
  email: string;

  @Prop()
  username: string;

  @Prop()
  id_twitter: string;

  /**
   * ISO-3166-1 alpha-2 country code (uppercase). Stored as plain string for
   * portability. Default `'TH'` matches the historical bias of the user base
   * and keeps the field non-empty for legacy doc paths that depend on truthy
   * country.
   *
   * Writers must canonicalise to ISO-2 before persisting (see
   * `auth.service.ts` and `user.service.ts` — they call `toIso2Server`).
   * Pre-migration documents may still hold full English names; the
   * `migrate-country.ts` script converts them in one pass.
   */
  @Prop({ default: 'TH' })
  country: string;

  /**
   * Launch market this account settles in — selects catalog default, fee
   * region rule, and ledger currency lane (TH = THB, others = USD). One of
   * `SUPPORTED_MARKETS` (`utils/market.ts`), uppercase.
   *
   * DERIVED SERVER-SIDE AT REGISTRATION, in exactly one place:
   * `canonicalizeRegistrationUser` in
   * `quest-task-engine/account-registration.service.ts`. The source is the
   * phone dial-code country (`country` above) whenever the provider supplies
   * one; the client's display region is the fallback only for providers that
   * carry no dial code (Telegram, MiniPay SIWE, email OTP). The client's
   * `market` field is a hint for that fallback, never a value we trust: it
   * holds the browse-region picker, which the member flips freely and which
   * geo-detection also sets, so trusting it minted travellers into the market
   * they happened to be browsing (#1908).
   *
   * Changing this field after registration is a SUPPORT ACTION, not a profile
   * toggle. It moves the account between currency lanes (THB vs USD), so an
   * account with ledger history cannot be re-marketed without deciding what
   * happens to existing balances, pending withdrawals, and settled
   * conversions. Do not expose it as a user-editable setting, and do not let
   * any sign-in path rewrite it for an existing account.
   */
  @Prop({ default: 'TH' })
  market: string;

  /**
   * The language we write TO this member: notification copy, and any
   * server-rendered email. One of `USER_LOCALES` (`en`/`th`/`vi`) — the locales
   * with a shipped translation catalog.
   *
   * NOT `market` above and NOT `country`. Market is the currency lane and is a
   * support action to change; country is the ISO-2 identity. Locale is a display
   * preference the member flips freely from the language picker, so it carries
   * no financial meaning and any sign-in path may safely rewrite it.
   *
   * ADDITIVE AND OPTIONAL. Every document predating this field has no `locale`
   * at all, and that must keep behaving as English: readers go through
   * `normalizeUserLocale`, which maps `undefined` to `DEFAULT_USER_LOCALE`. The
   * `default` below therefore applies to new writes only — no backfill pass is
   * required, and none should be run to "fix" legacy rows.
   *
   * Deliberately unindexed: this is a projection field, never a lookup key
   * (campaign audiences target `market`/`country`/`membership_tier`), and this
   * schema is legacy auto-indexed, so a declaration here would attempt a build
   * at bootstrap.
   */
  @Prop({
    type: String,
    required: false,
    enum: USER_LOCALES,
    default: DEFAULT_USER_LOCALE,
  })
  locale?: UserLocale;

  @Prop()
  privilege: string; // e.g. standard, premium

  /**
   * PHANTOM PROD INDEXES — the 2026-08-16 production listIndexes attestation
   * (docs/mongo-index-baseline.md) found FOUR unique sparse indexes on `users`
   * that this schema never declares:
   *
   *   mobile_1         { mobile: 1 }         UNIQUE sparse
   *   phone_1          { phone: 1 }          UNIQUE sparse (no `phone` prop
   *                                          exists in this schema at all)
   *   wallet_address_1 { wallet_address: 1 } UNIQUE sparse (no prop either)
   *   email_1          { email: 1 }          UNIQUE sparse
   *
   * Email uniqueness IS enforced in production despite having no declaration
   * here — do not "add" email uniqueness in code as if it were missing, and do
   * not assume a write with a duplicate email can succeed.
   *
   * The ''-collision trap applies to ALL FOUR: sparse skips only documents
   * where the field is MISSING; `''` is a real indexed value, so the first
   * document writing `''` claims it and every later `''` write throws
   * E11000. Registration dodges `mobile_1` and `email_1` by OMITTING the field
   * instead of writing `''`: `canonicalizeRegistrationUser`
   * (account-registration.service.ts) drops any blank or non-string
   * email/mobile for every registration caller (#2801). That is also why
   * neither prop may take a `default`. Any new writer of
   * mobile/phone/wallet_address/email must omit blanks the same way.
   *
   * Do NOT declare these indexes on this schema: it is legacy auto-indexed
   * (see the `revenuecat_app_user_id` note below), so a declaration with even
   * slightly different options would attempt a conflicting build at bootstrap.
   * Comments are not attestation — docs/mongo-index-baseline.md and a live
   * listIndexes are.
   */
  @Prop()
  mobile: string;

  /** Canonical E.164 identity claimed only after Firebase phone verification. */
  @Prop({ type: String, required: false })
  verified_phone_e164?: string;

  @Prop()
  birthdate: string;

  @Prop()
  gender: string;

  @Prop()
  provider: string;

  @Prop({ default: false })
  disabled: boolean;

  @Prop()
  id_telegram: string;

  // ── Wallet (Phase 2B) ──
  @Prop({ type: Boolean, default: false })
  wallet_frozen: boolean;

  @Prop({ type: Date, required: false })
  wallet_frozen_at: Date;

  @Prop({ type: String, required: false })
  wallet_frozen_by: string;

  // ── Referrals (Phase 3B) ──
  @Prop({ type: String, required: false })
  referred_by: string;

  /**
   * Days THIS friend has, from signing up, to make a purchase that counts
   * toward their inviter's reward. Stamped once at registration (#2598).
   *
   * Stamped rather than read live so that changing the programme setting can
   * never shorten a window somebody was already promised — the number is on
   * screen to customers ("They have 90 days from signing up to shop"), so
   * moving it under an existing friend would retract a stated promise.
   *
   * Absent on every account referred before this existed, and on accounts that
   * arrived without an inviter. Absent reads as the shipped 90.
   */
  @Prop({ type: Number, required: false, min: 1 })
  referral_window_days?: number;

  /**
   * The admin Referral bonus switch as it stood the day THIS account was
   * created (#3101). Written once, in the same write that creates the
   * account, and decides whether this account's purchases earn its inviter a
   * bonus:
   *
   *  - `true`: the inviter earns on this friend's first counting purchases,
   *    even after the switch is turned off;
   *  - `false`: the inviter never earns from this friend, even after the
   *    switch is turned on; their purchases settle `ineligible`;
   *  - absent: UNKNOWN (accounts created before stamps existed, or a switch
   *    read that failed). Their purchases neither pay nor settle; they wait,
   *    owed, until `scripts/backfill-referral-bonus-eligible.ts` stamps the
   *    account.
   *
   * Stamped on every new account, invited or not, so a friend linked to an
   * inviter after sign-up (the nightly repair, an inviter's claim) is judged
   * by the value saved on their own account. Nothing in the app rewrites it.
   */
  @Prop({ type: Boolean, required: false })
  referral_bonus_eligible?: boolean;

  @Prop({ type: String, required: false })
  referral_code: string;

  // ── Credit Score (Phase 4A) ──
  @Prop({ type: Number, default: 0 })
  credit_score: number;

  @Prop({ type: String, default: 'none' })
  credit_tier: string;

  /**
   * Opaque, immutable RevenueCat identity. It is generated server-side and is
   * intentionally unrelated to email, Firebase uid, or the Mongo ObjectId.
   * Its unique index is migration-owned in gogopass-index.contract.ts; do not
   * declare it on this legacy auto-indexed schema.
   */
  @Prop({
    type: String,
    required: false,
    lowercase: true,
    trim: true,
    match:
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
  })
  revenuecat_app_user_id?: string;

  /** Customer-session badge projection; billing code is the only writer. */
  @Prop({ type: String, required: false, trim: true })
  membership_tier?: string;

  // ── LINE miniapp + KYC/consent (feature/bug-old) ──
  @Prop()
  id_line: string;

  // ── Social identities linked from Profile ──
  //
  // Google and Facebook both authenticate through Firebase, and `id_firebase`
  // holds exactly one uid (it is `unique: true`), so a member who registered
  // with LINE/Telegram/phone has nowhere to put a SECOND Firebase identity.
  // These fields are that place: `signInFirebase` resolves an incoming
  // google.com / facebook.com token against them, which is what makes a link
  // made in Profile actually work as a sign-in method later.
  @Prop({ type: String, required: false })
  id_google?: string;

  @Prop({ type: String, required: false })
  id_facebook?: string;

  /**
   * Firebase password uid attached from Profile (`POST /auth/link/email-password`).
   * Not stored in `id_firebase` — that field already holds the original LINE /
   * social uid. `signInFirebase` resolves `sign_in_provider === 'password'`
   * against this field so email login keeps the same account.
   */
  @Prop({ type: String, required: false })
  id_password?: string;

  /**
   * #3664: password logins this account retired by changing its email while
   * the same Firebase uid is still its main login (a password sign-up) or a
   * linked Google or Facebook login, so the login cannot be removed at
   * Google. The old address and password still sign in there;
   * `signInFirebase` and `FirebaseAuthGuard` refuse those password sign-ins
   * unless the uid is the account's current `id_password` again. Erasure
   * unsets it. `default: undefined` so Mongoose does not stamp `[]` on every
   * user.
   */
  @Prop({ type: [String], required: false, default: undefined })
  retired_password_uids?: string[];

  /**
   * #2803 — Firebase phone logins made on this account. Every phone check in
   * the app (Profile, or phone sign-in to an account made another way) signs in
   * to Firebase as a login of its own, which holds the number at Google.
   * `id_firebase` keeps the account's first login, so these are kept here for
   * account erasure to remove. Not a sign-in method: `signInFirebase` finds a
   * phone login's account by its number. `default: undefined` so Mongoose does
   * not stamp `[]` on every user.
   */
  @Prop({ type: [String], required: false, default: undefined })
  firebase_phone_uids?: string[];

  @Prop({ default: false })
  email_verified: boolean;

  /**
   * #3670: when an email, and with it any password login, was attached by a
   * path that needs only the session: POST /auth/link/email-password, or a
   * sign-in that fills a blank email. A proof by that email or that password
   * login counts only once it is PHONE_ADD_LINKED_LOGIN_MIN_AGE_MS old.
   * Registration and the proof-gated email change (#3664) never set it, and
   * the email change carries it over unchanged.
   */
  @Prop({ type: Date, required: false })
  email_linked_at?: Date;

  /**
   * #5724 slice 3.2: the address was marked undeliverable, the first time
   * Resend reported a hard bounce or a complaint for an email to it. Member
   * notices skip it (`skipped_undeliverable`) while the member still has the
   * address `email_undeliverable_fingerprint` names. Written only by the
   * Resend webhook; see `src/email/email-undeliverable.ts`. Lifted by a
   * correct code: POST /auth/email/verify-otp (through `email_1`), and the
   * email change, the email link and the admin's withdraw-page contact save,
   * the writes that store a proven address. Never written on an address
   * stored with capitals or spaces (review round 2, F2). No index: it is read
   * on the member's own document.
   */
  @Prop({ type: Date, required: false })
  email_undeliverable_at?: Date;

  /** `hard_bounce` or `complaint`. */
  @Prop({ type: String, required: false, enum: EMAIL_UNDELIVERABLE_REASONS })
  email_undeliverable_reason?: EmailUndeliverableReason;

  /**
   * The sha256 of the marked address, trimmed and lower-cased, so the mark is
   * per address: once the member has another address it no longer applies.
   * Never exported; removed with the address on erasure.
   */
  @Prop({ type: String, required: false })
  email_undeliverable_fingerprint?: string;

  /**
   * When a correct code last lifted the mark: verify-otp on the address the
   * account holds, or the email change, link or admin contact save that
   * stored a proven address (stamped on every such write, mark or not). An event about an email sent
   * before this does not mark the address again.
   */
  @Prop({ type: Date, required: false })
  email_undeliverable_cleared_at?: Date;

  // `id_card` (Thai 13-digit national ID) and `passport` were removed here.
  //
  // Both were client-writable through the profile form, validated for format
  // only, never verified, and read by nothing: the withdrawal review summary
  // withholds them, GA4 blocks the key names, and no KYC, AML or
  // identity-verification code exists in this repo. Holding a national ID with
  // no purpose is a data-minimisation problem, so collection was withdrawn
  // rather than protected.
  //
  // Removing the `@Prop` stops Mongoose reading or writing them under default
  // strict, and does not delete stored values. Anonymize and
  // `apps/api/scripts/purge-identity-document-fields.ts` therefore `$unset`
  // with `{ strict: false }`. Until the purge has run, the PDPA export still
  // surfaces legacy values from the raw document on purpose — a member's
  // right of access covers data we hold, including data we have stopped using.

  @Prop({ default: '' })
  legal_address: string;

  @Prop({ default: '' })
  state: string;

  @Prop({ default: '' })
  city: string;

  @Prop({ default: '' })
  zip: string;

  @Prop({ default: '' })
  email_mcb: string;

  /**
   * MyCashback accounts this user is EXPLICITLY linked to (#810).
   *
   * The only thing money may settle against. Previously the withdraw path
   * re-derived this every request by matching `phoneNumber`/`email`, so a
   * recycled Thai mobile could silently re-target whose balance was debited.
   * Read exclusively through `resolveLinkedMyCashbackIds()` — never infer.
   * Empty means "no withdrawable MyCashback balance", never "go and match".
   *
   * Released (emptied) by the anonymizing purge — see
   * `mycashback_link_released_at`.
   */
  @Prop({ type: [Types.ObjectId], ref: 'UserMyCashback', default: [] })
  mycashback_linked_ids?: Types.ObjectId[];

  /**
   * When the link set was GRANTED (audit trail for #810). Survives the release
   * below on purpose: the grant authorised real money to move, so the record of
   * when it was made outlives the grant itself.
   */
  @Prop({ type: Date, required: false })
  mycashback_linked_at?: Date;

  /**
   * Provenance of the link, e.g. `backfill:unambiguous-phone`, `admin:<id>`.
   * Kept so a bad link set can be traced to the operation that created it.
   * Like `mycashback_linked_at`, survives the release: it names an operation,
   * not the data subject.
   */
  @Prop({ type: String, required: false })
  mycashback_linked_by?: string;

  /**
   * When the link set was RELEASED, i.e. the authorisation revoked (#810).
   *
   * Set only when a link actually existed, so its presence distinguishes
   * "granted, then released" from "never linked" without having to infer that
   * from `anonymized_at`. Reading the three fields together: granted at
   * `mycashback_linked_at` by `mycashback_linked_by`, released at
   * `mycashback_link_released_at`, currently authorising nothing.
   */
  @Prop({ type: Date, required: false })
  mycashback_link_released_at?: Date;

  /** Public URL or `local-media:` ref for the member profile photo. */
  @Prop({ default: '' })
  avatar_url: string;

  @Prop()
  consent?: ConsentData;

  /**
   * When the member attested Thai majority (age ≥ 20) at registration
   * (Terms §3.1). Optional / additive — legacy accounts omit it.
   */
  @Prop({ type: Date, required: false })
  age_attested_at?: Date;

  /**
   * Terms of Use version accepted alongside the age attestation
   * (e.g. "2.1"). Optional / additive — no destructive migration.
   */
  @Prop({ type: String, required: false })
  terms_version_accepted?: string;

  /** Exact immutable Terms bytes accepted; absent on grandfathered 2.2 rows. */
  @Prop({ type: String, required: false, match: /^[a-f0-9]{64}$/ })
  terms_content_sha256_accepted?: string;

  @Prop({ type: Date, required: false })
  terms_accepted_at?: Date;

  // ── Account deletion (Google Play policy, 2026-07-11) ──
  // 30-day soft delete: request schedules an anonymizing purge, cancellable
  // during the grace window. Financial records survive anonymization — that
  // means settled withdraw HISTORY, not standing authorisations: the purge
  // releases `mycashback_linked_ids` (#810), because a global unique index plus
  // no unlink flow would otherwise let a dead account squat a live MyCashback
  // account forever.
  @Prop({ type: Date, required: false, default: null })
  deletion_requested_at: Date | null;

  @Prop({ type: Date, required: false, default: null })
  deletion_scheduled_for: Date | null;

  @Prop({ type: Date, required: false, default: null })
  anonymized_at: Date | null;

  /**
   * #4336: the account this one was merged into, set once by the admin merge
   * and never cleared. The merge preview reads it (`already_merged`); nothing
   * writes it until the merge write ships (#4336 slice B, behind
   * MEMBER_MERGE_ENABLED). No default, so no other write stamps it.
   */
  @Prop({ type: MongooseSchema.Types.ObjectId, required: false })
  merged_into_user_id?: Types.ObjectId;

  /**
   * #4336 review round 2 (MR2-1): on a KEPT account, the closed accounts
   * merged straight into it. The merge transaction writes it (`$addToSet`,
   * `pointClosedAtKept` in slice B1's frame, review MR3-6 and MR4-4);
   * nothing in slice C writes it. Erasure and the admin "Delete personal
   * data" find a kept account's closed accounts through this list, by `_id`
   * (`closedAccountsOf`), never by searching for who points here:
   * `merged_into_user_id` has no index, so that search reads the whole
   * collection. Until a merge runs, they find nothing. No default, so no
   * other write stamps it.
   */
  @Prop({
    type: [MongooseSchema.Types.ObjectId],
    required: false,
    default: undefined,
  })
  merged_account_ids?: Types.ObjectId[];

  /**
   * #4336 review round 2 (L-a, L-b): on a CLOSED account whose deletion was
   * stamped because its kept account is being deleted, that kept account.
   * The nightly purge erases such an account only after the kept account,
   * and takes the stamp back when the kept account's deletion was cancelled.
   * A deletion without it is the closed account's own (founder answer 3 B):
   * independent of the kept account. Written by the purge and the admin
   * delete of the kept account; cleared with the stamp.
   */
  @Prop({ type: MongooseSchema.Types.ObjectId, required: false })
  deletion_follows_user_id?: Types.ObjectId;

  /**
   * #2781 — superseded by `firebase_uids_pending_delete` (#2800). Read only, so
   * a login queued before the list existed is still retried; the retry clears
   * it. Nothing writes it any more.
   */
  @Prop({ type: String, required: false })
  firebase_uid_pending_delete?: string;

  /**
   * #2781 / #2800 — Firebase logins of an erased account that could not be
   * removed yet: the main one and any linked from Profile. Our own data is
   * erased without waiting on Google; these are the only identifiers kept, and
   * only until a later run removes each login. #3664: also the old address's
   * password login on a live account that changed its email; the nightly run
   * removes it unless that account signs in with it again. Absent on every
   * other account.
   * `default: undefined` so Mongoose does not stamp `[]` on every user.
   */
  @Prop({ type: [String], required: false, default: undefined })
  firebase_uids_pending_delete?: string[];

  /**
   * #2803 — the verified number of an erased account when Google could not be
   * asked which logins hold it. Phone logins made before #2803 were never
   * recorded, and the number is the only way to find them. Held only until a
   * later run finds them; each one found is removed or queued above. Absent on
   * every other account.
   */
  @Prop({ type: [String], required: false, default: undefined })
  firebase_phones_pending_lookup?: string[];
}

export const UserSchema = SchemaFactory.createForClass(User);
UserSchema.index(
  { verified_phone_e164: 1 },
  {
    name: 'uniq_user_verified_phone_e164',
    sparse: true,
    unique: true,
  },
);
// One MyCashback account may be linked to AT MOST ONE user (#810). Without this,
// two users can both hold the same id and each withdraw the same balance — a
// double-spend of real money, since the link is the only thing authorising a
// deduction. The partial filter is load-bearing, NOT an optimisation: this is a
// multikey unique index, and MongoDB indexes an empty array as a single
// `undefined` key, so a plain `unique: true` would let the first user with the
// `default: []` link set in and reject every one after it. Indexing only
// documents that actually have an element leaves unlinked users unconstrained.
UserSchema.index(
  { mycashback_linked_ids: 1 },
  {
    name: 'uniq_user_mycashback_linked_id',
    partialFilterExpression: {
      'mycashback_linked_ids.0': { $exists: true },
    },
    unique: true,
  },
);
// One Telegram identity may be bound to AT MOST ONE user (#620B). Telegram
// login resolves the account by `id_telegram` alone, so two users holding the
// same value make it arbitrary which account a verified Telegram callback signs
// into — an account takeover that needs no forged signature at all. The partial
// filter is load-bearing: most accounts arrive from other providers with
// `id_telegram` absent or set to the empty string, and a plain `unique: true`
// would admit the first of those and reject every one after it. `$type` pins the
// field to a string so a legacy non-string value cannot slip in above `''` in
// BSON sort order.
UserSchema.index(
  { id_telegram: 1 },
  {
    name: 'uniq_user_id_telegram',
    partialFilterExpression: {
      id_telegram: { $type: 'string', $gt: '' },
    },
    unique: true,
  },
);
// Same argument for every other linked social identity: each is resolved by its
// own field on a sign-in path, so two accounts holding one identity makes which
// account a verified credential lands in a coin flip. The database — not a
// check-then-write in the service — has to arbitrate, because concurrent link
// requests can hit different API replicas.
//
// `id_line` predates this index. If a duplicate pair exists in an environment,
// the build fails there and must be reconciled before it can be created; see the
// same operator step `uniq_user_id_telegram` needed.
//
// Each index covers one field. A Firebase uid can also sit in a DIFFERENT field
// on another account (one account's `id_firebase`, another's `id_google`), which
// none of them sees; the link paths check for that in the service instead
// (`UserService.firebaseLoginHeldByAnotherAccount`, #2804).
for (const field of [
  'id_line',
  'id_google',
  'id_facebook',
  'id_password',
] as const) {
  UserSchema.index(
    { [field]: 1 },
    {
      name: `uniq_user_${field}`,
      partialFilterExpression: {
        [field]: { $type: 'string', $gt: '' },
      },
      unique: true,
    },
  );
}
// A referral code identifies exactly one referrer: sign-up resolves the code to
// an account and credits it, so two users holding one code makes the payout
// target a coin flip. The partial filter is load-bearing — codes are allocated
// after account creation (and backfilled for legacy users), so most documents
// start with the field absent/empty and a plain `unique: true` would admit the
// first of those and reject every one after it. Allocation relies on this index
// to arbitrate concurrent candidates (see user/referral-code.util.ts).
UserSchema.index(
  { referral_code: 1 },
  {
    name: 'uniq_user_referral_code',
    partialFilterExpression: {
      referral_code: { $type: 'string', $gt: '' },
    },
    unique: true,
  },
);
