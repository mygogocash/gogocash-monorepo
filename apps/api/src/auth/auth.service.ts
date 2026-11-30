import {
  BadGatewayException,
  ConflictException,
  ForbiddenException,
  HttpException,
  Injectable,
  InternalServerErrorException,
  Logger,
  Optional,
  ServiceUnavailableException,
  UnauthorizedException,
  BadRequestException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import axios from 'axios';
import { UserService } from 'src/user/user.service';
import {
  LineAuthDto,
  MiniPayReauthDto,
  MiniPaySiweDto,
  MiniPaySiweLinkDto,
  SignInDto,
  SignInFirebaseDto,
  TelegramAuthDto,
  TelegramReauthDto,
} from './dto/auth.dto';
import { ethers } from 'ethers';
import {
  assertMiniPayEnabled,
  isMiniPayEnabled,
} from 'src/common/minipay-gate';
import { isUserIdentitiesReadPrimary } from 'src/common/identity-read-flip';
import { memberLogRef } from 'src/common/member-log-ref';
import { lineProfileAvatarUrl } from './line-profile-avatar';
import { validateMiniPaySiweMessage } from './minipay-siwe-message';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { Point, PointDocument } from 'src/point/schemas/point.schema';
import {
  getAdminAuth,
  getSecondaryAdminAuth,
  verifyFirebaseIdToken,
  verifyFirebaseIdTokenWithProject,
} from './firebase-admin.provider';
import {
  isLinkableSecondaryLogin,
  secondaryLoginLogLine,
  secondaryLoginRefused,
} from './firebase-secondary-login';
import { firebaseLoginPredatesRevocation } from './firebase-session-revocation';
import { currentPhoneOf } from './current-phone';
import {
  currentPasswordLoginOf,
  mainLoginHiddenByProvider,
  oldPasswordLoginsOf,
  passwordSignInRetired,
} from './retired-password-login';
import {
  otherProviderOnPhoneLogin,
  phoneSignInNumberReplaced,
  phoneSignUpLoginWithOtherProvider,
} from './replaced-phone-login';
import { JwtService } from '@nestjs/jwt';
import * as crypto from 'crypto';
import {
  SIWE_NONCE_TTL_SECONDS,
  SiweNonce,
  SiweNonceDocument,
} from './schemas/siwe-nonce.schema';
import {
  TELEGRAM_AUTH_REPLAY_RETENTION_SLACK_SECONDS,
  TelegramAuthReplay,
  TelegramAuthReplayDocument,
} from './schemas/telegram-auth-replay.schema';
import {
  MOBILE_AUTH_HANDOFF_TTL_SECONDS,
  MobileAuthHandoff,
  MobileAuthHandoffDocument,
} from './schemas/mobile-auth-handoff.schema';
import { UserDocument } from 'src/user/schemas/user.schema';
import {
  MergedAccountUnresolvedError,
  followMergedAccount,
  readMergedPointer,
  type MergeLinkRow,
} from 'src/user/merged-account';
import { forwardedLoginRefusal } from './forwarded-login';
import { UserIdentityService } from 'src/user/user-identity.service';
import { toIso2Server } from 'src/utils/country';
import { AccountRegistrationService } from 'src/quest-task-engine/account-registration.service';
import { assertRegistrationSourceEnabled } from 'src/quest-task-engine/registration-source.manifest';
import { isTelegramHash, verifyTelegramInitData } from './telegram-initdata';
import { LegalDocumentService } from 'src/legal-documents/legal-document.service';
import {
  evaluateMiniPayUnlink,
  evaluateSocialUnlink,
  FIREBASE_LOGIN_FIELDS,
  firebaseSocialIdentityField,
  firebaseSocialProviderFromSignInProvider,
  isMiniPayPrimaryAccount,
  isPrimarySignInProvider,
  isSyntheticFirebaseId,
  listUsableSignInMethods,
  SOCIAL_IDENTITY_FIELDS,
  type FirebaseLoginField,
  type LinkableSocialProvider,
} from './social-link-policy';
import {
  isAllowedLineChannel,
  resolveLineChannelAllowlist,
} from './line-channel-allowlist';
import { ReauthProofService } from './reauth-proof.service';
import { isAddSignInStepUpEnabled } from './add-sign-in-step-up-switch';
import {
  ADD_SIGN_IN_PURPOSES,
  type AddSignInPurpose,
  type ReauthProofPurpose,
} from './schemas/reauth-proof.schema';

/**
 * #3665 — how recent the text-message code to the current phone must be before
 * it earns a phone-change proof. `auth_time` is when that Firebase phone login
 * happened and survives every ID-token refresh, so a login made an hour ago and
 * refreshed a minute ago is still an hour old.
 */
export const CURRENT_PHONE_CODE_MAX_AGE_MS = 5 * 60_000;

/**
 * #3665 — the one refusal for a phone change without a usable proof: missing,
 * wrong, expired, already spent, or issued to another member all read the same,
 * so the response says nothing about which proofs exist.
 *
 * 400, not 403: released app builds map 401/403 from POST /auth/firebase to
 * "your sign-in session expired", which would send the member round a sign-in
 * loop. Clients read `code`.
 */
function currentPhoneProofRequired(): BadRequestException {
  return new BadRequestException({
    code: 'CURRENT_PHONE_PROOF_REQUIRED',
    message:
      'To change your phone number, first confirm the code sent to your current number, then try again.',
  });
}

/**
 * The account's verified phone (E.164), or '' when it has none.
 * Sign-in and recycled-phone checks use this only — not legacy `mobile`.
 */
function verifiedPhoneOf(user: unknown): string {
  const value = (user as { verified_phone_e164?: unknown } | null)
    ?.verified_phone_e164;
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * #3664 — how recent the password sign-in must be before it earns an
 * email-change proof. Same window as the code to the current phone; a code to
 * the current email is bounded by its five-minute temp token instead.
 */
export const CURRENT_PASSWORD_SIGN_IN_MAX_AGE_MS = 5 * 60_000;

/**
 * #3664 — the one refusal for an email change without a usable proof: missing,
 * wrong, expired, already spent, issued to another member, or issued for an
 * address the account no longer holds all read the same.
 *
 * 400, not 401/403, for the reason {@link currentPhoneProofRequired} gives:
 * app builds read 401/403 on these routes as "your session expired".
 */
function currentEmailProofRequired(): BadRequestException {
  return new BadRequestException({
    code: 'CURRENT_EMAIL_PROOF_REQUIRED',
    message:
      'To change your email, first confirm it is you with your password or a code sent to your current email, then try again.',
  });
}

/**
 * The account's verified email, lowercased, or '' when it has none (no email,
 * the legacy `'undefined'` string, or an address never proven).
 */
function verifiedEmailOf(user: unknown): string {
  const row = user as { email?: unknown; email_verified?: unknown } | null;
  if (row?.email_verified !== true || typeof row.email !== 'string') return '';
  const email = row.email.trim().toLowerCase();
  return email && email !== 'undefined' ? email : '';
}

/**
 * #4417: whether a stored email is the address a code just proved, once both
 * are trimmed and lowercased. A blank one never matches.
 */
function sameEmail(stored: unknown, proven: unknown): boolean {
  const a = typeof stored === 'string' ? stored.trim().toLowerCase() : '';
  const b = typeof proven === 'string' ? proven.trim().toLowerCase() : '';
  return a !== '' && a === b;
}

/**
 * Whether email-password sign-in reaches this account today: a password login
 * linked from Profile (`id_password`), an account registered with one
 * (`id_firebase` is then that password login), or (#5169) a real Firebase main
 * login whose `provider` a MiniPay, LINE, Telegram or email-code sign-in
 * wrote, which may still be a password login.
 */
function hasPasswordLogin(user: unknown): boolean {
  const row = user as {
    id_firebase?: unknown;
    id_password?: unknown;
    provider?: unknown;
  } | null;
  const linked =
    typeof row?.id_password === 'string' && row.id_password.trim() !== '';
  const registered =
    typeof row?.provider === 'string' &&
    row.provider.trim().toLowerCase() === 'password';
  return linked || registered || mainLoginHiddenByProvider(row);
}

/** `sessions_revoked_at` as a Date, or undefined when unset or unreadable. */
function sessionsRevokedAtOf(user: unknown): Date | undefined {
  const value = (user as { sessions_revoked_at?: unknown } | null)
    ?.sessions_revoked_at;
  const date =
    value instanceof Date
      ? value
      : typeof value === 'string' || typeof value === 'number'
        ? new Date(value)
        : undefined;
  return date && Number.isFinite(date.getTime()) ? date : undefined;
}

/**
 * #3670 (D19): only the literal `1` turns on the fresh proof before a first
 * phone is added (same idiom as TRACKING_TAP_ID_SLOT_ENABLED). Off by
 * default: released app builds do not send the proof yet.
 */
export const PHONE_ADD_STEP_UP_ENABLED_ENV = 'PHONE_ADD_STEP_UP_ENABLED';

function isPhoneAddStepUpEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return env[PHONE_ADD_STEP_UP_ENABLED_ENV] === '1';
}

// #4417: ADD_SIGN_IN_STEP_UP_ENABLED and its reader live in
// ./add-sign-in-step-up-switch, so the withdraw service reads the same
// switch (#4661). Re-exported here for the specs that import it from here.
export { ADD_SIGN_IN_STEP_UP_ENABLED_ENV } from './add-sign-in-step-up-switch';

/**
 * #3670: how recent a password or Facebook sign-in must be to earn a phone-add
 * proof. `auth_time` survives ID-token refreshes, so this is the age of the
 * sign-in itself.
 */
export const PHONE_ADD_SIGN_IN_MAX_AGE_MS = 5 * 60_000;

/**
 * #2816: whether a Firebase sign-in is recent enough to prove the signer holds
 * the phone number now. `auth_time` is in seconds and survives token refreshes.
 * A missing or unreadable `auth_time` is never fresh. Every path that reaches
 * an account through a phone number, or binds a phone login and its number to
 * one, uses this test: the holder of a number, a match by phone number, a
 * phone registration, and linking a phone to a signed-in account
 * (POST /auth/firebase). Proving the current number (POST /auth/reauth/phone)
 * and the add-sign-in proof keep their own equal 5-minute checks.
 */
function freshFirebaseSignIn(authTime: unknown, nowMs: number): boolean {
  const authTimeMs =
    typeof authTime === 'number' && Number.isFinite(authTime)
      ? authTime * 1000
      : Number.NaN;
  return (
    Number.isFinite(authTimeMs) &&
    nowMs - authTimeMs <= PHONE_ADD_SIGN_IN_MAX_AGE_MS
  );
}

/**
 * #2816: the answer when a phone sign-in reaches an account through its number
 * but was made more than PHONE_ADD_SIGN_IN_MAX_AGE_MS ago. The device sent an
 * old Firebase sign-in, so a new code fixes it. 401 like PHONE_LINK_REQUIRED.
 * The message has no "link" wording, so builds that do not know this code
 * show their generic "sign in again" copy, not the link-your-phone copy.
 */
function phoneSignInStale(): UnauthorizedException {
  return new UnauthorizedException({
    code: 'PHONE_SIGN_IN_STALE',
    message:
      'Your phone sign-in has expired. Request a new code and try again.',
  });
}

/**
 * #4336 slice C: the answer when a sign-in finds an account merged into
 * another one, and the merge link cannot be followed (a broken pointer, a
 * loop, a chain past the cap, or a kept account that is gone). Never a
 * session for the closed account: its money and sign-ins belong to the kept
 * one.
 */
export const MERGED_ACCOUNT_SIGN_IN_REFUSED_MESSAGE =
  "This account was merged into another GoGoCash account, and we couldn't open it. Please contact support.";

/** The session-ended answer SEC-7 gives, for the forwarded account. */
function sessionRevoked(): UnauthorizedException {
  return new UnauthorizedException({
    code: 'SESSION_REVOKED',
    message: 'Your session has ended. Please sign in again.',
  });
}

/**
 * #4336 review round 2 (R2-1): the email code answer for an email held by an
 * account merged into another one. Never forwarded; the member signs in with
 * the kept account's own method.
 */
function mergedEmailSignInRefused(): UnauthorizedException {
  return new UnauthorizedException(
    "This email can't sign you in any more. Sign in with your GoGoCash account's other sign-in method.",
  );
}

/**
 * #4336 F1 and review round 2 R2-4: the answer for a closed (merged)
 * account's phone or password that does not pass the kept account's own
 * check. Not PHONE_LINK_REQUIRED or EMAIL_LINK_REQUIRED: those tell the
 * member to link the number or address from Profile, and that answers 409,
 * because the closed account still holds it. The member signs in with the
 * kept account's own method instead.
 */
function mergedSignInRefused(
  what: 'phone_not_linked' | 'email_not_linked',
): UnauthorizedException {
  return new UnauthorizedException({
    code: 'MERGED_SIGN_IN_REFUSED',
    message:
      what === 'phone_not_linked'
        ? "This phone number can't sign you in any more. Sign in with your GoGoCash account's other sign-in method."
        : "This email and password can't sign you in any more. Sign in with your GoGoCash account's other sign-in method.",
  });
}

/**
 * #3670 (option A): how old an email or password login attached by the
 * session (`email_linked_at`) must be before it can prove a first phone.
 */
export const PHONE_ADD_LINKED_LOGIN_MIN_AGE_MS = 7 * 24 * 60 * 60_000;

/** True while a session-attached email or password login is too new to prove anything. */
function linkedLoginTooRecent(
  row: Record<string, unknown>,
  nowMs: number,
): boolean {
  const at = row.email_linked_at;
  if (!(at instanceof Date) || Number.isNaN(at.getTime())) return false;
  return nowMs - at.getTime() < PHONE_ADD_LINKED_LOGIN_MIN_AGE_MS;
}

type StepUpMethod =
  | 'email_code'
  | 'password'
  | 'facebook'
  | 'phone_code'
  | 'telegram'
  | 'line'
  | 'minipay';

/**
 * The proof method each fresh Firebase sign-in earns (#3670). A Map, so no
 * inherited key can match. Google is not here: a Google member proves it with
 * the code to the verified email, and proveForPhoneAdd refuses a Google sign-in.
 */
const PHONE_ADD_SIGN_IN_METHODS = new Map<string, StepUpMethod>([
  ['password', 'password'],
  ['facebook.com', 'facebook'],
]);

/**
 * #4417: the sign-in methods for the other add purposes: #3670's, plus a
 * fresh phone sign-in through a phone sign-up's own login (`id_firebase`).
 * A first phone keeps #3670's list: that member has no phone to sign in with.
 */
const ADD_SIGN_IN_SIGN_IN_METHODS = new Map<string, StepUpMethod>([
  ...PHONE_ADD_SIGN_IN_METHODS,
  ['phone', 'phone_code'],
]);

/** #4417: the proof each Profile link spends, one purpose per route. */
const SOCIAL_LINK_PURPOSES: Readonly<
  Record<LinkableSocialProvider, AddSignInPurpose>
> = {
  google: 'social_link',
  facebook: 'social_link',
  line: 'line_link',
  telegram: 'telegram_link',
};

function loginText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * #3670 slice 2: a re-sign-in through the account's main LINE or Telegram
 * login, or (slice 2c) a signature by its main MiniPay wallet, counts only
 * while PHONE_ADD_STEP_UP_ENABLED=1 or
 * ADD_SIGN_IN_STEP_UP_ENABLED=1. Those switches are the only reason these
 * proofs are spent, so with both off nothing changes, including what
 * GET /auth/social-links lists.
 */
function reSignInProofsEnabled(): boolean {
  return isPhoneAddStepUpEnabled() || isAddSignInStepUpEnabled();
}

/**
 * #3670 slice 2a: the account's main Telegram login, or '' when Telegram is
 * not its main login. A Telegram sign-up stores `id_telegram` and
 * `id_firebase = telegram_<id_telegram>` (finalizeTelegramLogin); a Telegram
 * login linked from Profile only sets `id_telegram`, so it never matches.
 * `provider` is not read: signInFirebase can rewrite it.
 */
function mainTelegramId(user: unknown): string {
  const row = (user ?? {}) as Record<string, unknown>;
  const telegramId = loginText(row.id_telegram);
  return telegramId !== '' &&
    loginText(row.id_firebase) === `telegram_${telegramId}`
    ? telegramId
    : '';
}

/**
 * #3670 slice 2b: the account's main LINE login, or '' when LINE is not its
 * main login. A LINE sign-up stores `id_line` and `id_firebase =
 * line_<id_line>` (signInLine); a LINE login linked from Profile only sets
 * `id_line`, so it never matches, and neither does a LINE account linked
 * after the original was unlinked. While ADD_SIGN_IN_STEP_UP_ENABLED=1, LINE
 * sign-in never attaches LINE to another account by its email (#4417).
 */
function mainLineId(user: unknown): string {
  const row = (user ?? {}) as Record<string, unknown>;
  const lineId = loginText(row.id_line);
  return lineId !== '' && loginText(row.id_firebase) === `line_${lineId}`
    ? lineId
    : '';
}

/**
 * #3670 slice 2c: the account's main MiniPay wallet as `0x` + 40 lower-case
 * hex, or '' when a MiniPay wallet is not its main login. A MiniPay sign-up
 * stores `id_firebase = minipay:<lower-case address>` (signInMiniPaySiwe),
 * and MiniPay sign-in finds the account by exactly that value, so this is
 * the one wallet that always signs in to it. A wallet linked from Profile
 * only sets `address` and a `user_identities` row, so it never matches.
 * Neither `address` (Profile links and sign-ins rewrite it) nor `provider`
 * (MiniPay sign-in rewrites it) is read. MiniPay sign-in never writes
 * `minipay:` into an existing account's `id_firebase`, blank or not.
 */
function mainMiniPayAddress(user: unknown): string {
  const row = (user ?? {}) as Record<string, unknown>;
  const match = /^minipay:(0x[0-9a-f]{40})$/.exec(loginText(row.id_firebase));
  return match ? match[1] : '';
}

/**
 * #3670 (D19) and #4417: the ways this member can prove it is them before a
 * sign-in method is added: a code to their verified email (a Google member's
 * Gmail too), their own password, a fresh Facebook sign-in through the
 * account's main login (`id_firebase`), or (#4417, not for a first phone) a
 * fresh phone sign-in through a phone sign-up's own login. A login linked
 * from Profile never counts, and a retired password login never counts
 * (#4400). #3670 slice 2a: a fresh Telegram confirmation through the
 * account's main Telegram login ({@link mainTelegramId}) counts too, for
 * every purpose, while a step-up switch is on; #3670 slice 2b: so does a
 * fresh LINE sign-in through its main LINE login ({@link mainLineId}), and
 * (#3670 slice 2c, where MiniPay is on) a fresh signature by its main
 * MiniPay wallet ({@link mainMiniPayAddress}). A member with
 * none of these is told to contact support (SUPPORT_REQUIRED, the D19
 * fallback). An email or password login the session attached
 * (`email_linked_at`) counts only once it is 7 days old.
 */
function stepUpMethods(
  user: unknown,
  purpose: ReauthProofPurpose,
  nowMs: number = Date.now(),
): StepUpMethod[] {
  const row = (user ?? {}) as Record<string, unknown>;
  const provider = loginText(row.provider).toLowerCase();
  const main = loginText(row.id_firebase);
  const realMain =
    main !== '' &&
    !isSyntheticFirebaseId(main) &&
    !main.startsWith('email_') &&
    !main.startsWith('deleted:');
  const methods: StepUpMethod[] = [];
  if (verifiedEmailOf(user) && !linkedLoginTooRecent(row, nowMs)) {
    methods.push('email_code');
  }
  const linkedPassword =
    loginText(row.id_password) !== '' && !linkedLoginTooRecent(row, nowMs);
  // Once id_password is set, sign-in goes through it (isOwnFirebaseLogin), so only linkedPassword's 7-day rule applies.
  const registeredPassword =
    provider === 'password' &&
    loginText(row.id_password) === '' &&
    !passwordSignInRetired(row, main, 'password');
  if (linkedPassword || registeredPassword) methods.push('password');
  if (realMain && (provider === 'facebook.com' || provider === 'facebook')) {
    methods.push('facebook');
  }
  // #4417: a phone sign-up's own phone login, for the number the account
  // holds. Never for a first phone: that member has no phone yet.
  if (
    purpose !== 'phone_add' &&
    realMain &&
    provider === 'phone' &&
    verifiedPhoneOf(user) !== ''
  ) {
    methods.push('phone_code');
  }
  // #3670 slice 2a: a fresh Telegram Login Widget confirmation through the
  // account's main Telegram login, for every purpose including a first
  // phone, and only while a step-up switch is on (reSignInProofsEnabled).
  if (reSignInProofsEnabled() && mainTelegramId(user) !== '') {
    methods.push('telegram');
  }
  // #3670 slice 2b: a fresh LINE sign-in (an ID token) through the account's
  // main LINE login, on the same terms as Telegram above.
  if (reSignInProofsEnabled() && mainLineId(user) !== '') {
    methods.push('line');
  }
  // #3670 slice 2c: a fresh signature by the account's main MiniPay wallet
  // over a member- and purpose-bound nonce, on the same terms as Telegram and
  // LINE, and only where MiniPay is on (isMiniPayEnabled).
  if (
    reSignInProofsEnabled() &&
    isMiniPayEnabled() &&
    mainMiniPayAddress(user) !== ''
  ) {
    methods.push('minipay');
  }
  return methods;
}

/**
 * #3670: whether a fresh Firebase sign-in is one of THIS account's own logins
 * for its provider, the way signInFirebase resolves it. A password sign-in
 * counts only through the account's current password login: `id_password`
 * when it is set, else the password sign-up's `id_firebase`, and never once
 * that login is retired (#4400). So the old address of a changed email never
 * counts. A Facebook sign-in counts only through the main login (`id_firebase`),
 * never through a login linked from Profile. #4417: a phone sign-in counts
 * only through a phone sign-up's own login, signed in with the number the
 * account holds; a phone added from Profile is never `id_firebase`.
 */
function isOwnFirebaseLogin(
  user: unknown,
  provider: string,
  uid: string,
  phoneNumber?: unknown,
): boolean {
  if (!uid) return false;
  const row = (user ?? {}) as Record<string, unknown>;
  if (passwordSignInRetired(row, uid, provider)) return false;
  const main = loginText(row.id_firebase);
  if (provider === 'password') {
    const linked = loginText(row.id_password);
    if (linked) return uid === linked;
    return loginText(row.provider).toLowerCase() === 'password' && uid === main;
  }
  if (provider === 'facebook.com') {
    // Only an account created with Facebook keeps that login as id_firebase.
    const accountProvider = loginText(row.provider).toLowerCase();
    return (
      (accountProvider === 'facebook.com' || accountProvider === 'facebook') &&
      uid === main
    );
  }
  if (provider === 'phone') {
    const accountPhone = verifiedPhoneOf(row);
    return (
      loginText(row.provider).toLowerCase() === 'phone' &&
      uid === main &&
      accountPhone !== '' &&
      phoneNumber === accountPhone
    );
  }
  return false;
}

/**
 * #3670: the one refusal for adding a first phone without a usable proof
 * while the switch is on: missing, wrong, expired, spent, another member's or
 * another purpose's all read the same. 400 for the reason
 * {@link currentPhoneProofRequired} gives.
 */
function addPhoneProofRequired(): BadRequestException {
  return new BadRequestException({
    code: 'ADD_PHONE_PROOF_REQUIRED',
    message: 'To add a phone number, first confirm it is you, then try again.',
  });
}

/**
 * #4417: the one refusal for linking a sign-in method without a usable proof
 * while ADD_SIGN_IN_STEP_UP_ENABLED=1: missing, wrong, expired, spent,
 * another member's or another route's all read the same. 400 for the reason
 * {@link currentPhoneProofRequired} gives.
 */
function addSignInProofRequired(): BadRequestException {
  return new BadRequestException({
    code: 'ADD_SIGN_IN_PROOF_REQUIRED',
    message:
      'To add a sign-in method, first confirm it is you, then try again.',
  });
}

/** #4417: the refusal for an add route without a usable proof; a first phone keeps #3670's code. */
function addProofRequiredFor(purpose: AddSignInPurpose): BadRequestException {
  return purpose === 'phone_add'
    ? addPhoneProofRequired()
    : addSignInProofRequired();
}

/** #3670 (option A): this proof method does not count for this member right now. */
function proofMethodNotAvailable(): BadRequestException {
  return new BadRequestException({
    code: 'PROOF_METHOD_NOT_AVAILABLE',
    message: 'Confirm it is you with another sign-in method, then try again.',
  });
}

/** #4417: the purpose is not one of the add routes (ADD_SIGN_IN_PURPOSES). */
function proofPurposeInvalid(): BadRequestException {
  return new BadRequestException({
    code: 'PROOF_PURPOSE_INVALID',
    message: 'Choose the sign-in method you are adding, then try again.',
  });
}

/** #3670 and #4417: the re-sign-in is stale, already used or not genuine. */
function freshReSignInRequired(): BadRequestException {
  return new BadRequestException({
    code: 'FRESH_SIGN_IN_REQUIRED',
    message: 'Sign in again with your usual method, then try again.',
  });
}

/** #3670 and #4417: the re-sign-in is genuine but not this account's main login. */
function reSignInMismatch(): BadRequestException {
  return new BadRequestException({
    code: 'SIGN_IN_MISMATCH',
    message: 'Sign in with the account you use for GoGoCash.',
  });
}

/**
 * #3670 (D19 fallback, founder's option A, 28 Oct 2026), and #4417 for every
 * add route and the email change: this member has no proof that counts yet,
 * so support confirms it is them.
 */
function supportRequired(purpose: ReauthProofPurpose): BadRequestException {
  const action =
    purpose === 'phone_add'
      ? 'add a phone number'
      : purpose === 'email_change'
        ? 'change your email'
        : purpose === 'payout_wallet'
          ? 'withdraw to a different wallet'
          : 'add a sign-in method';
  return new BadRequestException({
    code: 'SUPPORT_REQUIRED',
    message: `To ${action}, contact GoGoCash support so we can confirm it is you.`,
  });
}

/**
 * #4417: the email-change step 1 under the one step-up rule, while
 * ADD_SIGN_IN_STEP_UP_ENABLED=1. Only a code to the verified email or the
 * account's password issues an email-change proof (#3664), and only when
 * that method counts for this member now: an email or password login the
 * session attached in the last 7 days does not (#3670 option A).
 */
function assertEmailChangeMethod(
  user: unknown,
  method: 'email_code' | 'password',
  nowMs: number,
): void {
  const methods = stepUpMethods(user, 'email_change', nowMs).filter(
    (candidate) => candidate === 'email_code' || candidate === 'password',
  );
  if (methods.length === 0) throw supportRequired('email_change');
  if (!methods.includes(method)) throw proofMethodNotAvailable();
}

/** axios has no default timeout; a hung LINE endpoint must fail retryably. */
const LINE_API_TIMEOUT_MS = 10_000;

/** #3670 slice 2b: LINE Login v2.1's ID token check (signature, issuer, audience, expiry). */
const LINE_VERIFY_ID_TOKEN_URL = 'https://api.line.me/oauth2/v2.1/verify';

/** #3670 slice 2b: how old a LINE ID token may be by its `iat`, as for a Firebase re-sign-in. */
const LINE_ID_TOKEN_MAX_AGE_SECONDS = PHONE_ADD_SIGN_IN_MAX_AGE_MS / 1000;

/** #3670 slice 2b: how far ahead a LINE ID token's `iat` may be (clock skew). */
const LINE_ID_TOKEN_FUTURE_SKEW_SECONDS = 60;

/** #3670 slice 2b: one base64url segment in its canonical form (it re-encodes to itself). */
function isCanonicalBase64UrlSegment(segment: string): boolean {
  return (
    /^[A-Za-z0-9_-]+$/.test(segment) &&
    Buffer.from(segment, 'base64url').toString('base64url') === segment
  );
}

/**
 * #3670 slice 2b: a JWT in its one canonical form: exactly three base64url
 * segments, each re-encoding to itself. A lenient decoder accepts other
 * strings for the same token (padding, non-canonical trailing bits); they are
 * refused before LINE is asked, on top of the claims-based burn key.
 */
function isCanonicalJwt(token: string): boolean {
  const segments = token.split('.');
  return segments.length === 3 && segments.every(isCanonicalBase64UrlSegment);
}

/**
 * #3670 slice 2b: the `aud` claim of a canonical JWT, read WITHOUT checking
 * its signature, or '' when it cannot be read. It only picks which
 * allowlisted LINE channel the LINE verify endpoint checks the token against;
 * LINE then refuses a token whose real audience differs.
 */
function unverifiedJwtAudience(token: string): string {
  const parts = token.split('.');
  if (parts.length !== 3) return '';
  try {
    const payload = JSON.parse(
      Buffer.from(parts[1], 'base64url').toString('utf8'),
    ) as { aud?: unknown } | null;
    return typeof payload?.aud === 'string' ? payload.aud : '';
  } catch {
    return '';
  }
}

/**
 * #3670 slice 2b: the single-use key of a LINE ID token, built from the claims
 * LINE verified and never from the raw string (#4582), so every accepted
 * encoding of one token maps to one key. Two logins in the same second with no
 * nonce share a key; the second is refused as already used, a safe failure.
 */
function lineIdTokenBurnKey(claims: {
  aud: string;
  sub: string;
  iat: number;
  nonce?: string;
}): string {
  return JSON.stringify([
    claims.aud,
    claims.sub,
    claims.iat,
    claims.nonce ?? null,
  ]);
}

type FirebaseSignInOptions = {
  allowPhoneRegistration?: boolean;
  allowPasswordRegistration?: boolean;
};

/** Thai majority attestation required for every new-account mint path. */
function assertAgeAttestedForRegistration(
  ageAttested: boolean | undefined,
): void {
  if (ageAttested !== true) {
    throw new BadRequestException({
      code: 'AGE_ATTESTATION_REQUIRED',
      message:
        'You must confirm you are at least 20 years of age to create an account.',
    });
  }
}

/** Widget freshness window (seconds) enforced in {@link AuthService.signInTelegram}. */
const TELEGRAM_WIDGET_MAX_AGE_SECONDS = 60;

/** Future-skew tolerance the Mini App verifier applies to `auth_date`. */
const TELEGRAM_INITDATA_FUTURE_SKEW_SECONDS = 60;

/**
 * MongoDB duplicate-key. On the replay collection this is not an error state:
 * it means a concurrent request inserted the same digest first, so THIS request
 * is the replay.
 */
function isDuplicateKeyError(error: unknown): boolean {
  const code = (error as { code?: number } | null | undefined)?.code;
  return code === 11000 || code === 11001;
}

function phoneLoginLookupCandidates(phoneE164: string): string[] {
  const thaiLegacyPhone = /^\+66\d{8,9}$/.test(phoneE164)
    ? `0${phoneE164.slice(3)}`
    : null;

  return thaiLegacyPhone ? [phoneE164, thaiLegacyPhone] : [phoneE164];
}

/**
 * Normalize a stored or presented session version (#1880).
 *
 * A token minted before this field existed carries no `session_version`, and a
 * user row predating it has none either. Both read as 0, so deploying this
 * signs nobody out — only an actual revocation moves the number.
 */
function readSessionVersionValue(value: unknown): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
    ? value
    : 0;
}

/**
 * The version to stamp into tokens for an already-loaded account.
 *
 * Every login path holds its `user` by the time it mints, so reading the value
 * here costs nothing — whereas letting `issueSessionTokens` fall back to its own
 * lookup would add a second database round trip to every sign-in.
 */
function readUserSessionVersion(user: unknown): number {
  return readSessionVersionValue(
    (user as { session_version?: unknown } | null)?.session_version,
  );
}

/**
 * Every real Firebase login on an account: the fields account erasure reads
 * (`FIREBASE_LOGIN_FIELDS` plus the phone logins in `firebase_phone_uids`).
 * Stand-ins minted by sign-ins that never touch Firebase (`line_…`,
 * `telegram_…`, `minipay:…`, `email_…`) and erased `deleted:` markers name no
 * login at Google, so they are left out. Each uid is listed once.
 */
function firebaseLoginUidsOf(user: unknown): string[] {
  if (!user || typeof user !== 'object') return [];
  const row = user as Record<string, unknown>;
  const phoneLogins = Array.isArray(row.firebase_phone_uids)
    ? (row.firebase_phone_uids as unknown[])
    : [];
  const uids = [
    ...FIREBASE_LOGIN_FIELDS.map((field) => row[field]),
    ...phoneLogins,
  ]
    .filter((uid): uid is string => typeof uid === 'string')
    .map((uid) => uid.trim())
    .filter(
      (uid) =>
        !isSyntheticFirebaseId(uid) &&
        !uid.startsWith('email_') &&
        !uid.startsWith('deleted:'),
    );
  return [...new Set(uids)];
}

/**
 * Revoking Firebase refresh tokens is a privileged Admin call. Verifying ID
 * tokens is not, so a process may legitimately run without a credential (see
 * `firebase-admin.provider.ts`). Without one the call cannot succeed, so it is
 * skipped rather than attempted.
 */
function hasFirebaseAdminCredential(): boolean {
  return Boolean(
    process.env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim() ||
    process.env.GOOGLE_APPLICATION_CREDENTIALS?.trim(),
  );
}

/** Sign out everywhere must not wait on Google longer than this per login. */
const FIREBASE_REVOKE_TIMEOUT_MS = 5_000;

const isFirebaseUserNotFound = (error: unknown) =>
  (error as { code?: unknown } | null)?.code === 'auth/user-not-found';

/**
 * Revokes one Firebase login. During the project cutover a login may exist
 * only in the secondary project, so a miss on the primary retries there (as
 * account erasure does). A miss in both surfaces as auth/user-not-found.
 */
async function revokeFirebaseLogin(uid: string): Promise<void> {
  let secondary: ReturnType<typeof getSecondaryAdminAuth> = null;
  try {
    await getAdminAuth().revokeRefreshTokens(uid);
    return;
  } catch (error) {
    if (isFirebaseUserNotFound(error)) secondary = getSecondaryAdminAuth();
    if (!secondary) throw error;
  }
  await secondary.revokeRefreshTokens(uid);
}

async function withRevokeTimeout(work: Promise<void>): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () =>
        reject(
          Object.assign(new Error('Firebase revocation timed out'), {
            code: 'timeout',
          }),
        ),
      FIREBASE_REVOKE_TIMEOUT_MS,
    );
  });
  try {
    await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly config: ConfigService,
    private readonly userService: UserService,
    private readonly jwtService: JwtService,
    @InjectModel(Point.name) private pointModel: Model<PointDocument>,
    @InjectModel(SiweNonce.name)
    private siweNonceModel: Model<SiweNonceDocument>,
    @InjectModel(TelegramAuthReplay.name)
    private telegramAuthReplayModel: Model<TelegramAuthReplayDocument>,
    @InjectModel(MobileAuthHandoff.name)
    private mobileAuthHandoffModel: Model<MobileAuthHandoffDocument>,
    private readonly accountRegistration: AccountRegistrationService,
    private readonly legalDocuments: LegalDocumentService,
    // `user_identities` dual-write (#1060 Phase 4). Optional so the existing
    // `new AuthService(...)` unit-test constructors still compile — the DI
    // container always provides it in production because UserModule exports it.
    // When absent, dual-write is a no-op and column-authoritative reads keep
    // working; when present, it mirrors the MiniPay signature success into the
    // identity registry.
    @Optional()
    private readonly userIdentityService?: UserIdentityService,
    // #3665 phone-change proofs. Optional for the same reason; AuthModule always
    // provides it. Without it a phone change fails closed, never open.
    @Optional()
    private readonly reauthProofs?: ReauthProofService,
  ) {}

  private registrationTermsAcceptance(evidence: {
    terms_version?: string;
    terms_content_sha256?: string;
  }) {
    return this.legalDocuments.registrationTermsAcceptance(evidence);
  }

  async signIn(payload: SignInDto): Promise<never> {
    // Retained only so old clients fail closed instead of falling through to an
    // unverified identity path. Do not perform provider or database access.
    void payload;
    throw new UnauthorizedException(
      'This sign-in method is no longer available. Please sign in with your usual method.',
    );
  }

  async signInFirebase(
    token: string,
    payload: SignInFirebaseDto,
    options: FirebaseSignInOptions = {},
  ) {
    let data: Awaited<
      ReturnType<ReturnType<typeof getAdminAuth>['verifyIdToken']>
    >;
    let viaSecondary: boolean;
    try {
      const verified = await verifyFirebaseIdTokenWithProject(token);
      data = verified.decoded;
      viaSecondary = verified.project === 'secondary';
    } catch (error: any) {
      this.logger.warn(
        `Firebase sign-in verification failed: ${error?.message ?? 'unknown error'}`,
      );
      throw new UnauthorizedException(
        "Your sign-in couldn't be verified. Please sign in again.",
      );
    }

    if (!data) {
      throw new UnauthorizedException(
        "Your sign-in couldn't be verified. Please sign in again.",
      );
    }

    // The staging project is a secondary login only. Its token must carry a
    // uid shaped like a real Firebase uid, or it cannot match any account. This
    // is refused before any lookup.
    if (viaSecondary && !isLinkableSecondaryLogin(data)) {
      this.logger.warn(
        secondaryLoginLogLine({
          path: 'sign_in',
          outcome: 'refused',
          reason: 'unlinkable_uid',
          provider: data.firebase?.sign_in_provider,
        }),
      );
      throw secondaryLoginRefused();
    }

    // #4336 F1: the login the kept account's own #2816 and #3664 checks read
    // when this sign-in is forwarded from a closed (merged) account.
    const firebaseLogin = {
      uid: data.uid,
      provider: data.firebase?.sign_in_provider,
      phoneNumber: data.phone_number,
    };
    try {
      const isPhoneSignIn = data.firebase?.sign_in_provider === 'phone';
      // SEC-4: the token's email is ours to store only when Firebase says the
      // signer proved the inbox. A password account can be created for any
      // address without that proof.
      const provenEmail =
        data.email_verified === true && data.email ? data.email : undefined;
      // console.log('payload', data.id);
      let userExist = await this.userService.findOne({
        id_firebase: data.uid,
      });

      // A Google/Facebook identity LINKED from Profile lives in its own field,
      // because `id_firebase` is single-valued and already holds whatever the
      // account originally registered with. Resolving it here is what turns the
      // link into a working sign-in method instead of a decorative row.
      const linkedSocialField = firebaseSocialIdentityField(
        data.firebase?.sign_in_provider,
      );
      let resolvedByLinkedSocial = false;
      if (!userExist && linkedSocialField) {
        userExist = await this.userService.findOne({
          [linkedSocialField]: data.uid,
        });
        resolvedByLinkedSocial = Boolean(userExist);
      }

      let resolvedByPasswordLink = false;
      if (
        !userExist &&
        data.firebase?.sign_in_provider === 'password' &&
        data.uid
      ) {
        userExist = await this.userService.findOne({
          id_password: data.uid,
        });
        resolvedByPasswordLink = Boolean(userExist);
      }
      let resolvedByPhoneLookup = false;
      // Only a Firebase phone sign-in finds an account by its number (#2816).
      // A password, Google or Facebook login can carry a number too when one
      // was added outside the app. A staging token never matches by phone.
      if (!viaSecondary && !userExist && isPhoneSignIn && data.phone_number) {
        userExist = await this.findUserByPhone(data.phone_number);
        resolvedByPhoneLookup = Boolean(userExist);
      }

      if (userExist) {
        if (userExist.disabled) {
          throw new ForbiddenException(
            'This account is disabled. Contact support.',
          );
        }
        // #2816: a phone sign-in that reaches this account only through a phone
        // number match is a fresh sign-in too. The phone login it arrives on may
        // still hold an old number at Google, and a session for that login can
        // mint tokens for the number without an SMS. Sign-ins that match by uid
        // are unchanged.
        if (
          resolvedByPhoneLookup &&
          isPhoneSignIn &&
          !freshFirebaseSignIn(data.auth_time, Date.now())
        ) {
          this.logger.warn(
            `Phone sign-in refused for userRef=${memberLogRef(userExist._id)}: a phone-number match needs a fresh sign-in (#2816)`,
          );
          throw phoneSignInStale();
        }
        // #3664: an email change retires the old address's password login when
        // the same uid is still the account's main or a linked social login,
        // so it could not be queued for removal at Google. Its password
        // sign-ins no longer reach the account, and get the same answer as any
        // address that is not on it.
        if (
          passwordSignInRetired(
            userExist,
            data.uid,
            data.firebase?.sign_in_provider,
          )
        ) {
          throw new UnauthorizedException({
            code: 'EMAIL_LINK_REQUIRED',
            message:
              'This email is not linked to your GoGoCash account. Sign in with your original method, then link email and password from Profile.',
          });
        }
        // #2816: a phone sign-up's own login (its id_firebase) reaches it only
        // through a phone sign-in. The app never adds another method to a
        // phone login, but whoever still holds a session for a recycled
        // number's old login can add a password or Google to it at Firebase,
        // with no SMS, and those sign-ins carry a fresh auth_time.
        if (
          phoneSignUpLoginWithOtherProvider(
            userExist,
            data.uid,
            data.firebase?.sign_in_provider,
          )
        ) {
          this.logger.warn(
            `Sign-in refused for userRef=${memberLogRef(userExist._id)}: another method on a phone sign-up's own login (#2816)`,
          );
          throw new UnauthorizedException(
            "Your sign-in couldn't be verified. Please sign in again.",
          );
        }
        // #2816: a phone login the account moved off still holds the old
        // number at Google, so whoever is given that number next signs in as
        // it. A phone sign-in whose number is not the verified phone signs in
        // as the account that holds the number as its verified phone, or gets
        // the same answer as a number that is on no account, before any write.
        if (
          phoneSignInNumberReplaced(
            userExist,
            data.firebase?.sign_in_provider,
            data.phone_number,
          )
        ) {
          // #2816: the number now belongs to whichever account holds it as its
          // verified phone. That member signs in to their own account, with no
          // identity, phone or provider write. This holder path needs a fresh
          // sign-in (see the freshness check below). Staging tokens never match
          // by phone. No account holds it: the same answer as an unlinked
          // number.
          const holder =
            !viaSecondary && data.phone_number
              ? await this.userService.findOne({
                  verified_phone_e164: data.phone_number,
                })
              : null;
          if (holder && String(holder._id) !== String(userExist._id)) {
            // #2816: the token's number is on login P's record, and the account
            // that left that number may still hold a Firebase session for P
            // and mint fresh tokens for it without an SMS. Only a sign-in made
            // in the last few minutes proves the signer holds the number now.
            if (!freshFirebaseSignIn(data.auth_time, Date.now())) {
              this.logger.warn(
                `Phone sign-in refused for userRef=${memberLogRef(userExist._id)}: the number's holder needs a fresh sign-in (#2816)`,
              );
              throw phoneSignInStale();
            }
            if (holder.disabled) {
              throw new ForbiddenException(
                'This account is disabled. Contact support.',
              );
            }
            if (
              firebaseLoginPredatesRevocation(
                data.auth_time,
                (holder as { sessions_revoked_at?: unknown })
                  .sessions_revoked_at,
              )
            ) {
              throw new UnauthorizedException({
                code: 'SESSION_REVOKED',
                message: 'Your session has ended. Please sign in again.',
              });
            }
            this.logger.warn(
              `Phone sign-in moved from userRef=${memberLogRef(userExist._id)} to userRef=${memberLogRef(holder._id)}: the number is the second account's verified phone (#2816)`,
            );
            // #4336 slice C: the number's holder may be an account merged
            // into another one; the sign-in then opens the kept account.
            const forwardedHolder = await this.forwardMergedSignIn(holder, {
              disabled: () =>
                new ForbiddenException(
                  'This account is disabled. Contact support.',
                ),
              authTime: data.auth_time,
              login: firebaseLogin,
            });
            if (forwardedHolder) return forwardedHolder;
            const sessionTokens = await this.issueSessionTokens({
              userId: holder._id.toString(),
              session_version: readUserSessionVersion(holder),
              firebaseId: holder.id_firebase,
            });
            return {
              user: holder,
              token: sessionTokens.token,
              refresh_token: sessionTokens.refresh_token,
              is_new_user: false,
              auth_flow: 'login' as const,
            };
          }
          this.logger.warn(
            `Phone sign-in refused for userRef=${memberLogRef(userExist._id)}: the number is not the account's verified phone (#2816)`,
          );
          throw new UnauthorizedException({
            code: 'PHONE_LINK_REQUIRED',
            message:
              'This phone number is not linked to your GoGoCash account. Sign in with your original method, then link it from Profile.',
          });
        }
        // SEC-7: a Firebase login that existed when the account signed out
        // everywhere must not mint a fresh backend session. Checked before any
        // write, so a refused exchange leaves the account untouched.
        if (
          firebaseLoginPredatesRevocation(
            data.auth_time,
            (userExist as { sessions_revoked_at?: unknown })
              .sessions_revoked_at,
          )
        ) {
          throw new UnauthorizedException({
            code: 'SESSION_REVOKED',
            message: 'Your session has ended. Please sign in again.',
          });
        }

        // #4336 slice C: a login that belongs to an account merged into
        // another one opens the kept account, after every refusal above that
        // belongs to this login, and before any write to either account.
        const forwarded = await this.forwardMergedSignIn(userExist, {
          disabled: () =>
            new ForbiddenException(
              'This account is disabled. Contact support.',
            ),
          authTime: data.auth_time,
          login: firebaseLogin,
        });
        if (forwarded) {
          if (viaSecondary) {
            this.logger.warn(
              secondaryLoginLogLine({
                path: 'sign_in',
                outcome: 'allowed',
                provider: data.firebase?.sign_in_provider,
                userId: forwarded.user._id,
              }),
            );
          }
          return forwarded;
        }

        // A staging token signs in as the account that already holds its uid.
        // Nothing is written back to that account: no identity, phone or
        // provider change, and no claim.
        if (viaSecondary) {
          this.logger.warn(
            secondaryLoginLogLine({
              path: 'sign_in',
              outcome: 'allowed',
              provider: data.firebase?.sign_in_provider,
              userId: userExist._id,
            }),
          );
          const sessionTokens = await this.issueSessionTokens({
            userId: userExist._id.toString(),
            session_version: readUserSessionVersion(userExist),
            firebaseId: userExist.id_firebase,
          });
          return {
            user: userExist,
            token: sessionTokens.token,
            refresh_token: sessionTokens.refresh_token,
            is_new_user: false,
            auth_flow: 'login' as const,
          };
        }

        // A verified phone is an additional sign-in method for an existing
        // account. Do not replace the original Firebase/social identity or
        // provider when the account was resolved by its linked phone number.
        //
        // A Google/Facebook identity linked from Profile is the same case: the
        // account was resolved by a SECONDARY credential, so overwriting
        // `id_firebase` would re-point the JWT identity binding
        // (`FirebaseAuthGuard`) at it and orphan whatever the member originally
        // registered with.
        const preserveOriginalIdentity =
          (isPhoneSignIn || resolvedByLinkedSocial || resolvedByPasswordLink) &&
          Boolean(userExist.id_firebase);

        // Firebase has already proved ownership of this E.164 number. Claim it
        // through the database's sparse unique index before issuing a session;
        // this closes the check-then-update race across API replicas and also
        // backfills legacy mobile-only accounts as they sign in.
        //
        // #2803 — when `id_firebase` keeps another login, this phone login is
        // kept beside it. It holds the number at Google, and account erasure
        // can only remove a login whose id we have.
        //
        // #3665 — a phone sign-in proves the number it signed in with, not the
        // one the account already holds. Replacing a different verified number
        // needs a fresh code to that number first (POST /auth/reauth/phone,
        // then POST /auth/firebase), so a sign-in never swaps it. #2816 now
        // refuses such a sign-in earlier in this block, so this stays as a
        // second guard: a sign-in never replaces the verified number.
        const accountPhone = verifiedPhoneOf(userExist);
        const signInWouldReplacePhone =
          isPhoneSignIn &&
          Boolean(data.phone_number) &&
          Boolean(accountPhone) &&
          accountPhone !== data.phone_number;
        if (signInWouldReplacePhone) {
          this.logger.warn(
            `Phone sign-in kept the verified phone of userRef=${memberLogRef(userExist._id)}: the signed-in number differs (#3665)`,
          );
        }
        const verifiedPhoneUser =
          isPhoneSignIn && data.phone_number && !signInWouldReplacePhone
            ? (await this.userService.claimVerifiedPhone(
                userExist._id,
                data.phone_number,
                preserveOriginalIdentity && userExist.id_firebase !== data.uid
                  ? data.uid
                  : undefined,
              )) || userExist
            : userExist;

        // email_verified write-back: the token claim proves ownership of the
        // TOKEN's email, so persist it — the doc otherwise stays stale forever
        // for Firebase accounts. Three deliberate limits:
        //   - only when the doc will carry that SAME address after this update
        //     (`email` below is `doc.email || data.email`; an account resolved
        //     by phone/linked-social may hold a different email the claim says
        //     nothing about);
        //   - NEVER downgrade true -> false from a claim: the member may have
        //     verified their address via the OTP flow, which Firebase knows
        //     nothing about — a false/absent claim is "no information", not a
        //     revocation;
        //   - only include the field when it actually changes, so a routine
        //     sign-in does not rewrite the doc.
        //
        // SEC-4: a blank email is filled in only from a token that proves it.
        // Otherwise an unverified password login would claim the address in
        // the UNIQUE `email_1` index on its next sign-in.
        const persistedEmail = verifiedPhoneUser?.email || provenEmail;
        const shouldMarkEmailVerified =
          data.email_verified === true &&
          Boolean(data.email) &&
          persistedEmail === data.email &&
          verifiedPhoneUser?.email_verified !== true;
        // #3670: a blank email filled from this sign-in was attached by a
        // login, not at registration, so it waits before it can prove anything.
        const fillsBlankEmail =
          !verifiedPhoneUser?.email && Boolean(provenEmail);

        const user = await this.userService.update(verifiedPhoneUser._id, {
          ...(shouldMarkEmailVerified ? { email_verified: true } : {}),
          ...(persistedEmail ? { email: persistedEmail } : {}),
          ...(fillsBlankEmail ? { email_linked_at: new Date() } : {}),
          username: verifiedPhoneUser?.username
            ? verifiedPhoneUser?.username
            : data?.twitter
              ? data.twitter.username
              : data?.name || data?.email?.split('@')[0],
          id_twitter:
            verifiedPhoneUser?.id_twitter ||
            (data?.twitter ? data.twitter.id : ''),
          // #4655: never the body's `address`. It is the crypto payout wallet,
          // and only a MiniPay SIWE proof sets it. A Firebase sign-in clears it,
          // as it always has for every first-party client (none sends one).
          address: '',
          id_firebase: preserveOriginalIdentity
            ? verifiedPhoneUser.id_firebase
            : data.uid,
          country: toIso2Server(payload?.country),
          provider: preserveOriginalIdentity
            ? verifiedPhoneUser.provider ||
              (isPhoneSignIn ? 'phone' : data?.firebase?.sign_in_provider)
            : data?.firebase?.sign_in_provider,
        });
        if (user?.disabled) {
          throw new ForbiddenException(
            'This account is disabled. Contact support.',
          );
        }
        const tokens = await this.issueSessionTokens({
          userId: user._id.toString(),
          session_version: readUserSessionVersion(user),
          firebaseId: user.id_firebase,
          passwordLoginId: currentPasswordLoginOf(user),
        });
        return {
          user,
          token: tokens.token,
          refresh_token: tokens.refresh_token,
          is_new_user: false,
          auth_flow: 'login' as const,
        };
      }

      // A staging token never creates an account, so it is refused before any
      // registration branch runs.
      if (viaSecondary) {
        this.logger.warn(
          secondaryLoginLogLine({
            path: 'sign_in',
            outcome: 'refused',
            reason: 'unlinked',
            provider: data.firebase?.sign_in_provider,
          }),
        );
        throw secondaryLoginRefused();
      }

      if (isPhoneSignIn && options.allowPhoneRegistration !== true) {
        throw new UnauthorizedException({
          code: 'PHONE_LINK_REQUIRED',
          message:
            'This phone number is not linked to your GoGoCash account. Sign in with your original method, then link it from Profile.',
        });
      }

      const isPasswordSignIn = data.firebase?.sign_in_provider === 'password';
      if (isPasswordSignIn && options.allowPasswordRegistration !== true) {
        throw new UnauthorizedException({
          code: 'EMAIL_LINK_REQUIRED',
          message:
            'This email is not linked to your GoGoCash account. Sign in with your original method, then link email and password from Profile.',
        });
      }

      // #2816: a login that holds a phone number is a phone login, and the app
      // never adds another method to one. A new account made from such a
      // sign-in would bind a recycled number's old login to an account that
      // the number's next holder then reaches by phone.
      if (
        otherProviderOnPhoneLogin(
          data.firebase?.sign_in_provider,
          data.phone_number,
        )
      ) {
        throw new UnauthorizedException(
          "Your sign-in couldn't be verified. Please sign in again.",
        );
      }

      // #4430: a Firebase login that an account already holds as its linked
      // Google, Facebook or password login (the lookups above search only
      // this token's own field) never becomes a new account. That account
      // would hold it as `id_firebase`, which every sign-in looks up first, so
      // it would capture the holder's sign-in. The case found: an email change
      // retired the old address's password on a uid that is also the member's
      // Google login, and whoever has that password registers with it. Once
      // RETIRED_PASSWORD_UIDS_INDEX_READY is on, a uid an account keeps only in
      // `retired_password_uids` (Google unlinked since) is held too.
      // Refused, not resolved to the holder: resolving would sign the old
      // address's password in to the member's account. Same answer as an
      // address that is on no account.
      if (await this.userService.firebaseLoginHeldByAnyAccount(data.uid)) {
        this.logger.warn(
          'Firebase registration refused: the login is already on an account (#4430)',
        );
        throw new UnauthorizedException({
          code: 'EMAIL_LINK_REQUIRED',
          message:
            'This email is not linked to your GoGoCash account. Sign in with your original method, then link email and password from Profile.',
        });
      }

      // #2816 (founder decision 15): Firebase keeps one login per phone
      // number. A member who once held this number can keep a session for its
      // login after moving to another number and mint new ID tokens for it
      // with no SMS; auth_time stays at that old sign-in. A new account made
      // from such a token would hold the login as id_firebase, and the
      // number's next holder, whose SMS sign-in Firebase returns as the same
      // login, would land in it. So a phone registration needs a sign-in made
      // in the last few minutes, checked before any write. The app asks for a
      // new code; anyone still refused goes to support.
      if (isPhoneSignIn && !freshFirebaseSignIn(data.auth_time, Date.now())) {
        this.logger.warn(
          'Phone registration refused: a new account needs a fresh phone sign-in (#2816)',
        );
        throw phoneSignInStale();
      }

      // Thai majority (Terms §3.1): new accounts only. Existing users above
      // already returned without needing this flag.
      assertAgeAttestedForRegistration(payload?.age_attested);

      const registrationSource = `firebase:${String(
        data.firebase?.sign_in_provider ?? '',
      )}`;
      // The registration-source policy is independent of the task-v2 rollout
      // flag. Existing accounts may continue to log in, but a newly verified
      // identity from an unlisted provider must fail closed in both modes.
      assertRegistrationSourceEnabled(registrationSource);

      const termsAcceptance = await this.registrationTermsAcceptance(payload);
      const newUser = {
        // #4655: a new account starts with no payout wallet. Only a MiniPay
        // SIWE proof sets one; the body's `address` is ignored.
        address: '',
        id_crossmint: '',
        // SEC-4: omitted, not blank, when unproven — `email_1` is UNIQUE sparse.
        // A proven address is marked proven now: the guard's email fallback
        // requires it, and a refresh-token client may never sign in again.
        ...(provenEmail ? { email: provenEmail, email_verified: true } : {}),
        username: data?.twitter
          ? data.twitter.username
          : data?.name || data?.email?.split('@')[0],
        id_twitter: data?.twitter ? data.twitter?.id : '',
        id_firebase: data.uid,
        country: toIso2Server(payload?.country),
        market: payload?.market,
        // OMIT rather than write '' when Firebase supplies no phone_number.
        // `users` carries a UNIQUE index `mobile_1`, and '' is a real value to
        // it: the first account without a phone claims the empty string, then
        // every later signup collides with
        //   E11000 duplicate key ... index: mobile_1 dup key: { mobile: "" }
        // which surfaced as POST /auth/register -> 500 for every non-phone
        // provider. An absent field does not participate in the index.
        ...(data?.phone_number ? { mobile: data.phone_number } : {}),
        ...(isPhoneSignIn && data.phone_number
          ? { verified_phone_e164: data.phone_number }
          : {}),
        // #2816: a phone login can be a recycled number's old login, and the
        // number's previous holder may still hold a Firebase session for it.
        // SEC-7 (here and in the guard) refuses every session of this account
        // made before sessions_revoked_at. The comparison is strict and at
        // whole seconds, so this sign-in and every later one still pass.
        ...(isPhoneSignIn &&
        typeof data.auth_time === 'number' &&
        Number.isFinite(data.auth_time)
          ? { sessions_revoked_at: new Date(data.auth_time * 1000) }
          : {}),
        provider: data?.firebase?.sign_in_provider,
        age_attested_at: new Date(),
        ...termsAcceptance,
      };
      const registration = await this.accountRegistration.registerVerified({
        source: registrationSource,
        user: newUser,
        referral_id: payload?.referral_id,
      });
      const user = registration.user as UserDocument;
      // #2816: a registration that raced another one for the same login gets
      // that account back unchanged (created: false), without the stamp above.
      // Hold this sign-in to that account's SEC-7 stamp as well.
      if (
        registration.created === false &&
        firebaseLoginPredatesRevocation(
          data.auth_time,
          (user as { sessions_revoked_at?: unknown } | undefined)
            ?.sessions_revoked_at,
        )
      ) {
        throw new UnauthorizedException({
          code: 'SESSION_REVOKED',
          message: 'Your session has ended. Please sign in again.',
        });
      }

      if (user?.disabled) {
        throw new ForbiddenException(
          'This account is disabled. Contact support.',
        );
      }
      // #4336 slice C: an account that raced this registration (created:
      // false) can be a merged one; the sign-in then opens the kept account.
      if (registration.created === false) {
        const forwarded = await this.forwardMergedSignIn(user, {
          disabled: () =>
            new ForbiddenException(
              'This account is disabled. Contact support.',
            ),
          authTime: data.auth_time,
          login: firebaseLogin,
        });
        if (forwarded) return forwarded;
      }
      const tokens = await this.issueSessionTokens({
        userId: user._id.toString(),
        session_version: readUserSessionVersion(user),
        firebaseId: user.id_firebase,
        passwordLoginId: currentPasswordLoginOf(user),
      });
      return {
        user,
        token: tokens.token,
        refresh_token: tokens.refresh_token,
        is_new_user: true,
        auth_flow: 'register' as const,
      };
    } catch (error: any) {
      if (error instanceof HttpException) throw error;

      // The identity token was already verified above, so failures here are
      // account-system failures rather than bad credentials.
      this.logger.error(
        `Firebase account sign-in failed: ${error?.message ?? 'unknown error'}`,
        error?.stack,
      );
      throw new InternalServerErrorException(
        "We couldn't finish signing you in. Please try again or contact support.",
      );
    }
  }

  private async findUserByPhone(phoneE164: string) {
    const canonicalUser = await this.userService.findOne({
      verified_phone_e164: phoneE164,
    });
    if (canonicalUser) return canonicalUser;

    for (const mobile of phoneLoginLookupCandidates(phoneE164)) {
      const user = await this.userService.findOne({ mobile });
      if (user) return user;
    }

    return null;
  }

  async signInTelegram(payload: TelegramAuthDto) {
    try {
      // Verify the Telegram-provided HMAC. Without this, anyone can POST
      // an arbitrary identity and impersonate a Telegram-linked user.
      // Also reject stale payloads (>60s) to prevent replay of captured
      // legitimate logins.
      if (!this.getTelegramLoginBotToken()) {
        throw new UnauthorizedException(
          'Telegram login is not configured on this server',
        );
      }
      const valid = await this.verifyTelegramAuth(payload);
      if (!valid) {
        throw new UnauthorizedException('Invalid Telegram signature');
      }
      const authDate = Number(payload.auth_date || 0);
      const ageSeconds = Math.floor(Date.now() / 1000) - authDate;
      if (
        !Number.isFinite(ageSeconds) ||
        ageSeconds < 0 ||
        ageSeconds > TELEGRAM_WIDGET_MAX_AGE_SECONDS
      ) {
        throw new UnauthorizedException('Telegram auth payload expired');
      }

      // Age gate before burn: a missing attestation must not consume a
      // one-use Telegram callback the user can still retry after checking
      // the Terms §3.1 box.
      const existingTelegramUser = await this.userService.findOne({
        id_telegram: payload.id.toString(),
      });
      if (!existingTelegramUser) {
        assertAgeAttestedForRegistration(payload.age_attested);
        await this.registrationTermsAcceptance(payload);
      }

      // SEC-7, as for the Mini App below: a payload signed before the account
      // signed out everywhere must not mint a session in its freshness window.
      // Checked before the burn, so a refusal leaves no trace.
      if (
        existingTelegramUser &&
        firebaseLoginPredatesRevocation(
          authDate,
          (existingTelegramUser as { sessions_revoked_at?: unknown })
            .sessions_revoked_at,
        )
      ) {
        throw new UnauthorizedException({
          code: 'SESSION_REVOKED',
          message: 'Your session has ended. Please sign in again.',
        });
      }

      // Single-use. Freshness only bounds HOW LONG a captured callback stays
      // redeemable; this is what stops it being redeemed TWICE inside that
      // window. Burned after verification (so an unverified payload can never
      // poison the store) and before the session is minted (so the loser of a
      // double-submit gets no token).
      await this.consumeTelegramSignature(
        'widget',
        payload.hash,
        authDate + TELEGRAM_WIDGET_MAX_AGE_SECONDS,
      );

      return await this.finalizeTelegramLogin({
        id: payload.id,
        username: payload.username,
        market: payload.market,
        referral_id: payload.referral_id,
        age_attested: payload.age_attested,
        terms_version: payload.terms_version,
        terms_content_sha256: payload.terms_content_sha256,
        auth_date: authDate,
      });
    } catch (error: any) {
      // Preserve UnauthorizedException / BadRequestException (age gate) so the
      // client sees the real code; wrap anything else in a 401.
      if (
        error instanceof UnauthorizedException ||
        error instanceof BadRequestException ||
        (error instanceof HttpException && error.getStatus() === 428)
      ) {
        throw error;
      }
      throw new UnauthorizedException('Telegram login failed');
    }
  }

  /**
   * Telegram Mini App auto-login. Verifies the raw `initData` query string with
   * the WebAppData-keyed HMAC (see `verifyTelegramInitData`) — this is the
   * algorithm the Login Widget's SHA256(bot_token) secret CANNOT satisfy — then
   * reuses the exact same find-or-create-by-id_telegram + session-mint path as
   * the widget login via {@link finalizeTelegramLogin}.
   *
   * initData carries no email/country (Telegram doesn't share them), so those
   * are left undefined and the shared path falls back accordingly.
   */
  async signInTelegramMiniApp(
    initData: string,
    ageAttested?: boolean,
    termsEvidence: {
      terms_version?: string;
      terms_content_sha256?: string;
    } = {},
    market?: string,
    referral_id?: string,
  ) {
    try {
      const telegramMiniAppBotToken = this.getTelegramMiniAppBotToken();
      if (!telegramMiniAppBotToken) {
        throw new UnauthorizedException(
          'Telegram login is not configured on this server',
        );
      }
      const maxAgeSeconds =
        Number(process.env.TELEGRAM_INITDATA_MAX_AGE_SECONDS) || 86_400;
      const result = verifyTelegramInitData(initData, telegramMiniAppBotToken, {
        maxAgeSeconds,
        futureSkewSeconds: TELEGRAM_INITDATA_FUTURE_SKEW_SECONDS,
      });
      if (!result.valid) {
        throw new UnauthorizedException('Invalid Telegram initData');
      }
      const tgUser = result.user as
        { id?: number | string; username?: string } | null | undefined;
      if (tgUser?.id === undefined || tgUser?.id === null) {
        throw new UnauthorizedException('Invalid Telegram initData');
      }
      // Belt-and-braces: `valid: true` always carries both, but a missing one
      // would mean we cannot pin this redemption, and an auth path must fail
      // closed rather than skip the single-use check.
      if (!result.hash || typeof result.authDate !== 'number') {
        throw new UnauthorizedException('Invalid Telegram initData');
      }

      // Age gate before burn — same rationale as the Widget path.
      const existingTelegramUser = await this.userService.findOne({
        id_telegram: tgUser.id.toString(),
      });
      if (!existingTelegramUser) {
        assertAgeAttestedForRegistration(ageAttested);
        await this.registrationTermsAcceptance(termsEvidence);
      }

      // SEC-7, as for Firebase logins: initData signed before the account
      // signed out everywhere must not mint a session. It stays acceptable
      // for maxAgeSeconds, and the app skips the exchange while a session is
      // stored, so a launch's initData can outlive the revocation unredeemed.
      // auth_date is whole epoch seconds, like Firebase's auth_time. Checked
      // before the burn and every write, so a refusal leaves no trace.
      if (
        existingTelegramUser &&
        firebaseLoginPredatesRevocation(
          result.authDate,
          (existingTelegramUser as { sessions_revoked_at?: unknown })
            .sessions_revoked_at,
        )
      ) {
        throw new UnauthorizedException({
          code: 'SESSION_REVOKED',
          message: 'Your session has ended. Please sign in again.',
        });
      }

      // Same single-use burn as the Widget path, under its own scope so the two
      // HMAC families can never consume each other's slot. The Mini App window
      // is much wider (24h by default), which makes replay protection MORE
      // important here, not less.
      await this.consumeTelegramSignature(
        'miniapp',
        result.hash,
        result.authDate + maxAgeSeconds + TELEGRAM_INITDATA_FUTURE_SKEW_SECONDS,
      );

      return await this.finalizeTelegramLogin({
        id: tgUser.id,
        username: tgUser.username || '',
        market,
        referral_id,
        age_attested: ageAttested,
        ...termsEvidence,
        auth_date: result.authDate,
      });
    } catch (error: any) {
      if (
        error instanceof UnauthorizedException ||
        error instanceof BadRequestException ||
        (error instanceof HttpException && error.getStatus() === 428)
      ) {
        throw error;
      }
      throw new UnauthorizedException('Telegram login failed');
    }
  }

  /**
   * Redeem an ALREADY-VERIFIED Telegram signature exactly once, or refuse.
   *
   * The whole control is the single conditional write below. `findOneAndUpdate`
   * with `upsert: true` + `$setOnInsert` + `returnDocument: 'before'` returns
   * the document as it was BEFORE the operation, so `null` means "this call
   * performed the insert" and anything else means "already redeemed". Reading
   * first and then writing would let two concurrent submissions of the same
   * captured payload both observe "unused" and both mint a session; there is no
   * window here because MongoDB applies the match-and-insert as one operation,
   * and the unique index on `signature_digest` arbitrates the one case an
   * upsert alone cannot (two inserts racing on a digest that exists in
   * neither's snapshot) by failing the loser with a duplicate key.
   *
   * Fails closed: if the store cannot be reached we cannot prove single use, so
   * the login is refused rather than allowed unprotected. That refusal is a
   * 503 (retryable), never the 401 of a used payload (#3670, the #4772 review
   * F2): the step-up proofs and the Telegram link answer it as it is, and the
   * Telegram sign-in routes still answer it as their own 401.
   *
   * @param scope        Namespace keeping Widget, Mini App and (#3670 slice 2b)
   *                     LINE ID-token digests distinct.
   * @param signature    The verified Telegram `hash`, or the verified-claims key
   *                     of a LINE ID token (never stored as-is).
   * @param expiresAtSec Epoch seconds at which this payload stops being fresh.
   */
  private async consumeTelegramSignature(
    scope: 'widget' | 'miniapp' | 'line_id_token',
    signature: string,
    expiresAtSec: number,
  ): Promise<void> {
    if (typeof signature !== 'string' || signature.length === 0) {
      throw new UnauthorizedException('Telegram login failed');
    }

    const digest = crypto
      .createHash('sha256')
      .update(`${scope}:${signature}`)
      .digest('hex');
    const expiresAt = new Date(
      (expiresAtSec + TELEGRAM_AUTH_REPLAY_RETENTION_SLACK_SECONDS) * 1000,
    );

    let priorRedemption: unknown;
    try {
      priorRedemption = await this.telegramAuthReplayModel.findOneAndUpdate(
        { signature_digest: digest },
        { $setOnInsert: { signature_digest: digest, expires_at: expiresAt } },
        { upsert: true, returnDocument: 'before' },
      );
    } catch (error: unknown) {
      if (isDuplicateKeyError(error)) {
        throw new UnauthorizedException(
          'This Telegram sign-in has already been used. Please sign in again.',
        );
      }
      this.logger.error(
        `Telegram replay guard unavailable (${scope}); refusing login`,
      );
      // An outage is not a used payload (#3670, the #4772 review F2): a 503
      // says try again. The step-up proofs and the Telegram link pass it on;
      // the Telegram sign-in routes still answer their own 401.
      throw new ServiceUnavailableException(
        "We couldn't check this sign-in right now. Please try again.",
      );
    }

    if (priorRedemption) {
      throw new UnauthorizedException(
        'This Telegram sign-in has already been used. Please sign in again.',
      );
    }
  }

  /**
   * Shared find-or-create-by-id_telegram + session-mint logic used by BOTH the
   * Login Widget path ({@link signInTelegram}) and the Mini App path
   * ({@link signInTelegramMiniApp}). Callers are responsible for verifying the
   * Telegram signature + auth_date freshness BEFORE calling this, and for
   * burning the payload single-use via {@link consumeTelegramSignature}.
   */
  private async finalizeTelegramLogin(data: {
    id: number | string;
    email?: string;
    username?: string;
    country?: string;
    market?: string;
    referral_id?: string;
    /** Thai majority attestation — required when minting a new account. */
    age_attested?: boolean;
    terms_version?: string;
    terms_content_sha256?: string;
    /**
     * #4336 slice C: the verified payload's `auth_date` (epoch seconds), for
     * SEC-7 against a kept account this sign-in is forwarded to.
     */
    auth_date?: number;
  }) {
    const telegramId = data.id.toString();

    // Duplicate-account preflight (#620B). `findOne` returns an ARBITRARY match,
    // so if two accounts ever bound the same Telegram identity, which one this
    // login lands in — and therefore whose balance the session can spend — would
    // be decided by Mongo's document order. `uniq_user_id_telegram` stops new
    // duplicates; this refuses to authenticate against any that predate the
    // index build, which on hosted databases is a separate operator step.
    const telegramIdHolders = await this.userService.countBy({
      id_telegram: telegramId,
    });
    if (!Number.isInteger(telegramIdHolders)) {
      // Cannot prove the identity is unambiguous → do not sign anyone in.
      throw new UnauthorizedException('Telegram login failed');
    }
    if (telegramIdHolders > 1) {
      this.logger.error(
        `Telegram id is bound to ${telegramIdHolders} accounts; refusing login`,
      );
      throw new UnauthorizedException(
        'This Telegram account is linked to more than one GoGoCash account. Please contact support.',
      );
    }

    let userExist = await this.userService.findOne({
      id_telegram: telegramId,
    });

    // Cross-provider collision guard: if no user matches by Telegram ID
    // but the email matches an existing record from a DIFFERENT provider
    // (Firebase, MiniPay, etc.), refuse to merge silently. An attacker
    // with a Telegram account using the victim's email could otherwise
    // hijack the victim's record. Require the user to verify ownership
    // through the original provider (or an OTP linking flow we don't
    // ship yet) before linking accounts.
    if (!userExist && data.email) {
      const emailMatch = await this.userService.findOne({
        email: data.email,
      });
      const alreadyLinkedToTelegram =
        emailMatch &&
        (emailMatch.id_telegram === telegramId ||
          emailMatch.provider === 'telegram');
      if (emailMatch && !alreadyLinkedToTelegram) {
        throw new UnauthorizedException(
          'An account already exists for this email under a different sign-in method. ' +
            'Please sign in with your original method, then link Telegram from your profile.',
        );
      }
      userExist = emailMatch;
    }

    if (userExist) {
      if (userExist.disabled) {
        throw new UnauthorizedException('Telegram login failed');
      }
      // #4336 slice C: a merged account's Telegram opens the kept account,
      // before any write. Same 401 as a disabled account here (see below).
      const forwarded = await this.forwardMergedSignIn(userExist, {
        disabled: () => new UnauthorizedException('Telegram login failed'),
        authTime: data.auth_date,
      });
      if (forwarded) return forwarded;
      const user = await this.userService.update(userExist._id, {
        email: userExist?.email || data.email,
        username: userExist.username || data?.username || '',
        id_twitter: userExist?.id_twitter || '',
        id_telegram: telegramId,
        address: userExist?.address || '',
        id_firebase: userExist?.id_firebase || `telegram_${data.id}`,
        country: toIso2Server(userExist?.country || data?.country),
        provider: userExist?.provider || 'telegram',
      });
      if (user?.disabled) {
        // Same response as the pre-update disabled check above: the Telegram
        // entry points only surface 401/400/428, so a 403 would be rewrapped.
        throw new UnauthorizedException('Telegram login failed');
      }
      const tokens = await this.issueSessionTokens({
        userId: user._id.toString(),
        session_version: readUserSessionVersion(user),
        firebaseId: user.id_firebase,
      });
      return {
        user,
        token: tokens.token,
        refresh_token: tokens.refresh_token,
        is_new_user: false,
        auth_flow: 'login' as const,
      };
    }
    assertRegistrationSourceEnabled('telegram');
    assertAgeAttestedForRegistration(data.age_attested);
    const termsAcceptance = await this.registrationTermsAcceptance(data);
    const registration = await this.accountRegistration.registerVerified({
      source: 'telegram',
      user: {
        email: data?.email,
        username: data?.username || '',
        id_twitter: userExist?.id_twitter || '',
        id_telegram: telegramId,
        address: '',
        id_firebase: userExist?.id_firebase || `telegram_${data.id}`,
        country: toIso2Server(userExist?.country || data?.country),
        market: data?.market,
        provider: userExist?.provider || 'telegram',
        id_crossmint: userExist?.id_crossmint || '',
        age_attested_at: new Date(),
        ...termsAcceptance,
      },
      referral_id: data.referral_id,
    });
    const user = registration.user as UserDocument;
    if (user?.disabled) {
      throw new UnauthorizedException('Telegram login failed');
    }
    // #4336 review round 1 F3: registration hands back an EXISTING account
    // found by `telegram_<id>` (created: false). It can be a merged one; the
    // sign-in then opens the kept account, as on the Firebase path.
    if (registration.created === false) {
      const forwarded = await this.forwardMergedSignIn(user, {
        disabled: () => new UnauthorizedException('Telegram login failed'),
        authTime: data.auth_date,
      });
      if (forwarded) return forwarded;
    }
    const tokens = await this.issueSessionTokens({
      userId: user._id.toString(),
      session_version: readUserSessionVersion(user),
      firebaseId: user.id_firebase,
    });
    return {
      user,
      token: tokens.token,
      refresh_token: tokens.refresh_token,
      is_new_user: true,
      auth_flow: 'register' as const,
    };
  }

  async verifyTelegramAuth(data: TelegramAuthDto): Promise<boolean> {
    // age_attested / market / referral_id are GoGoCash sibling fields — never
    // part of Telegram's HMAC. Any new sibling field MUST be stripped here or
    // every widget login sending it fails verification.
    const {
      hash,
      age_attested: _ageAttested,
      terms_version: _termsVersion,
      terms_content_sha256: _termsContentSha256,
      market: _market,
      referral_id: _referralId,
      // #4417: the add-sign-in proof is a GoGoCash sibling field too.
      reauth_proof: _reauthProof,
      ...payload
    } = data;
    // Strict form only: a non-canonical hash is refused before it is decoded.
    if (!isTelegramHash(hash)) {
      return false;
    }
    const telegramLoginBotToken = this.getTelegramLoginBotToken();
    if (!telegramLoginBotToken) {
      return false;
    }

    const dataCheckString = Object.keys(payload)
      .filter((key) => payload[key as keyof typeof payload] !== undefined)
      .sort()
      .map((key) => `${key}=${payload[key]}`)
      .join('\n');

    const secretKey = crypto
      .createHash('sha256')
      .update(telegramLoginBotToken)
      .digest();

    const computedHash = crypto
      .createHmac('sha256', secretKey)
      .update(dataCheckString)
      .digest('hex');

    // Constant-time compare prevents timing-side-channel hash recovery.
    if (typeof hash !== 'string' || hash.length !== computedHash.length) {
      return false;
    }
    return crypto.timingSafeEqual(
      Buffer.from(computedHash, 'hex'),
      Buffer.from(hash, 'hex'),
    );
  }

  /**
   * Login Widget verification is independently gated from the Telegram poller.
   * Requiring the dedicated variable prevents a poller-only deployment from
   * accidentally enabling the public Widget authentication endpoint.
   */
  private getTelegramLoginBotToken(): string {
    return this.normalizeTelegramBotToken(process.env.TELEGRAM_LOGIN_BOT_TOKEN);
  }

  /**
   * Mini App initData must be verified by the bot that launched the Mini App.
   * This remains the poller-owned token and never falls back to the Widget
   * verifier token.
   */
  private getTelegramMiniAppBotToken(): string {
    return this.normalizeTelegramBotToken(process.env.TELEGRAM_BOT_TOKEN);
  }

  private normalizeTelegramBotToken(candidate: string | undefined): string {
    const normalized = candidate?.trim();
    return normalized && normalized !== 'PLACEHOLDER' ? normalized : '';
  }

  async signInAi(email: string) {
    try {
      if (!email) return null;
      return await this.userService.findOne({ email });
    } catch {
      // Caller (admin endpoint) only checks Boolean(user); avoid throwing
      // raw upstream errors that could leak internals.
      return null;
    }
  }

  async getProfileByLineId(lineId: string) {
    const res = await this.userService.findOne({
      id_line: lineId,
    });
    return res;
  }

  async getProfileByTelegramId(telegramId: string) {
    const res = await this.userService.findOne({
      id_telegram: telegramId,
    });
    return res;
  }
  /**
   * A Firebase ID token from a phone sign-in (the text-message code), with a
   * well-formed E.164 number. Shared by linking a phone and by proving the
   * current one, so both refuse the same tokens with the same words.
   */
  private async verifyPhoneCodeToken(token: string) {
    let decoded: Awaited<
      ReturnType<ReturnType<typeof getAdminAuth>['verifyIdToken']>
    >;
    try {
      decoded = await verifyFirebaseIdToken(token);
    } catch (error: any) {
      this.logger.warn(
        `Phone verification token failed: ${error?.message ?? 'unknown error'}`,
      );
      throw new UnauthorizedException(
        'Your phone verification expired. Request a new code and try again.',
      );
    }

    if (
      decoded.firebase?.sign_in_provider !== 'phone' ||
      typeof decoded.phone_number !== 'string' ||
      !/^\+[1-9]\d{7,14}$/.test(decoded.phone_number)
    ) {
      throw new BadRequestException(
        'Verify this phone number with a new code before linking it.',
      );
    }
    return decoded as typeof decoded & { phone_number: string };
  }

  /**
   * #3665 step 1 of changing a phone number. The member proves they still hold
   * the CURRENT number with a fresh text-message code (Firebase phone sign-in on
   * the client, verified here) and gets back a short-lived, single-use proof
   * bound to this member and that number. {@link verifyPhone} requires it
   * before a different number replaces the current one.
   *
   * The backend session says who you are; the phone token proves the number.
   * Nothing is written to the account, and no session is minted.
   */
  async proveCurrentPhone(token: string, userId: string, now = new Date()) {
    const decoded = await this.verifyPhoneCodeToken(token);

    const authTimeMs =
      typeof decoded.auth_time === 'number' &&
      Number.isFinite(decoded.auth_time)
        ? decoded.auth_time * 1000
        : Number.NaN;
    if (
      !Number.isFinite(authTimeMs) ||
      now.getTime() - authTimeMs > CURRENT_PHONE_CODE_MAX_AGE_MS
    ) {
      throw new BadRequestException({
        code: 'FRESH_PHONE_CODE_REQUIRED',
        message:
          'Request a new code to your current phone number and try again.',
      });
    }

    const user = await this.requireLinkableUser(userId);
    // SEC-7: a phone login made before sign out everywhere proves nothing now.
    if (
      firebaseLoginPredatesRevocation(
        decoded.auth_time,
        (user as { sessions_revoked_at?: unknown }).sessions_revoked_at,
      )
    ) {
      throw new UnauthorizedException({
        code: 'SESSION_REVOKED',
        message: 'Your session has ended. Please sign in again.',
      });
    }

    // #3665: include a normalised legacy `mobile` so pre-verified_phone rows
    // can prove the number the change-phone sheet already shows.
    const currentPhone = currentPhoneOf(user);
    if (!currentPhone) {
      throw new BadRequestException({
        code: 'NO_CURRENT_PHONE',
        message:
          'This account has no phone number to confirm. Add one from Profile instead.',
      });
    }
    if (currentPhone !== decoded.phone_number) {
      throw new BadRequestException({
        code: 'CURRENT_PHONE_MISMATCH',
        message:
          'Use the code sent to the phone number already on this account.',
      });
    }

    if (!this.reauthProofs) {
      this.logger.error(
        'ReauthProofService is not wired; refusing to issue a phone-change proof',
      );
      throw new ServiceUnavailableException(
        "We couldn't confirm your phone number right now. Please try again.",
      );
    }
    try {
      const { proof, expiresAt } = await this.reauthProofs.issue({
        userId: user._id.toString(),
        purpose: 'phone_change',
        method: 'phone_code',
        subject: currentPhone,
        now,
      });
      return {
        reauth_proof: proof,
        purpose: 'phone_change' as const,
        expires_at: expiresAt.toISOString(),
      };
    } catch (error: any) {
      this.logger.error(
        `Phone-change proof could not be stored: ${error?.name ?? 'unknown error'}`,
      );
      throw new InternalServerErrorException(
        "We couldn't confirm your phone number right now. Please try again.",
      );
    }
  }

  /**
   * #3665 — spend the proof from {@link proveCurrentPhone} before a different
   * number replaces `currentPhone`. Refuses with one response for every
   * failure, and never logs the proof.
   */
  private async spendPhoneChangeProof(
    user: { _id: { toString(): string } },
    currentPhone: string,
    reauthProof: string | undefined,
  ): Promise<void> {
    const proof = typeof reauthProof === 'string' ? reauthProof.trim() : '';
    if (!proof) throw currentPhoneProofRequired();
    if (!this.reauthProofs) {
      this.logger.error(
        'ReauthProofService is not wired; refusing a phone change',
      );
      throw currentPhoneProofRequired();
    }
    const userId = user._id.toString();
    const result = await this.reauthProofs.consume({
      proof,
      userId,
      purpose: 'phone_change',
      subject: currentPhone,
      issuedAfter: sessionsRevokedAtOf(user),
    });
    // `=== false`, not `!result.ok`: the API compiles without strictNullChecks,
    // which only narrows the union on the literal comparison.
    if (result.ok === false) {
      this.logger.warn(
        `Phone change refused for userRef=${memberLogRef(userId)}: ${result.reason}`,
      );
      throw currentPhoneProofRequired();
    }
  }

  /**
   * Link a Firebase-verified phone to the signed-in member.
   *
   * #3665: a member who already has a verified phone must first prove the
   * current number ({@link proveCurrentPhone}) and pass that proof here before
   * a DIFFERENT number replaces it. A member confirming the number they already
   * have needs no proof. A first phone needs no proof, unless
   * PHONE_ADD_STEP_UP_ENABLED=1 (#3670) or ADD_SIGN_IN_STEP_UP_ENABLED=1
   * (#4417): then it needs the single-use `phone_add` proof from
   * {@link proveForSignInAdd}.
   */
  async verifyPhone(token: string, id: string, reauthProof?: string) {
    const decoded = await this.verifyPhoneCodeToken(token);

    // #2816 (review round 1 F1): this binds a phone login and its number to
    // the signed-in account. Firebase keeps one login per number, and a member
    // who once held the number can keep a session for its login and mint
    // tokens with no SMS; auth_time stays at that old sign-in. Linked to any
    // account they control, the number's next holder, whose SMS sign-in
    // returns the same login, would land in that account. So a link needs a
    // sign-in made in the last few minutes, checked before any read, proof or
    // write. 400 FRESH_PHONE_CODE_REQUIRED, as POST /auth/reauth/phone answers
    // a stale code. The app (phoneLink.ts, since July 2026) maps a 400 with
    // this "phone verification" message to "request a new code", never to
    // the expired-session answer it gives an unexplained 401.
    if (!freshFirebaseSignIn(decoded.auth_time, Date.now())) {
      this.logger.warn(
        'Phone link refused: linking a number needs a fresh phone sign-in (#2816)',
      );
      throw new BadRequestException({
        code: 'FRESH_PHONE_CODE_REQUIRED',
        message:
          'Your phone verification expired. Request a new code and try again.',
      });
    }

    try {
      const user = await this.userService.findOne({
        _id: new Types.ObjectId(id),
      });
      if (!user) {
        throw new UnauthorizedException(
          'Your session has expired. Sign in again before linking a phone number.',
        );
      }

      const phoneOwner = await this.findUserByPhone(decoded.phone_number);
      if (phoneOwner && phoneOwner._id.toString() !== user._id.toString()) {
        throw new ConflictException(
          'This phone number is already linked to another account. Use a different number or contact support.',
        );
      }

      // #3665 — checked after the conflict above, so a number that cannot be
      // linked anyway does not burn the member's proof. A normalised legacy
      // `mobile` counts as the current number too, so replacing it needs the
      // same proof as a verified_phone_e164 row.
      const currentPhone = currentPhoneOf(user);
      if (currentPhone && currentPhone !== decoded.phone_number) {
        await this.spendPhoneChangeProof(user, currentPhone, reauthProof);
      } else if (
        !currentPhone &&
        (isPhoneAddStepUpEnabled() || isAddSignInStepUpEnabled())
      ) {
        // #3670 (D19): a first phone adds a sign-in and recovery method, so
        // it needs a fresh proof of the member while either switch is on
        // (#4417's ADD_SIGN_IN_STEP_UP_ENABLED covers every add route).
        // Checked after the conflict above, like #3665, so a number that
        // cannot be linked anyway does not burn the proof.
        await this.spendAddSignInProof(user, 'phone_add', reauthProof);
      }

      // #2803 — the check signed in to Firebase as a login of its own, which
      // holds the number at Google. Keep its id for account erasure.
      const userUpdate = await this.userService.claimVerifiedPhone(
        user._id,
        decoded.phone_number,
        decoded.uid !== user.id_firebase ? decoded.uid : undefined,
      );

      return { uid: decoded.uid, user: userUpdate };
    } catch (error: any) {
      if (error instanceof HttpException) throw error;

      this.logger.error(
        `Phone account linking failed: ${error?.message ?? 'unknown error'}`,
        error?.stack,
      );
      throw new InternalServerErrorException(
        "We couldn't link this phone number right now. Please try again or contact support.",
      );
    }
  }

  /**
   * #3670 (D19) step 1 of adding a first phone (POST /auth/reauth/add-phone):
   * {@link proveForSignInAdd} with the `phone_add` purpose.
   */
  async proveForPhoneAdd(
    input: {
      userId: string;
      tempToken?: string;
      firebaseIdToken?: string;
      telegram?: TelegramReauthDto;
      lineIdToken?: string;
      miniPay?: MiniPayReauthDto;
    },
    now = new Date(),
  ) {
    return this.proveForSignInAdd({ ...input, purpose: 'phone_add' }, now);
  }

  /**
   * #4417 step 1 of adding a sign-in method (#3670 for a first phone): prove
   * it is the member by how they sign in. `firebaseIdToken` is a Firebase
   * sign-in made in the last five minutes through the account's own password,
   * its main Facebook login, or (not for a first phone) a phone sign-up's own
   * phone login with the number the account holds. `tempToken` is POST
   * /auth/email/verify-otp's token for a code to the account's verified
   * email, which is how a Google member proves it. `telegram` (#3670 slice
   * 2a) is a Login Widget result from a fresh confirmation with the account's
   * main Telegram login ({@link proveWithTelegram}). `lineIdToken` (#3670
   * slice 2b) is the ID token of a fresh LINE login with the account's main
   * LINE login ({@link proveWithLine}). `miniPay` (#3670 slice 2c) is a SIWE
   * message and signature by the account's main MiniPay wallet over a nonce
   * from POST /auth/reauth/minipay-nonce ({@link proveWithMiniPay}). Exactly
   * one of them.
   *
   * Returns a single-use, 10-minute proof for `purpose` only: only the add
   * route of that purpose spends it ({@link spendAddSignInProof}). Nothing is
   * written to the account, no session is minted, and no proof, token or
   * email is logged.
   */
  async proveForSignInAdd(
    input: {
      userId: string;
      purpose: AddSignInPurpose;
      tempToken?: string;
      firebaseIdToken?: string;
      telegram?: TelegramReauthDto;
      lineIdToken?: string;
      miniPay?: MiniPayReauthDto;
    },
    now = new Date(),
  ) {
    const purpose = input.purpose;
    if (!(ADD_SIGN_IN_PURPOSES as readonly string[]).includes(purpose)) {
      throw proofPurposeInvalid();
    }
    const idToken =
      typeof input.firebaseIdToken === 'string'
        ? input.firebaseIdToken.trim()
        : '';
    const tempToken =
      typeof input.tempToken === 'string' ? input.tempToken.trim() : '';
    const lineIdToken =
      typeof input.lineIdToken === 'string' ? input.lineIdToken.trim() : '';
    // #3670 slice 2a: a Telegram Login Widget result is a third way in.
    const telegram =
      input.telegram &&
      typeof input.telegram === 'object' &&
      !Array.isArray(input.telegram)
        ? input.telegram
        : undefined;
    // #3670 slice 2c: a MiniPay wallet's SIWE message and signature.
    const miniPay =
      input.miniPay &&
      typeof input.miniPay === 'object' &&
      !Array.isArray(input.miniPay)
        ? input.miniPay
        : undefined;
    let given = 0;
    if (idToken) given += 1;
    if (tempToken) given += 1;
    if (telegram) given += 1;
    if (lineIdToken) given += 1;
    if (miniPay) given += 1;
    if (given !== 1) {
      throw new BadRequestException({
        code: 'PROOF_METHOD_REQUIRED',
        message: 'Confirm it is you with one sign-in method, then try again.',
      });
    }
    // #3670 slice 2: Telegram, LINE and MiniPay proofs count only while a
    // step-up switch is on. Refused here, before the account is read, before
    // any call to LINE and before any nonce is spent.
    if ((telegram || lineIdToken || miniPay) && !reSignInProofsEnabled()) {
      throw proofMethodNotAvailable();
    }

    const user = await this.requireLinkableUser(input.userId);
    const methods = stepUpMethods(user, purpose, now.getTime());
    if (methods.length === 0) throw supportRequired(purpose);
    const revokedAt = (user as { sessions_revoked_at?: unknown })
      .sessions_revoked_at;

    if (telegram) {
      return this.proveWithTelegram(
        user,
        purpose,
        methods,
        telegram,
        revokedAt,
        now,
      );
    }

    if (lineIdToken) {
      return this.proveWithLine(
        user,
        purpose,
        methods,
        lineIdToken,
        revokedAt,
        now,
      );
    }

    if (miniPay) {
      return this.proveWithMiniPay(user, purpose, methods, miniPay, now);
    }

    if (idToken) {
      let decoded: Awaited<
        ReturnType<ReturnType<typeof getAdminAuth>['verifyIdToken']>
      >;
      try {
        decoded = await verifyFirebaseIdToken(idToken);
      } catch (error: unknown) {
        this.logger.warn(
          `Add sign-in (${purpose}) token failed: ${error instanceof Error ? error.name : 'unknown error'}`,
        );
        throw freshReSignInRequired();
      }
      const provider =
        typeof decoded.firebase?.sign_in_provider === 'string'
          ? decoded.firebase.sign_in_provider
          : '';
      // #3670: D19 never approved a Google re-sign-in. A Google member proves
      // it with the code to the verified email instead.
      if (provider === 'google.com') {
        throw new BadRequestException({
          code: 'USE_EMAIL_CODE',
          message:
            purpose === 'phone_add'
              ? 'Google sign-in cannot confirm a phone number. Use the code sent to your verified email instead.'
              : 'Google sign-in cannot confirm it is you. Use the code sent to your verified email instead.',
        });
      }
      // A first phone keeps #3670's list; the other purposes also take a
      // phone sign-up's own phone login (#4417).
      const method = (
        purpose === 'phone_add'
          ? PHONE_ADD_SIGN_IN_METHODS
          : ADD_SIGN_IN_SIGN_IN_METHODS
      ).get(provider);
      const authTimeMs =
        typeof decoded.auth_time === 'number' &&
        Number.isFinite(decoded.auth_time)
          ? decoded.auth_time * 1000
          : Number.NaN;
      // `auth_time` survives ID-token refreshes, so this is the age of the
      // sign-in itself, for a phone login too.
      if (
        !method ||
        typeof decoded.uid !== 'string' ||
        !decoded.uid ||
        !Number.isFinite(authTimeMs) ||
        now.getTime() - authTimeMs > PHONE_ADD_SIGN_IN_MAX_AGE_MS ||
        firebaseLoginPredatesRevocation(decoded.auth_time, revokedAt)
      ) {
        throw freshReSignInRequired();
      }
      if (
        !isOwnFirebaseLogin(user, provider, decoded.uid, decoded.phone_number)
      ) {
        throw reSignInMismatch();
      }
      if (!methods.includes(method)) throw proofMethodNotAvailable();
      return this.issueAddSignInProof(user, purpose, method, now);
    }

    const freshEmailCodeRequired = () =>
      new BadRequestException({
        code: 'FRESH_EMAIL_CODE_REQUIRED',
        message: 'Request a new code to your email and try again.',
      });
    let otp: { email: string; issuedAt?: number };
    try {
      otp = await this.verifyTempToken(tempToken);
    } catch {
      throw freshEmailCodeRequired();
    }
    if (firebaseLoginPredatesRevocation(otp.issuedAt, revokedAt)) {
      throw freshEmailCodeRequired();
    }
    const currentEmail = verifiedEmailOf(user);
    if (!currentEmail) {
      throw new BadRequestException({
        code: 'NO_CURRENT_EMAIL',
        message:
          'This account has no verified email to send a code to. Use another way to confirm it is you.',
      });
    }
    const provenEmail =
      typeof otp.email === 'string' ? otp.email.trim().toLowerCase() : '';
    if (provenEmail !== currentEmail) {
      throw new BadRequestException({
        code: 'CURRENT_EMAIL_MISMATCH',
        message: 'Use the code sent to the email already on this account.',
      });
    }
    if (!methods.includes('email_code')) throw proofMethodNotAvailable();
    return this.issueAddSignInProof(user, purpose, 'email_code', now);
  }

  /**
   * #3670 slice 2a: a Telegram Login Widget result earns the step-1 proof when
   * it is genuine (the HMAC of {@link verifyTelegramAuth}, keyed by
   * TELEGRAM_LOGIN_BOT_TOKEN), its signed `auth_date` is at most
   * TELEGRAM_WIDGET_MAX_AGE_SECONDS (60) old and not in the future, it was
   * signed after the last sign out everywhere, and its `id` is the account's
   * main Telegram login ({@link mainTelegramId}). The widget cannot carry a
   * server nonce, so the signed `auth_date` is the freshness proof. The
   * payload is then burned in the `widget` scope that Telegram sign-in and
   * linking use: one confirmation proves once, and a payload that already
   * signed in or linked proves nothing. Every refusal comes before the burn,
   * and nothing from the payload is logged.
   */
  private async proveWithTelegram(
    user: { _id: { toString(): string } },
    purpose: AddSignInPurpose,
    methods: StepUpMethod[],
    telegram: TelegramReauthDto,
    revokedAt: unknown,
    now: Date,
  ) {
    if (!this.getTelegramLoginBotToken()) {
      this.logger.error(
        `TELEGRAM_LOGIN_BOT_TOKEN is not set; refusing a ${purpose} Telegram proof`,
      );
      throw new ServiceUnavailableException(
        "We couldn't confirm it's you right now. Please try again.",
      );
    }
    const authDate = Number(telegram.auth_date);
    const ageSeconds = Math.floor(now.getTime() / 1000) - authDate;
    if (
      !(await this.verifyTelegramAuth(telegram)) ||
      !Number.isSafeInteger(authDate) ||
      ageSeconds < 0 ||
      ageSeconds > TELEGRAM_WIDGET_MAX_AGE_SECONDS ||
      firebaseLoginPredatesRevocation(authDate, revokedAt)
    ) {
      this.logger.warn(
        `Add sign-in (${purpose}) Telegram proof refused: not genuine or not fresh`,
      );
      throw freshReSignInRequired();
    }
    const telegramId = String(telegram.id ?? '').trim();
    if (telegramId === '' || telegramId !== mainTelegramId(user)) {
      throw reSignInMismatch();
    }
    if (!methods.includes('telegram')) throw proofMethodNotAvailable();
    try {
      await this.consumeTelegramSignature(
        'widget',
        telegram.hash,
        authDate + TELEGRAM_WIDGET_MAX_AGE_SECONDS,
      );
    } catch (error: unknown) {
      if (error instanceof UnauthorizedException) {
        this.logger.warn(
          `Add sign-in (${purpose}) Telegram proof refused: payload already used`,
        );
        throw freshReSignInRequired();
      }
      throw error;
    }
    return this.issueAddSignInProof(user, purpose, 'telegram', now);
  }

  /**
   * #3670 slice 2b: a LINE ID token earns the step-1 proof when LINE verifies
   * it for one of GoGoCash's own LINE channels ({@link verifyLineIdToken}),
   * its `iat` (when LINE minted it; a token refresh never renews it) is at
   * most LINE_ID_TOKEN_MAX_AGE_SECONDS (five minutes) old and at most a
   * minute ahead, it was minted after the last sign out everywhere, and its
   * `sub` is the account's main LINE login ({@link mainLineId}). The installed
   * LINE SDKs cannot carry a server nonce, so the signed `iat` is the
   * freshness proof. The token is burned under `line_id_token` with a key
   * built from the claims LINE verified ({@link lineIdTokenBurnKey}), so every
   * accepted encoding of one token proves once. A LINE access token is never
   * accepted. Every refusal comes before the burn; the token is never logged.
   */
  private async proveWithLine(
    user: { _id: { toString(): string } },
    purpose: AddSignInPurpose,
    methods: StepUpMethod[],
    lineIdToken: string,
    revokedAt: unknown,
    now: Date,
  ) {
    const lineId = mainLineId(user);
    if (lineId === '') throw reSignInMismatch();
    if (!methods.includes('line')) throw proofMethodNotAvailable();
    const claims = await this.verifyLineIdToken(lineIdToken);
    const ageSeconds = Math.floor(now.getTime() / 1000) - claims.iat;
    if (
      ageSeconds > LINE_ID_TOKEN_MAX_AGE_SECONDS ||
      ageSeconds < -LINE_ID_TOKEN_FUTURE_SKEW_SECONDS ||
      firebaseLoginPredatesRevocation(claims.iat, revokedAt)
    ) {
      this.logger.warn(
        `Add sign-in (${purpose}) LINE proof refused: not fresh`,
      );
      throw freshReSignInRequired();
    }
    if (claims.sub !== lineId) throw reSignInMismatch();
    try {
      await this.consumeTelegramSignature(
        'line_id_token',
        lineIdTokenBurnKey(claims),
        claims.iat + LINE_ID_TOKEN_MAX_AGE_SECONDS,
      );
    } catch (error: unknown) {
      if (error instanceof UnauthorizedException) {
        this.logger.warn(
          `Add sign-in (${purpose}) LINE proof refused: token already used`,
        );
        throw freshReSignInRequired();
      }
      throw error;
    }
    return this.issueAddSignInProof(user, purpose, 'line', now);
  }

  /**
   * #3670 slice 2c: step 1a of a MiniPay "prove it's you" (POST
   * /auth/reauth/minipay-nonce). Stores a single-use SIWE nonce in the
   * MiniPay sign-in store (`siwenonces`, five-minute TTL) bound to this
   * member, the account's main MiniPay wallet ({@link mainMiniPayAddress})
   * and one add purpose. Only {@link proveWithMiniPay} spends it: MiniPay
   * sign-in and linking skip every nonce that has a purpose. Refused before
   * the account is read while both step-up switches are off, and refused
   * with nothing stored unless a MiniPay proof counts for this member now.
   * The nonce is never logged.
   */
  async issueMiniPayReauthNonce(
    input: { userId: string; purpose: AddSignInPurpose },
    now = new Date(),
  ): Promise<{ nonce: string }> {
    const purpose = input.purpose;
    if (!(ADD_SIGN_IN_PURPOSES as readonly string[]).includes(purpose)) {
      throw proofPurposeInvalid();
    }
    if (!reSignInProofsEnabled()) throw proofMethodNotAvailable();
    const user = await this.requireLinkableUser(input.userId);
    const methods = stepUpMethods(user, purpose, now.getTime());
    if (methods.length === 0) throw supportRequired(purpose);
    const address = mainMiniPayAddress(user);
    if (address === '' || !methods.includes('minipay')) {
      throw proofMethodNotAvailable();
    }
    // 16 random bytes, 32 lower-case hex characters, as issueSiweNonce.
    const nonce = crypto.randomBytes(16).toString('hex');
    await this.siweNonceModel.create({
      nonce,
      address,
      user_id: new Types.ObjectId(user._id.toString()),
      purpose,
    });
    return { nonce };
  }

  /**
   * #3670 slice 2c: a MiniPay wallet's SIWE (EIP-4361) message and signature
   * earn the step-1 proof when the signature recovers the account's main
   * MiniPay wallet ({@link mainMiniPayAddress}), the message passes the
   * checks MiniPay sign-in makes ({@link validateMiniPaySiweMessage}: this
   * site's domain and https URI, version 1, CHAIN_ID_WITHDRAW_CELO, the same
   * wallet, and an `Issued At` at most five minutes old and at most a minute
   * ahead), and its nonce is one {@link issueMiniPayReauthNonce} stored for
   * this member, wallet and purpose in the last five minutes and after the
   * last sign out everywhere. That nonce is deleted atomically as it is
   * accepted, so one signature proves once: the single-use key is the
   * server's nonce, never the signature (#4582), which ethers accepts in
   * several encodings. Every refusal comes before the nonce is spent; the
   * message, signature, nonce and wallet are never logged.
   */
  private async proveWithMiniPay(
    user: { _id: { toString(): string } },
    purpose: AddSignInPurpose,
    methods: StepUpMethod[],
    miniPay: MiniPayReauthDto,
    now: Date,
  ) {
    const address = mainMiniPayAddress(user);
    if (address === '') throw reSignInMismatch();
    if (!methods.includes('minipay')) throw proofMethodNotAvailable();
    const expectedDomains = (process.env.SIWE_EXPECTED_DOMAIN ?? '')
      .split(',')
      .map((entry) => entry.trim().toLowerCase())
      .filter((entry) => entry.length > 0);
    const expectedChainId = Number(process.env.CHAIN_ID_WITHDRAW_CELO);
    if (
      expectedDomains.length === 0 ||
      !Number.isSafeInteger(expectedChainId) ||
      expectedChainId < 1
    ) {
      this.logger.error(
        `SIWE_EXPECTED_DOMAIN or CHAIN_ID_WITHDRAW_CELO is not set; refusing a ${purpose} MiniPay proof`,
      );
      throw new ServiceUnavailableException(
        "We couldn't confirm it's you right now. Please try again.",
      );
    }
    const message = typeof miniPay.message === 'string' ? miniPay.message : '';
    const signature =
      typeof miniPay.signature === 'string' ? miniPay.signature : '';
    let recovered: string;
    try {
      recovered = ethers.verifyMessage(message, signature);
    } catch {
      this.logger.warn(
        `Add sign-in (${purpose}) MiniPay proof refused: not genuine`,
      );
      throw freshReSignInRequired();
    }
    if (recovered.toLowerCase() !== address) throw reSignInMismatch();
    let nonce: string;
    try {
      nonce = validateMiniPaySiweMessage({
        address,
        expectedChainId,
        expectedDomains,
        message,
        now: now.getTime(),
      }).nonce;
    } catch (error: unknown) {
      if (error instanceof UnauthorizedException) {
        this.logger.warn(
          `Add sign-in (${purpose}) MiniPay proof refused: not fresh or not for this site`,
        );
        throw freshReSignInRequired();
      }
      throw error;
    }
    const revokedAt = sessionsRevokedAtOf(user);
    const oldestAcceptedNonce = new Date(
      Math.max(
        now.getTime() - SIWE_NONCE_TTL_SECONDS * 1000,
        revokedAt?.getTime() ?? 0,
      ),
    );
    let spent: unknown;
    try {
      spent = await this.siweNonceModel.findOneAndDelete({
        nonce,
        address,
        user_id: new Types.ObjectId(user._id.toString()),
        purpose,
        createdAt: { $gte: oldestAcceptedNonce },
      });
    } catch (error: unknown) {
      this.logger.error(
        `MiniPay proof nonce (${purpose}) could not be spent: ${error instanceof Error ? error.name : 'unknown error'}`,
      );
      throw new InternalServerErrorException(
        "We couldn't confirm it's you right now. Please try again.",
      );
    }
    if (!spent) {
      this.logger.warn(
        `Add sign-in (${purpose}) MiniPay proof refused: nonce unknown, spent or expired`,
      );
      throw freshReSignInRequired();
    }
    return this.issueAddSignInProof(user, purpose, 'minipay', now);
  }

  /** Issue the step-1 proof for adding a sign-in method (#3670, #4417); never logs it. */
  private async issueAddSignInProof(
    user: { _id: { toString(): string } },
    purpose: AddSignInPurpose,
    method: StepUpMethod,
    now: Date,
  ) {
    if (!this.reauthProofs) {
      this.logger.error(
        `ReauthProofService is not wired; refusing to issue a ${purpose} proof`,
      );
      throw new ServiceUnavailableException(
        "We couldn't confirm it's you right now. Please try again.",
      );
    }
    const userId = user._id.toString();
    try {
      const { proof, expiresAt } = await this.reauthProofs.issue({
        userId,
        purpose,
        method,
        subject: userId,
        now,
      });
      return {
        reauth_proof: proof,
        purpose,
        expires_at: expiresAt.toISOString(),
      };
    } catch (error: unknown) {
      this.logger.error(
        `Add sign-in proof (${purpose}) could not be stored: ${error instanceof Error ? error.name : 'unknown error'}`,
      );
      throw new InternalServerErrorException(
        "We couldn't confirm it's you right now. Please try again.",
      );
    }
  }

  /**
   * #3670 and #4417: spend the step-1 proof before a sign-in method is added.
   * Only a proof issued to this member for `purpose` passes: unspent,
   * unexpired, and issued after the last sign out everywhere. The status flip
   * in ReauthProofService.consume IS the check, so two requests carrying one
   * proof cannot both pass, and a proof issued for another route never
   * matches (and is not burned). Without a proof, a member with no way to
   * prove it is them is told to contact support (SUPPORT_REQUIRED). One
   * refusal for every other failure; the proof is never logged. The subject
   * is the member id: the proof proves the member, not an identifier the
   * account already holds.
   */
  private async spendAddSignInProof(
    user: { _id: { toString(): string } },
    purpose: AddSignInPurpose,
    reauthProof: string | undefined,
  ): Promise<void> {
    const proof = typeof reauthProof === 'string' ? reauthProof.trim() : '';
    if (!proof) {
      throw stepUpMethods(user, purpose).length === 0
        ? supportRequired(purpose)
        : addProofRequiredFor(purpose);
    }
    if (!this.reauthProofs) {
      this.logger.error(`ReauthProofService is not wired; refusing ${purpose}`);
      throw addProofRequiredFor(purpose);
    }
    const userId = user._id.toString();
    const result = await this.reauthProofs.consume({
      proof,
      userId,
      purpose,
      subject: userId,
      issuedAfter: sessionsRevokedAtOf(user),
    });
    // `=== false`: see spendPhoneChangeProof.
    if (result.ok === false) {
      this.logger.warn(
        `Add sign-in (${purpose}) refused for userRef=${memberLogRef(userId)}: ${result.reason}`,
      );
      throw addProofRequiredFor(purpose);
    }
  }

  /**
   * #4417: while ADD_SIGN_IN_STEP_UP_ENABLED=1, spend the `purpose` proof
   * right before a link writes. Spends nothing while the switch is off.
   */
  private async spendAddSignInProofIfRequired(
    user: { _id: { toString(): string } },
    purpose: AddSignInPurpose,
    reauthProof: string | undefined,
  ): Promise<void> {
    if (!isAddSignInStepUpEnabled()) return;
    await this.spendAddSignInProof(user, purpose, reauthProof);
  }

  /**
   * Attach a verified email + Firebase password credential to the current
   * member. Mirrors {@link verifyPhone}: the backend JWT says who you are;
   * the OTP temp token proves the inbox; the Firebase password token proves
   * the credential. Does not mint a session and does not replace `id_firebase`.
   * #4417: while ADD_SIGN_IN_STEP_UP_ENABLED=1 it also needs an
   * `email_password_link` proof from {@link proveForSignInAdd} (`reauthProof`).
   */
  async linkEmailPassword(
    firebaseIdToken: string,
    userId: string,
    tempToken: string,
    reauthProof?: string,
  ) {
    const otp = await this.verifyTempToken(tempToken);
    const email =
      typeof otp.email === 'string' ? otp.email.trim().toLowerCase() : '';
    if (!email) {
      throw new UnauthorizedException('Invalid or expired temporary token');
    }

    let decoded: Awaited<
      ReturnType<ReturnType<typeof getAdminAuth>['verifyIdToken']>
    >;
    try {
      decoded = await verifyFirebaseIdToken(firebaseIdToken);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'unknown error';
      this.logger.warn(`Email-password link token failed: ${message}`);
      throw new UnauthorizedException(
        'Your email sign-in expired. Verify the email again and create the password again.',
      );
    }

    const tokenEmail =
      typeof decoded.email === 'string'
        ? decoded.email.trim().toLowerCase()
        : '';
    if (
      decoded.firebase?.sign_in_provider !== 'password' ||
      !tokenEmail ||
      tokenEmail !== email
    ) {
      throw new BadRequestException(
        'Create the password for the same email you just verified.',
      );
    }

    const user = await this.requireLinkableUser(userId);

    const existingEmail =
      typeof user.email === 'string' ? user.email.trim().toLowerCase() : '';
    if (
      existingEmail &&
      existingEmail !== email &&
      user.email_verified === true
    ) {
      throw new ConflictException(
        'This account already has a verified email. Sign in with that email, or contact support.',
      );
    }

    // #2804 — any field on another account, not only id_firebase and
    // id_password: one Firebase login can carry a password and Google or
    // Facebook, so the uid may already be another account's social link.
    // (Narrower when the uid is this account's own main login; see
    // firebaseLoginFieldsToCheck.)
    const passwordUid = decoded.uid;
    if (
      await this.userService.firebaseLoginHeldByAnotherAccount(
        user._id,
        passwordUid,
        this.firebaseLoginFieldsToCheck(user, passwordUid, 'id_password'),
      )
    ) {
      throw new ConflictException(
        'This email is already linked to another account. Sign in with that account or use a different email.',
      );
    }

    // #4417: an email and password login is a new sign-in method, so while
    // ADD_SIGN_IN_STEP_UP_ENABLED=1 the link spends an `email_password_link`
    // proof. Checked after every refusal above, so a link that cannot land
    // does not burn it. The link is still stamped `email_linked_at` (#3670
    // option A), so the new email and password prove nothing for 7 days.
    await this.spendAddSignInProofIfRequired(
      user,
      'email_password_link',
      reauthProof,
    );

    const userUpdate = await this.userService.claimVerifiedEmail(
      user._id,
      email,
      passwordUid,
    );
    if (!userUpdate) {
      throw new UnauthorizedException(
        'Your session has expired. Sign in again before linking an email.',
      );
    }
    return {
      uid: passwordUid,
      user: userUpdate,
      // #5726 slice 5.6: whether THIS link is what verified the address, read
      // from the account as it was before the write. The controller starts the
      // welcome email only then, and removes this field from the answer. A
      // member whose address was verified earlier (Google, an earlier code)
      // who now adds a password is not welcomed.
      email_newly_verified: user.email_verified !== true,
    };
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Change email (#3664), the owner-approved three steps:
  //   1. confirm it is you: the account's password, or a code to the CURRENT
  //      email ({@link provePasswordForEmailChange} /
  //      {@link proveCurrentEmail}, each returning a single-use proof);
  //   2. type the new email;
  //   3. a code to the NEW email, then {@link changeEmail} swaps the address
  //      on the same user id, and email sign-in moves to it with the same
  //      password.
  // The proofs live in the shared store from #3665 under `email_change`.
  // ─────────────────────────────────────────────────────────────────────────

  /**
   * #3664 step 1, with a code to the current email. `tempToken` is what
   * POST /auth/email/verify-otp returned for that code (five minutes). The
   * backend session says who you are; the temp token proves the inbox.
   * Nothing is written to the account, and no session is minted.
   */
  async proveCurrentEmail(tempToken: string, userId: string, now = new Date()) {
    const freshCodeRequired = () =>
      new BadRequestException({
        code: 'FRESH_EMAIL_CODE_REQUIRED',
        message: 'Request a new code to your current email and try again.',
      });

    let otp: { email: string; issuedAt?: number };
    try {
      otp = await this.verifyTempToken(tempToken);
    } catch {
      throw freshCodeRequired();
    }

    const user = await this.requireLinkableUser(userId);
    // SEC-7: a code checked before sign out everywhere proves nothing now.
    if (
      firebaseLoginPredatesRevocation(
        otp.issuedAt,
        (user as { sessions_revoked_at?: unknown }).sessions_revoked_at,
      )
    ) {
      throw freshCodeRequired();
    }

    const currentEmail = this.requireCurrentEmail(user);
    const provenEmail =
      typeof otp.email === 'string' ? otp.email.trim().toLowerCase() : '';
    if (provenEmail !== currentEmail) {
      throw new BadRequestException({
        code: 'CURRENT_EMAIL_MISMATCH',
        message: 'Use the code sent to the email already on this account.',
      });
    }

    // #4417: while ADD_SIGN_IN_STEP_UP_ENABLED=1 the email change follows the
    // one step-up rule: a code to an email the session attached in the last 7
    // days proves nothing (#3670 option A), and a member with no proof that
    // counts is told to contact support.
    if (isAddSignInStepUpEnabled()) {
      assertEmailChangeMethod(user, 'email_code', now.getTime());
    }

    return this.issueEmailChangeProof(user, 'email_code', currentEmail, now);
  }

  /**
   * #3664 step 1, with the account's password. `firebaseIdToken` is a Firebase
   * password sign-in the client made moments ago. It must be one of this
   * account's own password logins, made in the last five minutes and after the
   * last sign out everywhere.
   */
  async provePasswordForEmailChange(
    firebaseIdToken: string,
    userId: string,
    now = new Date(),
  ) {
    const freshSignInRequired = () =>
      new BadRequestException({
        code: 'FRESH_PASSWORD_SIGN_IN_REQUIRED',
        message: 'Enter your password again and try again.',
      });

    let decoded: Awaited<
      ReturnType<ReturnType<typeof getAdminAuth>['verifyIdToken']>
    >;
    try {
      decoded = await verifyFirebaseIdToken(firebaseIdToken);
    } catch (error: unknown) {
      this.logger.warn(
        `Email-change password token failed: ${error instanceof Error ? error.name : 'unknown error'}`,
      );
      throw freshSignInRequired();
    }

    const authTimeMs =
      typeof decoded.auth_time === 'number' &&
      Number.isFinite(decoded.auth_time)
        ? decoded.auth_time * 1000
        : Number.NaN;
    if (
      decoded.firebase?.sign_in_provider !== 'password' ||
      typeof decoded.uid !== 'string' ||
      !decoded.uid ||
      !Number.isFinite(authTimeMs) ||
      now.getTime() - authTimeMs > CURRENT_PASSWORD_SIGN_IN_MAX_AGE_MS
    ) {
      throw freshSignInRequired();
    }

    const user = await this.requireLinkableUser(userId);
    if (
      firebaseLoginPredatesRevocation(
        decoded.auth_time,
        (user as { sessions_revoked_at?: unknown }).sessions_revoked_at,
      )
    ) {
      throw freshSignInRequired();
    }

    const currentEmail = this.requireCurrentEmail(user);
    // The account's own password login: linked from Profile, or the one it
    // registered with. A password for some other Firebase login proves nothing
    // about this account.
    const ownLogins = [user.id_password, user.id_firebase]
      .filter((uid): uid is string => typeof uid === 'string')
      .map((uid) => uid.trim())
      .filter(Boolean)
      // #3664: a password login retired by an earlier email change proves
      // nothing about this account any more.
      .filter((uid) => !passwordSignInRetired(user, uid, 'password'));
    if (!ownLogins.includes(decoded.uid)) {
      throw new BadRequestException({
        code: 'CURRENT_PASSWORD_MISMATCH',
        message: 'Use the password for this account.',
      });
    }

    // #4417: while ADD_SIGN_IN_STEP_UP_ENABLED=1 the email change follows the
    // one step-up rule, and the password must be the account's own password
    // login the way a sign-in resolves it: once `id_password` is set only
    // that login counts, as for a first phone.
    if (isAddSignInStepUpEnabled()) {
      assertEmailChangeMethod(user, 'password', now.getTime());
      if (!isOwnFirebaseLogin(user, 'password', decoded.uid)) {
        throw proofMethodNotAvailable();
      }
    }

    return this.issueEmailChangeProof(user, 'password', currentEmail, now);
  }

  /**
   * #3664 step 3: put the NEW email on the same account.
   *
   * - `tempToken` proves the new inbox (POST /auth/email/verify-otp).
   * - `reauthProof` is the step-1 proof; it is spent here, once.
   * - `firebaseIdToken` is a Firebase password login for the new address. It
   *   is required when email-password sign-in reaches this account today, so
   *   that sign-in moves to the new address; optional otherwise (it then adds
   *   one, as linking an email does).
   *
   * Refusals are 400 with a `code`, except an address or password login held
   * by another account (409). The proof is spent only after those checks, so a
   * refused address does not burn it. Never logs the proof, a token or an
   * email.
   */
  async changeEmail(input: {
    userId: string;
    tempToken: string;
    reauthProof?: string;
    firebaseIdToken?: string;
  }) {
    const newEmailCodeRequired = () =>
      new BadRequestException({
        code: 'NEW_EMAIL_CODE_REQUIRED',
        message: 'Verify the new email with a new code and try again.',
      });
    const newEmailPasswordRequired = () =>
      new BadRequestException({
        code: 'NEW_EMAIL_PASSWORD_REQUIRED',
        message:
          'Set your password for the new email you just verified, then try again.',
      });
    const alreadyLinked = () =>
      new ConflictException({
        code: 'EMAIL_ALREADY_LINKED',
        message:
          'This email is already linked to another account. Sign in with that account or use a different email.',
      });

    let otp: { email: string };
    try {
      otp = await this.verifyTempToken(input.tempToken);
    } catch {
      throw newEmailCodeRequired();
    }
    const newEmail =
      typeof otp.email === 'string' ? otp.email.trim().toLowerCase() : '';
    if (!newEmail) throw newEmailCodeRequired();

    const user = await this.requireLinkableUser(input.userId);
    const currentEmail = this.requireCurrentEmail(user);
    if (newEmail === currentEmail) {
      throw new BadRequestException({
        code: 'EMAIL_UNCHANGED',
        message: 'This is already the email on your account.',
      });
    }

    // The password login for the new address, when there is one.
    const idToken =
      typeof input.firebaseIdToken === 'string'
        ? input.firebaseIdToken.trim()
        : '';
    let passwordUid = '';
    if (idToken) {
      let decoded: Awaited<
        ReturnType<ReturnType<typeof getAdminAuth>['verifyIdToken']>
      >;
      try {
        decoded = await verifyFirebaseIdToken(idToken);
      } catch (error: unknown) {
        this.logger.warn(
          `Email-change new password token failed: ${error instanceof Error ? error.name : 'unknown error'}`,
        );
        throw newEmailPasswordRequired();
      }
      const tokenEmail =
        typeof decoded.email === 'string'
          ? decoded.email.trim().toLowerCase()
          : '';
      if (
        decoded.firebase?.sign_in_provider !== 'password' ||
        typeof decoded.uid !== 'string' ||
        !decoded.uid ||
        tokenEmail !== newEmail
      ) {
        throw newEmailPasswordRequired();
      }
      passwordUid = decoded.uid;
    } else if (hasPasswordLogin(user)) {
      throw newEmailPasswordRequired();
    }

    // SEC-4 / #2804: never attach an address or a login another account holds.
    // Checked before the proof is spent, and only after the new inbox was
    // proven, so only the inbox owner learns the address is taken.
    const emailOwner = await this.userService.findOne({ email: newEmail });
    if (emailOwner && emailOwner._id.toString() !== user._id.toString()) {
      throw alreadyLinked();
    }
    if (
      passwordUid &&
      (await this.userService.firebaseLoginHeldByAnotherAccount(
        user._id,
        passwordUid,
        this.firebaseLoginFieldsToCheck(user, passwordUid, 'id_password'),
      ))
    ) {
      throw alreadyLinked();
    }

    await this.spendEmailChangeProof(user, currentEmail, input.reauthProof);

    // Compare-and-set on the stored address the proof was issued for.
    const updated = await this.userService.replaceVerifiedEmail(
      user._id,
      user.email,
      newEmail,
      passwordUid || undefined,
      // #3664: the old address's password logins, read before the swap.
      oldPasswordLoginsOf(user, passwordUid),
      // #4430 item 2: the same write ends every session of the account; the
      // route hands the device that made the change a fresh pair.
      new Date(),
    );
    if (!updated) {
      this.logger.warn(
        `Email change refused for userRef=${memberLogRef(user._id)}: the email changed during the request`,
      );
      throw currentEmailProofRequired();
    }
    return { user: updated };
  }

  /**
   * #4430 item 2 (founder decision "other devices"): POST /auth/email/change.
   * `changeEmail` ends every session of the account in the same write as the
   * change; this then hands the device that made it a fresh access and
   * refresh token at the new session_version, with the claims a sign-in
   * gives, so only the OTHER devices sign in again. An app build that ignores
   * the pair is signed out at its next request, like the other devices.
   */
  async changeEmailKeepingThisSession(input: {
    userId: string;
    tempToken: string;
    reauthProof?: string;
    firebaseIdToken?: string;
  }) {
    const { user } = await this.changeEmail(input);
    const tokens = await this.issueSessionTokens({
      userId: user._id.toString(),
      session_version: readUserSessionVersion(user),
      firebaseId: String(user.id_firebase ?? ''),
      passwordLoginId: currentPasswordLoginOf(user),
    });
    return { user, token: tokens.token, refresh_token: tokens.refresh_token };
  }

  /** The account's verified email, or a 400 NO_CURRENT_EMAIL refusal. */
  private requireCurrentEmail(user: unknown): string {
    const currentEmail = verifiedEmailOf(user);
    if (!currentEmail) {
      // #3670 — nothing to change and nothing to confirm with. Members with no
      // verified email add one from Profile (POST /auth/link/email-password)
      // instead; "prove it's you" for members with no email, phone or password
      // waits on the founder's sign-off in #3670.
      throw new BadRequestException({
        code: 'NO_CURRENT_EMAIL',
        message:
          'This account has no verified email to change. Add one from Profile instead.',
      });
    }
    return currentEmail;
  }

  /** Issue the step-1 proof for an email change; never logs it. */
  private async issueEmailChangeProof(
    user: { _id: { toString(): string } },
    method: 'email_code' | 'password',
    currentEmail: string,
    now: Date,
  ) {
    const unavailable = () =>
      new ServiceUnavailableException(
        "We couldn't confirm it's you right now. Please try again.",
      );
    if (!this.reauthProofs) {
      this.logger.error(
        'ReauthProofService is not wired; refusing to issue an email-change proof',
      );
      throw unavailable();
    }
    try {
      const { proof, expiresAt } = await this.reauthProofs.issue({
        userId: user._id.toString(),
        purpose: 'email_change',
        method,
        subject: currentEmail,
        now,
      });
      return {
        reauth_proof: proof,
        purpose: 'email_change' as const,
        expires_at: expiresAt.toISOString(),
      };
    } catch (error: unknown) {
      this.logger.error(
        `Email-change proof could not be stored: ${error instanceof Error ? error.name : 'unknown error'}`,
      );
      throw new InternalServerErrorException(
        "We couldn't confirm it's you right now. Please try again.",
      );
    }
  }

  /**
   * Spend the step-1 proof before `currentEmail` is replaced. One refusal for
   * every failure; the proof is never logged.
   */
  private async spendEmailChangeProof(
    user: { _id: { toString(): string } },
    currentEmail: string,
    reauthProof: string | undefined,
  ): Promise<void> {
    const proof = typeof reauthProof === 'string' ? reauthProof.trim() : '';
    if (!proof) throw currentEmailProofRequired();
    if (!this.reauthProofs) {
      this.logger.error(
        'ReauthProofService is not wired; refusing an email change',
      );
      throw currentEmailProofRequired();
    }
    const userId = user._id.toString();
    const result = await this.reauthProofs.consume({
      proof,
      userId,
      purpose: 'email_change',
      subject: currentEmail,
      issuedAfter: sessionsRevokedAtOf(user),
    });
    // `=== false`: see spendPhoneChangeProof.
    if (result.ok === false) {
      this.logger.warn(
        `Email change refused for userRef=${memberLogRef(userId)}: ${result.reason}`,
      );
      throw currentEmailProofRequired();
    }
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Social account linking (Profile → "Link to your Social Media")
  //
  // Every method below is authenticated as an EXISTING member: the backend JWT
  // says who you are, the provider credential proves you own the identity being
  // attached. That split is the whole security model — same shape as
  // {@link verifyPhone} — and it is why none of these mint a session.
  // ─────────────────────────────────────────────────────────────────────────

  /** Resolve the authenticated member, or fail closed. */
  private async requireLinkableUser(userId: string) {
    if (!Types.ObjectId.isValid(userId ?? '')) {
      throw new UnauthorizedException(
        'Your session has expired. Sign in again before linking an account.',
      );
    }
    const user = await this.userService.findOne({
      _id: new Types.ObjectId(userId),
    });
    if (!user) {
      throw new UnauthorizedException(
        'Your session has expired. Sign in again before linking an account.',
      );
    }
    if (user.disabled) {
      throw new ForbiddenException(
        'This account is disabled. Contact support.',
      );
    }
    return user;
  }

  private socialLinkSummary(user: {
    id_firebase?: string;
    provider?: string;
    verified_phone_e164?: string;
    id_google?: string;
    id_facebook?: string;
    id_line?: string;
    id_telegram?: string;
  }) {
    const methods = listUsableSignInMethods(user);
    return {
      // Booleans only: the app needs "is this linked", never the provider id of
      // an account it is not currently authenticating with.
      links: {
        google:
          Boolean(user.id_google) || isPrimarySignInProvider(user, 'google'),
        facebook:
          Boolean(user.id_facebook) ||
          isPrimarySignInProvider(user, 'facebook'),
        line: Boolean(user.id_line),
        telegram: Boolean(user.id_telegram),
      },
      can_unlink: {
        google: evaluateSocialUnlink(user, 'google').allowed,
        facebook: evaluateSocialUnlink(user, 'facebook').allowed,
        line: evaluateSocialUnlink(user, 'line').allowed,
        telegram: evaluateSocialUnlink(user, 'telegram').allowed,
      },
      sign_in_methods: methods,
    };
  }

  /** GET /auth/social-links — what the Profile section renders from. */
  async getSocialLinks(userId: string) {
    const user = await this.requireLinkableUser(userId);
    return {
      ...this.socialLinkSummary(user),
      // #4417: the proofs that count for this member now, so the app offers
      // only those at step 1, or the support path when there are none.
      step_up_methods: stepUpMethods(user, 'social_link'),
    };
  }

  /**
   * Which fields of other accounts to search for a Firebase login this account
   * is linking (#2804): every field that holds one — unless it is already this
   * account's main login. Sign-in matches `id_firebase` before any other field,
   * so this account owns that login, and a stale copy of the uid in another
   * account's link field (which the same-field check used to allow) must not
   * block it. Another account's `id_firebase` still does, and so does a holder
   * of the field being written; link paths never write `id_firebase`, so no
   * stale copy can sit there.
   */
  private firebaseLoginFieldsToCheck(
    user: { id_firebase?: string },
    firebaseUid: string,
    field: FirebaseLoginField,
  ): readonly FirebaseLoginField[] {
    return user.id_firebase?.trim() === firebaseUid
      ? ['id_firebase', field]
      : FIREBASE_LOGIN_FIELDS;
  }

  /**
   * Whether another account already holds this identity: for Google and
   * Facebook in the Firebase login fields, for LINE and Telegram in its own.
   */
  private async identityHeldByAnotherAccount(
    user: { _id: Types.ObjectId; id_firebase?: string },
    field: (typeof SOCIAL_IDENTITY_FIELDS)[LinkableSocialProvider],
    identity: string,
  ): Promise<boolean> {
    if (field === 'id_google' || field === 'id_facebook') {
      return this.userService.firebaseLoginHeldByAnotherAccount(
        user._id,
        identity,
        this.firebaseLoginFieldsToCheck(user, identity, field),
      );
    }
    const holders = await this.userService.countBy({ [field]: identity });
    if (!Number.isInteger(holders)) {
      throw new InternalServerErrorException(
        "We couldn't link this account right now. Please try again.",
      );
    }
    return holders > 0;
  }

  /**
   * Attach a verified provider identity to the authenticated account.
   *
   * For the field being written, the unique partial index on each `id_*`
   * field is the real arbiter (two replicas can both read "free"); the lookup
   * runs first only so the common case gets a specific message instead of a
   * duplicate-key conflict.
   *
   * A Google or Facebook identity is a Firebase uid, and another account can
   * hold that uid in a DIFFERENT field — as its main `id_firebase`, its
   * email-password login, or its link under the other provider. No index sees
   * that, so for those two the lookup is the only guard, and it covers every
   * Firebase login field (#2804) — fewer when the uid is already this account's
   * main login, see {@link firebaseLoginFieldsToCheck}. LINE and Telegram ids
   * are not Firebase uids and only need their own field.
   */
  private async attachSocialIdentity(
    userId: string,
    provider: LinkableSocialProvider,
    identity: string,
    reauthProof?: string,
    // Awaited after the refusals and the proof spend, and before the write.
    // Telegram burns its widget payload here, so a link that cannot land or
    // still needs a proof keeps the payload for the retry, and burning before
    // the write means one payload writes at most once.
    beforeClaim?: () => Promise<void>,
  ) {
    const trimmedIdentity = identity?.trim() ?? '';
    if (!trimmedIdentity) {
      throw new BadRequestException(
        "We couldn't read that account. Start the linking step again.",
      );
    }

    const user = await this.requireLinkableUser(userId);
    const field = SOCIAL_IDENTITY_FIELDS[provider];
    const current = (user as unknown as Record<string, unknown>)[field];

    // A Google/Facebook-primary account is already linked through id_firebase,
    // even when the legacy mirror field was never written. Treat the same uid as
    // idempotent and refuse a different identity rather than giving one provider
    // two independent sign-in identities on the same member.
    if (isPrimarySignInProvider(user, provider)) {
      if (user.id_firebase?.trim() === trimmedIdentity) {
        return {
          provider,
          already_linked: true,
          ...this.socialLinkSummary(user),
        };
      }
      throw new ConflictException({
        code: 'SOCIAL_LINK_DIFFERENT_ACCOUNT_LINKED',
        message: `A different ${provider} account is already linked to your profile.`,
      });
    }

    // Idempotent: re-tapping Link after a slow response must not 409.
    if (current === trimmedIdentity) {
      return {
        provider,
        already_linked: true,
        ...this.socialLinkSummary(user),
      };
    }
    if (typeof current === 'string' && current.trim()) {
      throw new ConflictException({
        code: 'SOCIAL_LINK_DIFFERENT_ACCOUNT_LINKED',
        message: `A different ${provider} account is already linked to your profile. Unlink it first, then link the new one.`,
      });
    }

    if (await this.identityHeldByAnotherAccount(user, field, trimmedIdentity)) {
      throw new ConflictException({
        code: 'SOCIAL_LINK_IDENTITY_TAKEN',
        message:
          'This account is already linked to another GoGoCash member. Sign in with that account, or unlink it there first.',
      });
    }

    // #4417: a login linked from Profile is a new sign-in method, so while
    // ADD_SIGN_IN_STEP_UP_ENABLED=1 it spends the proof of its own route:
    // `social_link` (Google, Facebook), `line_link` or `telegram_link`.
    // Checked after every refusal above, so a link that cannot land does not
    // burn it, and a re-tap of a link that already landed needs none.
    await this.spendAddSignInProofIfRequired(
      user,
      SOCIAL_LINK_PURPOSES[provider],
      reauthProof,
    );
    await beforeClaim?.();

    const updated = await this.userService.claimSocialIdentity(
      user._id,
      field,
      trimmedIdentity,
    );
    if (!updated) {
      throw new InternalServerErrorException(
        "We couldn't link this account right now. Please try again.",
      );
    }

    return {
      provider,
      already_linked: false,
      ...this.socialLinkSummary(updated),
    };
  }

  /**
   * Link a Google or Facebook identity, proved by a Firebase ID token from the
   * client-side provider popup.
   *
   * Stored in `id_google` / `id_facebook` rather than `id_firebase`: that field
   * is single-valued and unique, and already holds whatever credential the
   * member registered with. `signInFirebase` resolves both fields, so the link
   * becomes a working sign-in method rather than a decoration.
   *
   * #4417: while ADD_SIGN_IN_STEP_UP_ENABLED=1 it also needs a `social_link`
   * proof from {@link proveForSignInAdd} (`reauthProof`).
   */
  async linkFirebaseSocialIdentity(
    token: string,
    userId: string,
    reauthProof?: string,
  ) {
    let decoded: Awaited<
      ReturnType<ReturnType<typeof getAdminAuth>['verifyIdToken']>
    >;
    try {
      decoded = await verifyFirebaseIdToken(token);
    } catch (error: any) {
      this.logger.warn(
        `Social link token failed: ${error?.message ?? 'unknown error'}`,
      );
      throw new UnauthorizedException(
        "We couldn't verify that account. Start the linking step again.",
      );
    }

    const provider = firebaseSocialProviderFromSignInProvider(
      decoded?.firebase?.sign_in_provider,
    );
    if (!provider || !decoded?.uid) {
      throw new BadRequestException({
        code: 'SOCIAL_LINK_PROVIDER_MISMATCH',
        message:
          'Only Google and Facebook can be linked this way. Use the matching option on your profile.',
      });
    }

    return this.attachSocialIdentity(
      userId,
      provider,
      decoded.uid,
      reauthProof,
    );
  }

  /**
   * Link a LINE identity. Mirrors {@link signInLine}'s verification exactly —
   * channel-scoped token, then profile lookup to prove the token belongs to the
   * claimed LINE user id — because a link is an identity claim of the same
   * weight as a login.
   */
  async linkLineIdentity(payload: {
    userId: string;
    accessToken?: string;
    idLine: string;
    reauthProof?: string;
  }) {
    if (!payload.accessToken) {
      throw new UnauthorizedException(
        'Your LINE session is missing. Start LINE linking again.',
      );
    }

    const verifiedLineToken = await this.verifyLineAccessToken(
      payload.accessToken,
    );
    this.assertLineTokenChannel(verifiedLineToken?.client_id, {
      mismatch:
        "We couldn't verify this LINE session. Start LINE linking again.",
      unavailable: 'LINE linking is not configured. Please try again later.',
    });

    const lineProfile = await this.getLineProfile(payload.accessToken);
    if (!lineProfile?.userId || lineProfile.userId !== payload.idLine) {
      throw new UnauthorizedException(
        "We couldn't verify this LINE account. Start LINE linking again.",
      );
    }

    return this.attachSocialIdentity(
      payload.userId,
      'line',
      payload.idLine,
      payload.reauthProof,
    );
  }

  /**
   * Link a Telegram identity from a Login Widget callback.
   *
   * Verifies the HMAC and the freshness window, then burns the signature under
   * the SAME `widget` scope the login path uses, so one captured callback cannot
   * be redeemed twice, as a login and then again as a link. The burn comes only
   * after every refusal and the proof spend, and before the write, so a link
   * that is refused keeps its payload usable for the retry.
   */
  async linkTelegramIdentity(payload: {
    userId: string;
    telegram: TelegramAuthDto;
    reauthProof?: string;
  }) {
    if (!this.getTelegramLoginBotToken()) {
      throw new ServiceUnavailableException(
        'Telegram linking is not configured on this server',
      );
    }
    const valid = await this.verifyTelegramAuth(payload.telegram);
    if (!valid) {
      throw new UnauthorizedException('Invalid Telegram signature');
    }
    const authDate = Number(payload.telegram.auth_date || 0);
    const ageSeconds = Math.floor(Date.now() / 1000) - authDate;
    if (
      !Number.isFinite(ageSeconds) ||
      ageSeconds < 0 ||
      ageSeconds > TELEGRAM_WIDGET_MAX_AGE_SECONDS
    ) {
      throw new UnauthorizedException('Telegram auth payload expired');
    }

    return this.attachSocialIdentity(
      payload.userId,
      'telegram',
      payload.telegram.id.toString(),
      payload.reauthProof,
      () =>
        this.consumeTelegramSignature(
          'widget',
          payload.telegram.hash,
          authDate + TELEGRAM_WIDGET_MAX_AGE_SECONDS,
        ),
    );
  }

  /**
   * Remove a linked social identity.
   *
   * Refuses when it would leave the member with no way back in, and when the
   * provider IS the account's primary Firebase credential (clearing the link
   * field would report success while that sign-in kept working). See
   * `social-link-policy.ts`.
   */
  async unlinkSocialIdentity(userId: string, provider: LinkableSocialProvider) {
    const user = await this.requireLinkableUser(userId);
    const decision = evaluateSocialUnlink(user, provider);

    // Machine codes as well as prose: the client renders a DIFFERENT message for
    // each refusal, and matching on prose would break the moment the copy is
    // reworded or translated.
    if (!decision.allowed) {
      if (decision.reason === 'not-linked') {
        throw new BadRequestException({
          code: 'SOCIAL_UNLINK_NOT_LINKED',
          message: `No ${provider} account is linked to your profile.`,
        });
      }
      if (decision.reason === 'primary-method') {
        throw new ConflictException({
          code: 'SOCIAL_UNLINK_PRIMARY_METHOD',
          message: `${provider} is how this account signs in, so it cannot be unlinked. Add another sign-in method first, or contact support.`,
        });
      }
      throw new ConflictException({
        code: 'SOCIAL_UNLINK_LAST_METHOD',
        message:
          'This is the only way you can sign in, so it cannot be unlinked. Add another sign-in method first.',
      });
    }

    const updated = await this.userService.releaseSocialIdentity(
      user._id,
      SOCIAL_IDENTITY_FIELDS[provider],
    );
    if (!updated) {
      throw new InternalServerErrorException(
        "We couldn't unlink this account right now. Please try again.",
      );
    }

    return { provider, unlinked: true, ...this.socialLinkSummary(updated) };
  }

  // ── MiniPay (partner) identity link/unlink ────────────────────────────────
  //
  // Sibling to the social-identity path above, but on its own SIWE-verified
  // route because MiniPay is a PARTNER provider (see LINKABLE_SOCIAL_PROVIDERS
  // docstring in social-link-policy.ts). Adding it to the generic link paths
  // would bypass the SIWE nonce + domain-binding checks that make wallet
  // proofs replay-safe.

  private async findMiniPayIdentityOwner(address: string) {
    if (!this.userIdentityService) return null;
    return this.userIdentityService.findByProviderExternal(
      'minipay',
      address.toLowerCase(),
    );
  }

  /**
   * #4617: the wallets of the member's own active MiniPay `user_identities`
   * rows, found by account. `User.address` cannot say which wallets still
   * sign in with the read canary on: a Firebase sign-in blanks it, and linking
   * a second wallet from Profile overwrites it while the first row stays
   * active. A failed read is a 503, because the unlink could not tell what it
   * would leave signing in.
   */
  private async ownMiniPayWallets(userId: Types.ObjectId): Promise<string[]> {
    if (!this.userIdentityService) return [];
    let rows: Array<{ provider?: unknown; external_user_id?: unknown }>;
    try {
      rows = await this.userIdentityService.listForUser(userId);
    } catch (error) {
      this.logger.warn(
        `MiniPay unlink identity lookup failed for userRef=${memberLogRef(userId)}: ${error instanceof Error ? error.name : 'unknown error'}`,
      );
      throw new ServiceUnavailableException(
        "We couldn't unlink your MiniPay wallet right now. Please try again.",
      );
    }
    return rows
      .filter((row) => row.provider === 'minipay')
      .map((row) => String(row.external_user_id ?? '').trim())
      .filter((wallet) => wallet.length > 0);
  }

  /**
   * Reads plain fields only, so it takes a hydrated document or the plain
   * row `UserService.findOne` answers (#6399 Part 7a).
   */
  private miniPayLinkSummary(
    user: Pick<
      UserDocument,
      | 'id_firebase'
      | 'provider'
      | 'verified_phone_e164'
      | 'id_google'
      | 'id_facebook'
      | 'id_line'
      | 'id_telegram'
      | 'address'
    >,
    hasIdentity: boolean,
  ) {
    // Kept boolean-only to match the social link shape and to avoid leaking
    // wallet address details in an envelope that gets rendered client-side.
    const decision = evaluateMiniPayUnlink(
      {
        id_firebase: user.id_firebase,
        provider: user.provider,
        verified_phone_e164: user.verified_phone_e164,
        id_google: user.id_google,
        id_facebook: user.id_facebook,
        id_line: user.id_line,
        id_telegram: user.id_telegram,
        address: user.address,
      },
      hasIdentity,
    );
    const walletPresent = hasIdentity || Boolean(user.address?.trim());
    return {
      linked: walletPresent,
      is_primary_sign_in: isMiniPayPrimaryAccount({
        id_firebase: user.id_firebase,
      }),
      can_unlink: decision.allowed,
    };
  }

  /**
   * Attach a MiniPay wallet to the authenticated account.
   *
   * The SIWE proof is exactly what `signInMiniPaySiwe` verifies: signature
   * recovers the address, `Issued At` is fresh, the message's domain +
   * chain_id match this environment, and the single-use nonce is consumed
   * atomically. Only then is the wallet mirrored into `user_identities` (the
   * source of truth downstream partner services join on) and — as a
   * dual-write, per Phase 11 canary policy — reflected onto `User.address`.
   *
   * Refuses when the wallet is currently owned by a different member: the
   * partial unique index on `user_identities.(provider, external_user_id)`
   * arbitrates the race, but the check-first branch returns a nicer error
   * for the common non-racing case.
   */
  async linkMiniPayIdentity(userId: string, payload: MiniPaySiweLinkDto) {
    assertMiniPayEnabled();
    if (!this.userIdentityService) {
      // Fail loud: the identity registry is required for the money-path
      // guarantees this endpoint promises. A silent no-op would create the
      // impression the wallet was linked while partner ingestion still
      // quarantines its events.
      throw new ServiceUnavailableException(
        'Wallet linking is not configured on this environment.',
      );
    }

    const user = await this.requireLinkableUser(userId);
    const { address, message, signature } = payload;

    let recovered: string;
    try {
      recovered = ethers.verifyMessage(message, signature);
    } catch {
      throw new UnauthorizedException(
        "We couldn't verify your wallet. Please reconnect your wallet and try again.",
      );
    }
    if (recovered.toLowerCase() !== address.toLowerCase()) {
      throw new UnauthorizedException('Signature does not match address');
    }

    const expectedDomains = (process.env.SIWE_EXPECTED_DOMAIN ?? '')
      .split(',')
      .map((entry) => entry.trim().toLowerCase())
      .filter((entry) => entry.length > 0);
    if (expectedDomains.length === 0) {
      throw new ServiceUnavailableException(
        'Wallet linking is not configured on this environment.',
      );
    }
    const expectedChainId = Number(process.env.CHAIN_ID_WITHDRAW_CELO);
    if (!Number.isSafeInteger(expectedChainId) || expectedChainId < 1) {
      throw new ServiceUnavailableException(
        'Wallet linking is not configured on this environment.',
      );
    }
    const { nonce } = validateMiniPaySiweMessage({
      address,
      expectedChainId,
      expectedDomains,
      message,
    });

    // Single-use nonce burn, address-bound. Same primitives as the sign-in
    // path so a nonce issued for wallet A cannot be replayed here to link
    // wallet B onto the authenticated account.
    const oldestAcceptedNonce = new Date(
      Date.now() - SIWE_NONCE_TTL_SECONDS * 1000,
    );
    const consumed = await this.siweNonceModel.findOneAndDelete({
      nonce,
      address: address.toLowerCase(),
      createdAt: { $gte: oldestAcceptedNonce },
      // #3670 slice 2c: never a nonce minted for a "prove it's you" proof.
      purpose: { $exists: false },
    });
    if (!consumed) {
      throw new UnauthorizedException('Your wallet sign-in request expired.');
    }

    const normalisedAddress = address.toLowerCase();

    // Refuse takeover: if this wallet is already the active identity for
    // another user, the DB unique index would refuse the insert; we check
    // first so the common non-racing case returns a specific error rather
    // than "duplicate key".
    const existingOwner =
      await this.findMiniPayIdentityOwner(normalisedAddress);
    if (existingOwner) {
      if (String(existingOwner.user_id) === String(user._id)) {
        // Idempotent: caller already owns this wallet. Refresh the mirror
        // column and return the current shape.
        if (user.address?.toLowerCase() !== normalisedAddress) {
          const refreshed = (await this.userService.update(user._id, {
            address: normalisedAddress,
          })) as UserDocument | null;
          if (refreshed) {
            return {
              already_linked: true,
              ...this.miniPayLinkSummary(refreshed, true),
            };
          }
        }
        return {
          already_linked: true,
          ...this.miniPayLinkSummary(user, true),
        };
      }
      throw new ConflictException({
        code: 'PARTNER_IDENTITY_TAKEN',
        message:
          'This wallet is already linked to another GoGoCash member. Sign in with that account, or unlink it there first.',
      });
    }

    // #4417: a MiniPay wallet signs in by itself, so while
    // ADD_SIGN_IN_STEP_UP_ENABLED=1 linking one spends a `minipay_link`
    // proof. Checked after the owner checks above, so a wallet the caller
    // already holds needs none and a wallet another member holds does not
    // burn it.
    await this.spendAddSignInProofIfRequired(
      user,
      'minipay_link',
      payload.reauth_proof,
    );

    try {
      await this.userIdentityService.link({
        user_id: user._id,
        provider: 'minipay',
        external_user_id: normalisedAddress,
        verified_by: 'siwe',
      });
    } catch (error) {
      if (error instanceof ConflictException) {
        // Race lost to a concurrent link — same shape as the check above.
        throw new ConflictException({
          code: 'PARTNER_IDENTITY_TAKEN',
          message:
            'This wallet is already linked to another GoGoCash member. Sign in with that account, or unlink it there first.',
        });
      }
      throw error;
    }

    // Dual-write to the column so column-authoritative readers (including
    // the sign-in fallback when the canary is off) resolve the wallet
    // without waiting for the read-primary flip.
    const updated = (await this.userService.update(user._id, {
      address: normalisedAddress,
    })) as UserDocument | null;
    const finalUser = updated ?? user;

    return {
      already_linked: false,
      ...this.miniPayLinkSummary(finalUser, true),
    };
  }

  /**
   * Detach the MiniPay wallet from the authenticated account.
   *
   * Refuses when the wallet is the account's main login (`id_firebase =
   * minipay:<address>`, #4617): MiniPay sign-in finds the account by that
   * value and this method never changes it, so the wallet would keep
   * signing in after an "unlink". The member asks support instead. See
   * {@link evaluateMiniPayUnlink}.
   *
   * On accept, releases EVERY active MiniPay `user_identities` row of the
   * member, found by account rather than by `User.address` (#4617; the
   * partial unique index frees each pair for a future re-grant), then clears
   * that column so column-authoritative readers agree with the registry. A
   * failed read or release answers 503 before the column is cleared, so the
   * member is never told "unlinked" while one of those wallets still signs in.
   */
  async unlinkMiniPayIdentity(userId: string) {
    const user = await this.requireLinkableUser(userId);
    const wallets = await this.ownMiniPayWallets(user._id);

    const decision = evaluateMiniPayUnlink(
      {
        id_firebase: user.id_firebase,
        provider: user.provider,
        verified_phone_e164: user.verified_phone_e164,
        id_google: user.id_google,
        id_facebook: user.id_facebook,
        id_line: user.id_line,
        id_telegram: user.id_telegram,
        address: user.address,
      },
      wallets.length > 0,
    );
    if (!decision.allowed) {
      if (decision.reason === 'not-linked') {
        throw new BadRequestException({
          code: 'PARTNER_UNLINK_NOT_LINKED',
          message: 'No MiniPay wallet is linked to your profile.',
        });
      }
      throw new ConflictException({
        code: 'PARTNER_UNLINK_PRIMARY_METHOD',
        message:
          'MiniPay is how this account signs in, so this wallet cannot be unlinked. Contact support if you need it removed.',
      });
    }

    // #4617: release EVERY active MiniPay row of the member, not only the one
    // `User.address` names. A failed release is a 503, never a logged
    // success: the column below stays, and a retry releases what is left.
    if (this.userIdentityService) {
      for (const wallet of wallets) {
        try {
          await this.userIdentityService.release({
            user_id: user._id,
            provider: 'minipay',
            external_user_id: wallet,
          });
        } catch (error) {
          this.logger.warn(
            `MiniPay unlink identity release failed for userRef=${memberLogRef(user._id)}: ${error instanceof Error ? error.name : 'unknown error'}`,
          );
          throw new ServiceUnavailableException(
            "We couldn't unlink your MiniPay wallet right now. Please try again.",
          );
        }
      }
    }

    // Clear the column so column-authoritative readers stop resolving this
    // wallet on the released account. This is safe because MiniPay-primary
    // accounts are refused above (#4617): only wallets linked from Profile
    // reach this line, and once every row of theirs is released above,
    // MiniPay sign-in no longer finds this account by any of them (with the
    // read canary on it reads those rows first).
    const updated = (await this.userService.update(user._id, {
      address: '',
    })) as UserDocument | null;
    const finalUser = updated ?? user;

    return {
      unlinked: true,
      ...this.miniPayLinkSummary(finalUser, false),
    };
  }

  async generateToken(payload: {
    userId: string;
    firebaseId: string;
    passwordLoginId?: string;
    session_version?: number;
  }) {
    const jwtSecret = process.env.JWT_SECRET;
    const token = this.jwtService.sign(payload, {
      secret: jwtSecret,
      expiresIn: '1d',
    });

    return token;
  }

  /**
   * Long-lived companion to {@link generateToken}. Marked `typ: 'refresh'` so
   * FirebaseAuthGuard rejects it as an access credential — only
   * {@link refreshSession} may consume it.
   */
  async generateRefreshToken(payload: {
    userId: string;
    firebaseId: string;
    passwordLoginId?: string;
    session_version?: number;
  }): Promise<string> {
    const jwtSecret = process.env.JWT_SECRET;
    return this.jwtService.sign(
      { ...payload, typ: 'refresh' },
      {
        secret: jwtSecret,
        expiresIn: '30d',
      },
    );
  }

  /**
   * Access (1d) + refresh (30d) pair issued on every successful login.
   *
   * #1880: the session version is stamped into BOTH tokens here rather than at
   * the thirteen call sites, so a fourteenth login path cannot mint an
   * unrevokable credential by forgetting it. Callers that already hold the user
   * pass `session_version` to skip the extra read; anyone who does not gets a
   * lookup rather than an assumed 0, because assuming 0 for a revoked account
   * would hand back a token the guard then rejects on every request.
   */
  async issueSessionTokens(payload: {
    userId: string;
    firebaseId: string;
    passwordLoginId?: string;
    session_version?: number;
  }): Promise<{ token: string; refresh_token: string }> {
    const session_version =
      payload.session_version === undefined
        ? await this.resolveSessionVersion(payload.userId)
        : readSessionVersionValue(payload.session_version);
    const claims = {
      firebaseId: payload.firebaseId,
      // #3664: the account's current password login ('' = none), written only by
      // signInFirebase and refreshSession for the app's change-password row; the
      // API never reads it back.
      ...(payload.passwordLoginId === undefined
        ? {}
        : { passwordLoginId: payload.passwordLoginId }),
      session_version,
      userId: payload.userId,
    };
    const [token, refresh_token] = await Promise.all([
      this.generateToken(claims),
      this.generateRefreshToken(claims),
    ]);
    return { token, refresh_token };
  }

  /**
   * #4336 slice C: a sign-in that found an account merged into another one
   * opens the KEPT account (AC 12). The spec builds "sign-in methods move" as
   * forwarding: the closed account keeps its identity fields (each is under a
   * unique index, so it cannot be copied), and every sign-in path that finds
   * it lands here before it writes anything.
   *
   * Returns null when `found` was never merged, so the caller carries on
   * unchanged. Otherwise the session is minted for the end of the merge chain
   * (A into B, then B into C, lands on C) with no write to either account,
   * like the #2816 holder path. The caller has already applied every refusal
   * that belongs to the identity it found (#2816, #3664, SEC-7 on that row);
   * this adds the kept account's own: disabled or erased, its #2816 and #3664
   * checks for a Firebase phone or password login (review round 1 F1, founder
   * answer 1 A of 1 Nov 2026, see forwarded-login.ts), and SEC-7 against the
   * kept account's sign-out-everywhere time when the sign-in carries an auth
   * time.
   *
   * The pointer is read raw (review round 1 F2, #5165 L4): `found` is a full
   * Mongoose document, which drops a pointer it cannot cast, so the decision
   * and every chain step read `userService.findMergeLink` instead. That is
   * one indexed `_id` read per sign-in.
   *
   * Fails closed (#5165 L4): a pointer that cannot be followed refuses the
   * sign-in with a plain message, never a session for the closed account.
   * Works with MEMBER_MERGE_ENABLED off (AC 16): it reads the pointer, not
   * the switch.
   */
  private async forwardMergedSignIn(
    found: unknown,
    refusal: {
      disabled: () => Error;
      authTime?: unknown;
      /** The Firebase login, for the kept account's #2816 and #3664 checks. */
      login?: { uid?: unknown; provider?: unknown; phoneNumber?: unknown };
    },
  ): Promise<{
    user: UserDocument;
    token: string;
    refresh_token: string;
    is_new_user: false;
    auth_flow: 'login';
  } | null> {
    const start = found as { _id?: unknown } | null;
    if (!start?._id) return null;
    const closedId = String(start._id);
    let keptLink: MergeLinkRow;
    try {
      const link = await this.userService.findMergeLink(start._id);
      if (
        !link ||
        readMergedPointer(link.merged_into_user_id).state === 'none'
      ) {
        return null;
      }
      keptLink = (
        await followMergedAccount<MergeLinkRow>(link, (id) =>
          this.userService.findMergeLink(id),
        )
      ).account;
    } catch (error) {
      if (!(error instanceof MergedAccountUnresolvedError)) throw error;
      this.logger.error(
        `Sign-in refused for userRef=${memberLogRef(closedId)}: merged account link unresolved (${error.reason}) at userRef=${memberLogRef(error.at)} (#4336)`,
      );
      throw new UnauthorizedException(MERGED_ACCOUNT_SIGN_IN_REFUSED_MESSAGE);
    }
    const kept = (await this.userService.findOne({
      _id: new Types.ObjectId(String(keptLink._id)),
    })) as UserDocument | null;
    if (!kept) {
      this.logger.error(
        `Sign-in refused for userRef=${memberLogRef(closedId)}: its kept account userRef=${memberLogRef(keptLink._id)} could not be read (#4336)`,
      );
      throw new UnauthorizedException(MERGED_ACCOUNT_SIGN_IN_REFUSED_MESSAGE);
    }
    // Review round 3 R3-3: the login check first, so a login that is not
    // the kept account's learns nothing about it (not even that it is
    // disabled or erased).
    const loginRefusal = refusal.login
      ? forwardedLoginRefusal(kept, refusal.login)
      : null;
    if (loginRefusal) {
      this.logger.warn(
        `Sign-in refused for merged userRef=${memberLogRef(closedId)}: the login is not one of kept userRef=${memberLogRef(kept._id)} (${loginRefusal}, #4336)`,
      );
      throw mergedSignInRefused(loginRefusal);
    }
    if (kept.disabled || (kept as { anonymized_at?: unknown }).anonymized_at) {
      throw refusal.disabled();
    }
    if (
      refusal.authTime !== undefined &&
      firebaseLoginPredatesRevocation(
        refusal.authTime,
        (kept as { sessions_revoked_at?: unknown }).sessions_revoked_at,
      )
    ) {
      throw sessionRevoked();
    }
    this.logger.log(
      `Sign-in forwarded from merged userRef=${memberLogRef(closedId)} to userRef=${memberLogRef(kept._id)} (#4336)`,
    );
    const tokens = await this.issueSessionTokens({
      userId: kept._id.toString(),
      session_version: readUserSessionVersion(kept),
      firebaseId: String(kept.id_firebase ?? ''),
      passwordLoginId: currentPasswordLoginOf(kept),
    });
    return {
      user: kept,
      token: tokens.token,
      refresh_token: tokens.refresh_token,
      is_new_user: false,
      auth_flow: 'login',
    };
  }

  /**
   * #4336 review round 2 (R2-1): whether an account was merged into another
   * one, read raw. A malformed pointer counts as merged (refused, never
   * read as "not merged"). An account that cannot be read back does not.
   */
  private async isMergedAccount(userId: unknown): Promise<boolean> {
    const link = await this.userService.findMergeLink(userId);
    return (
      Boolean(link) &&
      readMergedPointer(link?.merged_into_user_id).state !== 'none'
    );
  }

  /**
   * #4336 slice C: whether an account holds no session because it was merged
   * into another one. Reads the pointer raw (review round 1 F2): a merged or
   * broken pointer, or an account that cannot be read back, is true. Refresh
   * and hand-off refuse on it.
   */
  private async closedByMerge(userId: unknown): Promise<boolean> {
    const link = await this.userService.findMergeLink(userId);
    if (!link) {
      // Review round 2 R2-2: the account was read a moment ago, so a missing
      // raw read is worth a line, not a silent stream of 401s.
      this.logger.warn(
        `Merge link read found no account for userRef=${memberLogRef(userId)}; the session is refused (#4336)`,
      );
      return true;
    }
    return readMergedPointer(link.merged_into_user_id).state !== 'none';
  }

  private async resolveSessionVersion(userId: string): Promise<number> {
    try {
      const user = await this.userService.findOne({
        _id: new Types.ObjectId(userId),
      });
      return readSessionVersionValue(
        (user as { session_version?: unknown } | null)?.session_version,
      );
    } catch {
      // A lookup failure must not block a login the caller already authorized.
      // Minting at 0 is safe: it is the pre-revocation value, so the guard
      // accepts it only while the account has never been revoked.
      return 0;
    }
  }

  /**
   * Sign out every session for one account (#1880).
   *
   * Incrementing the version invalidates every previously minted access and
   * refresh token: the guard compares on every request behind a 60s cache, so
   * revocation takes effect within a minute. This bump is the authoritative
   * control.
   *
   * It then revokes the account's Firebase refresh tokens, but only on a
   * process that holds a Firebase Admin credential. gogocash-api, which serves
   * sign-out-everywhere, holds none by design (the key is worker-only; see
   * `apps/api/.env.example`), so there this step is a logged no-op and the
   * account's Firebase logins stay valid at Google.
   *
   * SEC-7: the API refuses them anyway. The same write stamps
   * `sessions_revoked_at`, and both the guard and `signInFirebase` reject a
   * Firebase login whose `auth_time` is older.
   */
  async revokeAllSessions(
    userId: string,
  ): Promise<{ session_version: number }> {
    let objectId: Types.ObjectId;
    try {
      objectId = new Types.ObjectId(userId);
    } catch {
      throw new UnauthorizedException('Invalid session');
    }

    // Atomic $inc, not read-then-write: two concurrent revocations must not
    // both land on the same version. A null return means no such account —
    // never create state for one.
    // The same write records when (SEC-7), for Firebase logins, which carry
    // no session_version: see firebase-session-revocation.ts.
    const next = await this.userService.incrementSessionVersion(
      objectId,
      new Date(),
    );
    if (next === null) {
      throw new UnauthorizedException('Invalid session');
    }
    await this.revokeFirebaseSessions(objectId);
    return { session_version: next };
  }

  /**
   * Revokes the Firebase refresh tokens of every Firebase login on the account.
   *
   * Needs a Firebase Admin credential. Without one it logs a skip and returns
   * — which is always the case on gogocash-api, since that key is worker-only
   * by design.
   *
   * Best effort by design: the `session_version` bump above is the
   * authoritative revocation and has already been written. Nothing here
   * throws — each failure is logged with the account id and the Firebase error
   * code (never the Firebase uid) and the remaining logins are still revoked.
   */
  private async revokeFirebaseSessions(
    objectId: Types.ObjectId,
  ): Promise<void> {
    const userIdHex = objectId.toHexString();

    let uids: string[];
    try {
      uids = firebaseLoginUidsOf(
        await this.userService.findOne({ _id: objectId }),
      );
    } catch (error) {
      this.logger.error(
        `Firebase session revocation skipped for userRef=${memberLogRef(userIdHex)}: account read failed`,
        error instanceof Error ? error.stack : String(error),
      );
      return;
    }
    if (uids.length === 0) return;

    if (!hasFirebaseAdminCredential()) {
      this.logger.warn(
        `Firebase session revocation skipped for userRef=${memberLogRef(userIdHex)}: no Firebase Admin credential on this process`,
      );
      return;
    }

    const results = await Promise.allSettled(
      uids.map((uid) => withRevokeTimeout(revokeFirebaseLogin(uid))),
    );
    results.forEach((result, index) => {
      if (result.status === 'fulfilled') return;
      // A login that no longer exists has no session left to end.
      if (isFirebaseUserNotFound(result.reason)) return;
      const code =
        (result.reason as { code?: unknown } | null)?.code ?? 'unknown';
      this.logger.error(
        `Firebase session revocation failed for userRef=${memberLogRef(userIdHex)} (login ${index + 1} of ${uids.length}, code ${String(code)})`,
        result.reason instanceof Error ? result.reason.stack : undefined,
      );
    });
  }

  /**
   * Rotate an expired backend access JWT using a refresh token.
   * Native clients store the refresh token in SecureStore; web prefers a
   * fresh Firebase ID token and only hits this path as a fallback.
   */
  async refreshSession(
    refreshToken: string,
  ): Promise<{ token: string; refresh_token: string; userId: string }> {
    const raw = String(refreshToken ?? '').trim();
    if (!raw) {
      throw new UnauthorizedException('Invalid or expired refresh token');
    }

    let decoded: {
      userId?: string;
      firebaseId?: string;
      typ?: string;
      session_version?: unknown;
    };
    try {
      decoded = this.jwtService.verify(raw, {
        secret: process.env.JWT_SECRET,
      });
    } catch {
      throw new UnauthorizedException('Invalid or expired refresh token');
    }

    if (decoded.typ !== 'refresh' || !decoded.userId) {
      throw new UnauthorizedException('Invalid or expired refresh token');
    }

    let userId: Types.ObjectId;
    try {
      userId = new Types.ObjectId(decoded.userId);
    } catch {
      throw new UnauthorizedException('Invalid or expired refresh token');
    }

    const user = await this.userService.findOne({ _id: userId });
    if (!user || user.disabled) {
      throw new UnauthorizedException('Invalid or expired refresh token');
    }
    // #4336 slice C: a closed (merged) account holds no session. The merge
    // ends its sessions; this refuses any refresh token that outlived that,
    // whatever the pointer holds (a broken one included). The member signs
    // in again and the sign-in opens the kept account. Read raw: `user` is a
    // full document, which drops a broken pointer (review round 1 F2).
    if (await this.closedByMerge(user._id)) {
      throw new UnauthorizedException('Invalid or expired refresh token');
    }

    // #1880. Until this check existed, any correctly-signed refresh token was
    // good for its full 30 days and nothing could take it back. A stale version
    // means the account signed out everywhere after this token was minted.
    const currentSessionVersion = readSessionVersionValue(
      (user as { session_version?: unknown }).session_version,
    );
    if (
      readSessionVersionValue(decoded.session_version) !== currentSessionVersion
    ) {
      throw new UnauthorizedException('Invalid or expired refresh token');
    }

    const tokens = await this.issueSessionTokens({
      userId: user._id.toString(),
      session_version: readUserSessionVersion(user),
      firebaseId: String(user.id_firebase ?? decoded.firebaseId ?? ''),
      passwordLoginId: currentPasswordLoginOf(user),
    });
    // #1496 — the controller links X-PDPA-Consent-ID to this owner and then
    // strips userId from the response, so the wire contract is unchanged.
    return { ...tokens, userId: user._id.toString() };
  }

  /**
   * Issue a single-use SIWE nonce bound to `address`. The client embeds this
   * in the EIP-4361 `Nonce:` field before signing; the server consumes
   * (deletes) it on verification only when the sign-in address matches.
   * TTL on the collection prunes unused nonces after 5 min.
   */
  async issueSiweNonce(address: string): Promise<{ nonce: string }> {
    assertMiniPayEnabled();
    const normalised = String(address ?? '')
      .trim()
      .toLowerCase();
    if (!/^0x[0-9a-f]{40}$/.test(normalised)) {
      throw new BadRequestException(
        'address must be a 0x-prefixed 40-char hex string',
      );
    }
    // 16 random bytes → 32-char hex. EIP-4361 says nonce >= 8 chars alphanum.
    const nonce = crypto.randomBytes(16).toString('hex');
    await this.siweNonceModel.create({ address: normalised, nonce });
    return { nonce };
  }

  /**
   * Mint a one-time native handoff code after web social login.
   * The browser deep-links `code` + `state` into the app; the app exchanges
   * them via {@link exchangeMobileAuthHandoff}.
   */
  issueMobileAuthInitiation(): {
    code_challenge: string;
    code_verifier: string;
    state: string;
  } {
    const state = crypto.randomBytes(16).toString('hex');
    const codeVerifier = crypto.randomBytes(32).toString('hex');
    const codeChallenge = crypto
      .createHash('sha256')
      .update(codeVerifier)
      .digest('base64url');
    return {
      code_challenge: codeChallenge,
      code_verifier: codeVerifier,
      state,
    };
  }

  async issueMobileAuthHandoff(input: {
    userId: string;
    state: string;
    codeChallenge: string;
  }): Promise<{ code: string; state: string }> {
    const userId = String(input.userId ?? '').trim();
    const state = String(input.state ?? '').trim();
    const codeChallenge = String(input.codeChallenge ?? '').trim();
    if (
      !Types.ObjectId.isValid(userId) ||
      !/^[0-9a-f]{32}$/i.test(state) ||
      !/^[A-Za-z0-9_-]{43}$/.test(codeChallenge)
    ) {
      throw new UnauthorizedException(
        'Your session is missing. Please sign in again.',
      );
    }

    const user = await this.userService.findOne({
      _id: new Types.ObjectId(userId),
    });
    if (!user || user.disabled) {
      throw new UnauthorizedException(
        'Your session is missing. Please sign in again.',
      );
    }

    const code = crypto.randomBytes(32).toString('hex');
    const codeHash = crypto.createHash('sha256').update(code).digest('hex');
    const stateHash = crypto.createHash('sha256').update(state).digest('hex');

    const userRecord = user as UserDocument & {
      wallet?: string;
      membership_tier?: string;
    };
    const session: Record<string, string | boolean | null> = {
      _id: userId,
      provider:
        typeof userRecord.provider === 'string' && userRecord.provider.trim()
          ? userRecord.provider
          : 'firebase',
    };
    if (userRecord.email) session.email = String(userRecord.email);
    if (userRecord.username) session.username = String(userRecord.username);
    if (userRecord.country) session.region = String(userRecord.country);
    // Launch market (see utils/market.ts). Pre-M0 accounts have no market
    // field yet; surface nothing rather than a guessed value so the client
    // can distinguish "server said TH" from "server predates markets".
    if (userRecord.market) session.market = String(userRecord.market);
    if (userRecord.mobile) session.mobile = String(userRecord.mobile);
    const wallet = userRecord.wallet ?? userRecord.address;
    if (wallet) session.wallet = String(wallet);
    if (userRecord.birthdate) session.birthdate = String(userRecord.birthdate);
    if (userRecord.gender) session.gender = String(userRecord.gender);
    if (userRecord.id_telegram) {
      session.id_telegram = String(userRecord.id_telegram);
    }
    if (userRecord.avatar_url) {
      session.avatar_url = String(userRecord.avatar_url);
    }
    if (userRecord.membership_tier) {
      session.membership_tier = String(userRecord.membership_tier);
    }

    await this.mobileAuthHandoffModel.create({
      code_hash: codeHash,
      code_challenge: codeChallenge,
      state_hash: stateHash,
      user_id: userId,
      session,
    });

    return { code, state };
  }

  /**
   * Atomically consume a handoff code and return the MobileSession payload
   * the native callback screen persists.
   */
  async exchangeMobileAuthHandoff(input: {
    code: string;
    code_verifier: string;
    state: string;
  }): Promise<Record<string, string | boolean | null>> {
    const code = String(input.code ?? '').trim();
    const codeVerifier = String(input.code_verifier ?? '').trim();
    const state = String(input.state ?? '').trim();
    if (
      !/^[0-9a-f]{64}$/i.test(code) ||
      !/^[0-9a-f]{64}$/i.test(codeVerifier) ||
      !/^[0-9a-f]{32}$/i.test(state)
    ) {
      throw new UnauthorizedException(
        'This sign-in link is invalid or has expired. Please try again.',
      );
    }

    const codeHash = crypto.createHash('sha256').update(code).digest('hex');
    const stateHash = crypto.createHash('sha256').update(state).digest('hex');
    const codeChallenge = crypto
      .createHash('sha256')
      .update(codeVerifier)
      .digest('base64url');
    const createdAfter = new Date(
      Date.now() - MOBILE_AUTH_HANDOFF_TTL_SECONDS * 1000,
    );
    const consumed = await this.mobileAuthHandoffModel.findOneAndDelete({
      code_hash: codeHash,
      code_challenge: codeChallenge,
      state_hash: stateHash,
      createdAt: { $gte: createdAfter },
    });

    if (!consumed) {
      throw new UnauthorizedException(
        'This sign-in link is invalid or has expired. Please try again.',
      );
    }

    // Mint a fresh access+refresh pair so native handoff always gets a
    // rotatable session without persisting the browser's bearer token.
    const user = await this.userService.findOne({
      _id: new Types.ObjectId(String(consumed.user_id)),
    });
    // #4336 slice C: a hand-off for an account merged since it was issued is
    // refused like an expired one; signing in again opens the kept account.
    // The pointer is read raw (review round 1 F2).
    if (!user || user.disabled || (await this.closedByMerge(user._id))) {
      throw new UnauthorizedException(
        'This sign-in link is invalid or has expired. Please try again.',
      );
    }
    const tokens = await this.issueSessionTokens({
      userId: user._id.toString(),
      session_version: readUserSessionVersion(user),
      firebaseId: String(user.id_firebase ?? ''),
    });

    return {
      ...(consumed.session ?? {}),
      access_token: tokens.token,
      refresh_token: tokens.refresh_token,
    };
  }

  /**
   * MiniPay SIWE sign-in.
   *
   * Verifies an EIP-4361 signature recovers the claimed address, parses
   * `Issued At` out of the message body and rejects anything older than
   * 5 minutes, and atomically consumes the single-use `Nonce:` issued by
   * `issueSiweNonce` so replay of the same message+signature pair fails
   * the second time.
   *
   * On success, upserts a user keyed by a synthetic
   * `id_firebase = "minipay:<lowercase-address>"` so the existing `unique`
   * index on that field keeps holding and the `findOne` lookups in other
   * flows don't accidentally collide with real Firebase UIDs.
   *
   * Returns the same envelope shape as `signInFirebase` so the customer-app
   * NextAuth `minipay_siwe` branch consumes it uniformly.
   */
  async signInMiniPaySiwe(payload: MiniPaySiweDto) {
    assertMiniPayEnabled();
    const { address, message, signature, referral_id } = payload;

    let recovered: string;
    try {
      recovered = ethers.verifyMessage(message, signature);
    } catch {
      throw new UnauthorizedException(
        "We couldn't verify your wallet. Please reconnect your wallet and try again.",
      );
    }
    if (recovered.toLowerCase() !== address.toLowerCase()) {
      throw new UnauthorizedException('Signature does not match address');
    }

    // EIP-4361 domain binding: a SIWE signature is only valid for the domain it
    // was issued for. Without this, a message the wallet already signed for
    // ANOTHER site can be replayed here to authenticate that wallet — account
    // takeover, not a degraded feature.
    //
    // FAIL CLOSED. This used to be `if (expectedDomain) { ... }`, so an unset
    // SIWE_EXPECTED_DOMAIN silently disabled the only anti-replay control on
    // this endpoint, leaving a deploy checklist as the sole thing standing
    // between MiniPay and that hole. A missing value is a misconfiguration and
    // must be loud, per the security baseline (validate required env at the
    // boundary rather than degrading silently).
    //
    // Accepts a comma-separated allow-list because ONE Railway service answers
    // on several customer hostnames (app / beta / apex / www), the client binds
    // the message to `location.host`, and the alias->canonical redirect only
    // fires on /login, /register and /auth/line-callback — while MiniPay
    // auto-login runs on every route. A single exact host would 401 every
    // sign-in that starts anywhere but app.gogocash.co.
    const expectedDomains = (process.env.SIWE_EXPECTED_DOMAIN ?? '')
      .split(',')
      .map((entry) => entry.trim().toLowerCase())
      .filter((entry) => entry.length > 0);
    if (expectedDomains.length === 0) {
      throw new ServiceUnavailableException(
        'Wallet sign-in is not configured on this environment.',
      );
    }
    const expectedChainId = Number(process.env.CHAIN_ID_WITHDRAW_CELO);
    if (!Number.isSafeInteger(expectedChainId) || expectedChainId < 1) {
      throw new ServiceUnavailableException(
        'Wallet sign-in is not configured on this environment.',
      );
    }
    const { nonce } = validateMiniPaySiweMessage({
      address,
      expectedChainId,
      expectedDomains,
      message,
    });

    const syntheticFirebaseId = `minipay:${address.toLowerCase()}`;
    // Canary read-flip (#1060 Phase 11). When USER_IDENTITIES_READ_PRIMARY is
    // exactly 'true', resolve the current owner via the identity registry
    // FIRST, then fall back to the `id_firebase` column. Writes stay dual
    // (see below), so unsetting the env var is a safe revert with no
    // reconciliation. The fallback matters because a legacy account that
    // predates the dual-write migration may still be reachable only through
    // its `id_firebase` column.
    let existing: UserDocument | null = null;
    if (isUserIdentitiesReadPrimary() && this.userIdentityService) {
      try {
        const identity = await this.userIdentityService.findByProviderExternal(
          'minipay',
          address.toLowerCase(),
        );
        if (identity) {
          existing = (await this.userService.findOne({
            _id: identity.user_id,
          })) as UserDocument | null;
        }
      } catch (error) {
        // A `user_identities` lookup failure never blocks sign-in: the
        // column-authoritative path below is still the source of truth.
        this.logger.warn(
          `MiniPay SIWE identity read canary failed: ${(error as Error)?.message ?? 'unknown'}`,
        );
      }
    }
    if (!existing) {
      existing = (await this.userService.findOne({
        id_firebase: syntheticFirebaseId,
      })) as UserDocument | null;
    }
    if (!existing) {
      assertAgeAttestedForRegistration(payload.age_attested);
    }
    const termsAcceptance = existing
      ? undefined
      : await this.registrationTermsAcceptance(payload);

    // Single-use nonce — atomically consume so replay of the same message
    // body+signature within the freshness window fails the second time. The
    // createdAt predicate is required because Mongo TTL deletion is
    // asynchronous; a stale row can remain briefly after its five-minute TTL.
    // The new-account age gate runs first so an auto-login attempt cannot burn
    // the nonce before the member reaches the explicit consent surface.
    const oldestAcceptedNonce = new Date(
      Date.now() - SIWE_NONCE_TTL_SECONDS * 1000,
    );
    // Address-bound consume: a nonce issued for wallet A must not authenticate
    // wallet B even when the SIWE message+signature for B are otherwise valid.
    const consumed = await this.siweNonceModel.findOneAndDelete({
      nonce,
      address: address.toLowerCase(),
      createdAt: { $gte: oldestAcceptedNonce },
      // #3670 slice 2c: never a nonce minted for a "prove it's you" proof.
      purpose: { $exists: false },
    });
    if (!consumed) {
      throw new UnauthorizedException('Your wallet sign-in request expired.');
    }

    let user: UserDocument;
    let isNewUser: boolean;
    if (existing) {
      // #4644: refuse a disabled or erased account BEFORE anything is written
      // to it. With the read canary on, an erased member's wallet found the
      // anonymized account through a user_identities row erasure left active,
      // and this update wrote the wallet back into it before the disabled
      // check below refused the session. Erasure sets both fields in one
      // write; either one alone refuses.
      if (existing.disabled || existing.anonymized_at) {
        throw new UnauthorizedException('Your account has been disabled');
      }
      // #4336 slice C: a merged account's wallet opens the kept account,
      // before any write. The wallet is not written to the kept account and
      // no identity row is linked: the kept account keeps its own payout
      // wallet, and the merge moves the identity rows.
      const forwarded = await this.forwardMergedSignIn(existing, {
        disabled: () =>
          new UnauthorizedException('Your account has been disabled'),
      });
      if (forwarded) return forwarded;
      const updated = (await this.userService.update(existing._id, {
        address: address.toLowerCase(),
        // #5169: an account found through a wallet linked from Profile signs
        // in some other way, and its `provider` says which. Fill a blank one
        // only, as LINE and Telegram do: overwriting it hid a password main
        // login from the email change.
        provider: existing.provider || 'minipay',
      })) as UserDocument | null;
      if (!updated) {
        throw new UnauthorizedException('Failed to update wallet session');
      }
      if (updated.disabled) {
        throw new UnauthorizedException('Your account has been disabled');
      }
      user = updated;
      isNewUser = false;
    } else {
      const registration = await this.accountRegistration.registerVerified({
        source: 'minipay_siwe',
        user: {
          address: address.toLowerCase(),
          id_crossmint: '',
          // No `email`: a wallet carries none, and writing '' would claim the
          // empty string in production's UNIQUE sparse `email_1` index, so
          // every later MiniPay signup failed with E11000 (#2801).
          username: `MiniPay ${address.slice(0, 6)}…${address.slice(-4)}`,
          id_twitter: '',
          id_firebase: syntheticFirebaseId,
          country: '',
          market: payload.market,
          provider: 'minipay',
          age_attested_at: new Date(),
          ...termsAcceptance,
        },
        referral_id,
      });
      const registered = registration.user as UserDocument | null;
      if (!registered) {
        throw new UnauthorizedException('Failed to provision wallet session');
      }
      if (registered.disabled) {
        throw new UnauthorizedException('Your account has been disabled');
      }
      // #4336 review round 1 F3, the same hand-back as Telegram, LINE and
      // email code: an EXISTING account registration returned (created:
      // false) can be a merged one, and then opens the kept account.
      if (registration.created === false) {
        const forwarded = await this.forwardMergedSignIn(registered, {
          disabled: () =>
            new UnauthorizedException('Your account has been disabled'),
        });
        if (forwarded) return forwarded;
      }
      user = registered;
      isNewUser = registration.created;
    }

    // #1060 Phase 4 dual-write. `User.address` remains authoritative for reads;
    // this mirror row is the future join key downstream services (partner
    // program, sybil scoring) will point at. Runs AFTER the user upsert so the
    // link always points at a committed account, and swallows failures because
    // a stale mirror never invalidates a signature that already passed SIWE —
    // the backfill reconciles missing rows.
    if (this.userIdentityService) {
      try {
        await this.userIdentityService.link({
          user_id: user._id,
          provider: 'minipay',
          external_user_id: address.toLowerCase(),
          verified_by: 'siwe',
        });
      } catch (error) {
        this.logger.warn(
          `MiniPay SIWE identity dual-write failed for userRef=${memberLogRef(user._id)}: ${error instanceof Error ? error.name : 'unknown error'}`,
        );
      }
    }

    const tokens = await this.issueSessionTokens({
      userId: user._id.toString(),
      session_version: readUserSessionVersion(user),
      firebaseId: syntheticFirebaseId,
    });

    return {
      user,
      token: tokens.token,
      refresh_token: tokens.refresh_token,
      is_new_user: isNewUser,
      auth_flow: (isNewUser ? 'register' : 'login') as 'register' | 'login',
    };
  }

  async generateTempToken(email: string): Promise<string> {
    const payload = {
      email: email,
      // `type` is the claim `verifyTempToken` reads, so it stays. `typ` is the
      // canonical marker every non-access credential minted with JWT_SECRET
      // carries, and FirebaseAuthGuard refuses any token that has one. Without
      // it this credential was shaped exactly like an access token to the
      // guard — it shares JWT_SECRET, and the guard's check read `typ` while
      // this payload set only `type`. Defence in depth: the guard also rejects
      // it for having no `userId`.
      typ: 'otp',
      type: 'otp_verified',
    };

    const token = this.jwtService.sign(payload, {
      secret: this.config.get<string>('env.JWT_SECRET'),
      expiresIn: '5m',
    });

    return token;
  }

  /**
   * Verify temporary token (used by /line-login)
   * Returns the email from the token payload, and `issuedAt` (the JWT `iat`,
   * in seconds) when the token carries one, for the #3664 sign-out check.
   */
  async verifyTempToken(
    token: string,
  ): Promise<{ email: string; issuedAt?: number }> {
    try {
      const decoded = this.jwtService.verify(token, {
        secret: this.config.get<string>('env.JWT_SECRET'),
      });

      if (decoded.type !== 'otp_verified') {
        throw new UnauthorizedException('Invalid or expired temporary token');
      }

      return typeof decoded.iat === 'number' && Number.isFinite(decoded.iat)
        ? { email: decoded.email, issuedAt: decoded.iat }
        : { email: decoded.email };
    } catch {
      throw new UnauthorizedException('Invalid or expired temporary token');
    }
  }

  /**
   * Sign in with LINE credentials from LIFF
   * This method handles LINE Mini App authentication
   * @param payload - LINE auth data (id_line, email, username, etc.)
   * @param accessToken - Optional LINE access token for verification
   * @param tempToken - Optional temporary OTP token (required when email is provided)
   */
  async signInLine(
    payload: LineAuthDto,
    accessToken?: string,
    tempToken?: string,
  ) {
    try {
      // STEP 0: Verify LINE access token and user identity
      // CRITICAL: Must verify token belongs to the claimed user ID
      if (!accessToken) {
        throw new UnauthorizedException(
          'Your LINE sign-in session is missing. Start LINE sign-in again.',
        );
      }

      // First, verify the token is valid and was issued for GoGoCash's
      // environment-specific LINE Login channel. A token from another LINE
      // channel is valid LINE identity, but not valid GoGoCash identity.
      const verifiedLineToken = await this.verifyLineAccessToken(accessToken);
      this.assertLineTokenChannel(verifiedLineToken?.client_id, {
        mismatch:
          "We couldn't verify this LINE sign-in session. Start LINE sign-in again.",
        unavailable:
          'LINE sign-in is not configured. Please try another sign-in method.',
      });

      // CRITICAL: Verify the token belongs to the claimed LINE user ID.
      // This prevents attackers from using their valid token with someone else's LINE ID.
      const lineProfile = await this.getLineProfile(accessToken);
      if (lineProfile.userId !== payload.id_line) {
        throw new UnauthorizedException(
          "We couldn't verify this LINE account. Start LINE sign-in again.",
        );
      }
      // The avatar comes from the verified LINE profile, never from the
      // request body: a client-supplied picture_url let a member point
      // avatar_url at any stored object, which the avatar stream would then
      // serve and the next avatar upload would delete.
      const lineAvatarUrl = lineProfileAvatarUrl(lineProfile.pictureUrl);

      // STEP 1: Verify temporary OTP token if email is provided
      // This ensures the user has completed OTP verification before linking email
      if (payload.email) {
        if (!tempToken) {
          throw new BadRequestException(
            'Email verification token required. Please complete OTP verification first.',
          );
        }

        try {
          const tokenData = await this.verifyTempToken(tempToken);

          // Verify email in payload matches the verified email in token
          if (tokenData.email !== payload.email) {
            throw new BadRequestException(
              'Email mismatch in verification token',
            );
          }
        } catch (error) {
          if (error instanceof BadRequestException) {
            throw error;
          }
          throw new BadRequestException(
            'Invalid or expired email verification. Please verify OTP again.',
          );
        }
      }

      // Find existing user by LINE User ID
      let userExist = await this.userService.findOne({
        id_line: payload.id_line,
      });

      // If not found by LINE ID, try to find by email (for account linking).
      //
      // Cross-provider collision guard (same posture as the Telegram guard in
      // finalizeTelegramLogin): the OTP above proves the LINE user controls
      // the INBOX today, but only `email_verified === true` proves the
      // account's owner ever demonstrated that the address is theirs. Emails
      // can be pre-filled at registration without proof, so attaching to an
      // UNVERIFIED-email account would hand that account — and its balance —
      // to whoever controls the inbox: account takeover. Refuse to merge and
      // refuse to fall through to registration (prod carries a unique sparse
      // `email_1` index, so a duplicate insert would E11000 anyway). Require
      // the member to sign in through their original provider first.
      let foundByEmail = false;
      if (!userExist && payload.email) {
        const emailMatch = await this.userService.findOne({
          email: payload.email,
        });
        if (emailMatch && emailMatch.email_verified !== true) {
          throw new UnauthorizedException(
            'An account already exists for this email under a different sign-in method. ' +
              'Please sign in with your original method, then link LINE from your profile.',
          );
        }
        // #4417: while ADD_SIGN_IN_STEP_UP_ENABLED=1, a LINE sign-in never
        // attaches a new LINE login to an existing account found by its
        // email: that adds a sign-in method with no step-up, and this route
        // has no session that could hold a proof. The member signs in with
        // their original method and links LINE from Profile
        // (POST /auth/link/line), which spends a `line_link` proof.
        if (emailMatch && isAddSignInStepUpEnabled()) {
          throw new ConflictException({
            code: 'LINE_ACCOUNT_CONFLICT',
            message:
              'An account already exists for this email under a different sign-in method. Please sign in with your original method, then link LINE from your profile.',
          });
        }
        userExist = emailMatch;
        foundByEmail = Boolean(emailMatch);
      }

      if (userExist) {
        if (userExist.disabled) {
          throw new ForbiddenException(
            'This account is disabled. Contact support.',
          );
        }

        // #4336 review round 2 (R2-1): an account found by its EMAIL (no row
        // holds this LINE id) that was merged into another one is never
        // forwarded. Proving the closed account's inbox is not a way into
        // the kept account (founder answer 1 A: the closed account's email
        // opens it only through the kept account's own checks, and LINE has
        // none). The member gets the same answer as any address under another
        // method: sign in to the kept account and link LINE from Profile,
        // which works, since no account holds this LINE id.
        if (foundByEmail && (await this.isMergedAccount(userExist._id))) {
          this.logger.warn(
            `LINE sign-in refused for merged userRef=${memberLogRef(userExist._id)}: found by its email (#4336)`,
          );
          throw new UnauthorizedException(
            'An account already exists for this email under a different sign-in method. ' +
              'Please sign in with your original method, then link LINE from your profile.',
          );
        }

        // #4336 slice C: a merged account's LINE opens the kept account,
        // before any write (no LINE id, email or avatar lands on either).
        const forwarded = await this.forwardMergedSignIn(userExist, {
          disabled: () =>
            new ForbiddenException(
              'This account is disabled. Contact support.',
            ),
        });
        if (forwarded) return forwarded;

        // Update existing user - link LINE ID to account if not already linked
        const user = await this.userService.update(userExist._id, {
          username: userExist.username || payload.username,
          id_line: payload.id_line, // Link LINE ID to account
          // Backend JWTs are bound to both the Mongo user id and this identity
          // by FirebaseAuthGuard. Persist the same synthetic value used in the
          // JWT for legacy LINE rows that predate id_firebase population.
          id_firebase: userExist.id_firebase || `line_${payload.id_line}`,
          provider: userExist.provider || 'line',
          // #4417 security fix, with the switch on or off: the code proves
          // the address in the payload, and this sign-in never stores that
          // address. Only the same stored address becomes verified; a
          // different or missing one keeps its value, or FirebaseAuthGuard's
          // verified-email fallback and the email-code step-up would trust an
          // address nobody proved.
          email_verified:
            payload.email && sameEmail(userExist.email, payload.email)
              ? true
              : userExist.email_verified,
          // Keep the LINE profile photo when the account has none yet.
          ...(lineAvatarUrl && !userExist.avatar_url
            ? { avatar_url: lineAvatarUrl }
            : {}),
        });

        if (user?.disabled) {
          throw new ForbiddenException(
            'This account is disabled. Contact support.',
          );
        }

        const tokens = await this.issueSessionTokens({
          userId: user._id.toString(),
          session_version: readUserSessionVersion(user),
          firebaseId: user.id_firebase || `line_${payload.id_line}`,
        });

        // LINE was the only provider returning a bare {user, token}, so no caller
        // could tell a returning member from a fresh registration — even though
        // `mobileSessionFields` already lists both keys. The security.new_sign_in
        // alert needs the distinction to avoid warning someone about the account
        // they just created.
        return {
          user,
          token: tokens.token,
          refresh_token: tokens.refresh_token,
          is_new_user: false,
          auth_flow: 'login' as const,
        };
      }

      // Create new user — Thai majority attestation required (Terms §3.1).
      assertAgeAttestedForRegistration(payload.age_attested);
      const termsAcceptance = await this.registrationTermsAcceptance(payload);
      const newUser = {
        email: payload.email,
        username: payload.username || 'LINE User',
        id_line: payload.id_line,
        id_firebase: `line_${payload.id_line}`,
        // Empty country is omitted by registration canonicalisation and the
        // schema default ('TH') applies — same rule as every other provider,
        // replacing the old LINE-only `|| 'TH'` special case.
        country: payload.country ?? '',
        market: payload.market,
        provider: 'line',
        address: '',
        id_crossmint: '',
        id_twitter: '',
        email_verified: !!payload.email,
        age_attested_at: new Date(),
        ...termsAcceptance,
        ...(lineAvatarUrl ? { avatar_url: lineAvatarUrl } : {}),
      };
      const registration = await this.accountRegistration.registerVerified({
        source: 'line',
        user: newUser,
        referral_id: payload.referral_id,
      });
      const user = registration.user as UserDocument;

      if (user?.disabled) {
        throw new ForbiddenException(
          'This account is disabled. Contact support.',
        );
      }
      // #4336 review round 1 F3: an EXISTING account handed back by
      // registration (created: false, found by `line_<id>`) can be a merged
      // one; the sign-in then opens the kept account.
      if (registration.created === false) {
        const forwarded = await this.forwardMergedSignIn(user, {
          disabled: () =>
            new ForbiddenException(
              'This account is disabled. Contact support.',
            ),
        });
        if (forwarded) return forwarded;
      }

      const tokens = await this.issueSessionTokens({
        userId: user._id.toString(),
        session_version: readUserSessionVersion(user),
        firebaseId: user.id_firebase || `line_${payload.id_line}`,
      });

      return {
        user,
        token: tokens.token,
        refresh_token: tokens.refresh_token,
        is_new_user: true,
        auth_flow: 'register' as const,
      };
    } catch (error: any) {
      if (error instanceof HttpException) throw error;

      this.logger.error(
        `LINE account sign-in failed: ${error?.message ?? 'unknown error'}`,
        error?.stack,
      );
      throw new InternalServerErrorException(
        "We couldn't finish LINE sign-in. Try another sign-in method or contact support.",
      );
    }
  }

  /**
   * Mini-app LIFF and native Android LINE Login issue tokens for different
   * LINE channel ids. Both are GoGoCash. An unset pair fails closed; a token
   * from any other channel is refused.
   */
  private assertLineTokenChannel(
    clientId: unknown,
    messages: { mismatch: string; unavailable: string },
  ): void {
    const allowed = resolveLineChannelAllowlist({
      LINE_CHANNEL_ID: this.config.get<string>('env.LINE_CHANNEL_ID'),
      LINE_NATIVE_CHANNEL_ID: this.config.get<string>(
        'env.LINE_NATIVE_CHANNEL_ID',
      ),
    });
    if (allowed.length === 0) {
      throw new ServiceUnavailableException(messages.unavailable);
    }
    if (!isAllowedLineChannel(clientId, allowed)) {
      throw new UnauthorizedException(messages.mismatch);
    }
  }

  /**
   * Verify LINE access token with LINE API
   * Returns: { scope, client_id, expires_in }
   */
  private async verifyLineAccessToken(accessToken: string) {
    try {
      const response = await axios.get(
        'https://api.line.me/oauth2/v2.1/verify',
        {
          params: { access_token: accessToken },
          timeout: LINE_API_TIMEOUT_MS,
        },
      );
      return response.data;
    } catch (error: any) {
      const status = error?.response?.status;
      if (status === 400 || status === 401) {
        throw new UnauthorizedException(
          'Your LINE sign-in session expired. Start LINE sign-in again.',
        );
      }
      throw new BadGatewayException(
        'LINE sign-in is temporarily unavailable. Please try again later.',
      );
    }
  }

  /**
   * Get LINE user profile using access token
   * CRITICAL: Used to verify the token belongs to the claimed user ID
   * Returns: { userId, displayName, pictureUrl?, statusMessage? }
   */
  private async getLineProfile(accessToken: string) {
    try {
      const response = await axios.get('https://api.line.me/v2/profile', {
        headers: { Authorization: `Bearer ${accessToken}` },
        timeout: LINE_API_TIMEOUT_MS,
      });
      return response.data;
    } catch (error: any) {
      const status = error?.response?.status;
      if (status === 400 || status === 401) {
        throw new UnauthorizedException(
          'Your LINE sign-in session expired. Start LINE sign-in again.',
        );
      }
      throw new BadGatewayException(
        'LINE sign-in is temporarily unavailable. Please try again later.',
      );
    }
  }

  /**
   * #3670 slice 2b: verify a LINE ID token with LINE (POST
   * https://api.line.me/oauth2/v2.1/verify), which checks its signature,
   * issuer, audience and expiry, and return the claims LINE verified. Only a
   * canonical JWT is sent, and only for one of GoGoCash's own LINE channels:
   * the token's `aud`, read unverified, picks the allowlisted channel LINE
   * checks it against, and LINE refuses a token whose real audience differs.
   * Anything else (a LINE access token, a re-encoded token, another channel)
   * is refused without a call. The token is never logged.
   */
  private async verifyLineIdToken(
    idToken: string,
  ): Promise<{ aud: string; sub: string; iat: number; nonce?: string }> {
    const allowed = resolveLineChannelAllowlist({
      LINE_CHANNEL_ID: this.config.get<string>('env.LINE_CHANNEL_ID'),
      LINE_NATIVE_CHANNEL_ID: this.config.get<string>(
        'env.LINE_NATIVE_CHANNEL_ID',
      ),
    });
    if (allowed.length === 0) {
      this.logger.error('No LINE channel is configured; refusing a LINE proof');
      throw new ServiceUnavailableException(
        "We couldn't confirm it's you right now. Please try again.",
      );
    }
    if (!isCanonicalJwt(idToken)) {
      throw freshReSignInRequired();
    }
    const audience = unverifiedJwtAudience(idToken);
    if (!isAllowedLineChannel(audience, allowed)) {
      throw freshReSignInRequired();
    }
    let data: unknown;
    try {
      const response = await axios.post(
        LINE_VERIFY_ID_TOKEN_URL,
        new URLSearchParams({
          id_token: idToken,
          client_id: audience,
        }).toString(),
        {
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          timeout: LINE_API_TIMEOUT_MS,
        },
      );
      data = response.data;
    } catch (error: unknown) {
      const status = (error as { response?: { status?: number } })?.response
        ?.status;
      if (status === 400 || status === 401) throw freshReSignInRequired();
      this.logger.warn(
        `LINE ID token check failed: ${status ?? 'no response'}`,
      );
      throw new BadGatewayException(
        'LINE sign-in is temporarily unavailable. Please try again later.',
      );
    }
    const claims = (data ?? {}) as {
      aud?: unknown;
      sub?: unknown;
      iat?: unknown;
      nonce?: unknown;
    };
    if (
      claims.aud !== audience ||
      typeof claims.sub !== 'string' ||
      claims.sub.trim() === '' ||
      typeof claims.iat !== 'number' ||
      !Number.isSafeInteger(claims.iat)
    ) {
      throw freshReSignInRequired();
    }
    return {
      aud: audience,
      sub: claims.sub.trim(),
      iat: claims.iat,
      ...(typeof claims.nonce === 'string' && claims.nonce !== ''
        ? { nonce: claims.nonce }
        : {}),
    };
  }

  /**
   * Sign in with Email OTP verification
   * This method handles email-based authentication after OTP verification
   * @param email - User's verified email address
   * @param ageAttested - Thai majority attestation; required when minting a new account
   * @returns Object with user, JWT access token, and refresh token
   */
  async signInWithEmailOtp(
    email: string,
    ageAttested?: boolean,
    termsEvidence: {
      terms_version?: string;
      terms_content_sha256?: string;
    } = {},
    market?: string,
  ): Promise<{ user: any; token: string; refresh_token: string }> {
    try {
      // Find existing user by email
      const userExist = await this.userService.findOne({
        email: email,
      });

      if (userExist) {
        // #4336 review round 1 F4: the closed account's own refusal runs
        // first, as on every other path. A disabled or erased account found
        // by this email is refused before it can be forwarded.
        if (userExist.disabled || userExist.anonymized_at) {
          throw new ForbiddenException(
            'This account is disabled. Contact support.',
          );
        }
        // #4336 review round 2 (R2-1): a merged account's email is never
        // forwarded to the kept account (founder answer 1 A; see signInLine).
        if (await this.isMergedAccount(userExist._id)) {
          throw mergedEmailSignInRefused();
        }
        // Update existing user - mark email as verified
        const user = await this.userService.update(userExist._id, {
          email_verified: true,
          provider: userExist.provider || 'email',
        });

        if (user?.disabled) {
          throw new ForbiddenException(
            'This account is disabled. Contact support.',
          );
        }

        const tokens = await this.issueSessionTokens({
          userId: user._id.toString(),
          session_version: readUserSessionVersion(user),
          firebaseId: user.id_firebase || `email_${email}`,
        });

        return {
          user,
          token: tokens.token,
          refresh_token: tokens.refresh_token,
        };
      }

      assertRegistrationSourceEnabled('email_otp');
      // Latent path today (no controller caller), but fail closed if wired later.
      assertAgeAttestedForRegistration(ageAttested);
      const termsAcceptance =
        await this.registrationTermsAcceptance(termsEvidence);

      // Create new user - email already verified via OTP
      const registration = await this.accountRegistration.registerVerified({
        source: 'email_otp',
        user: {
          email: email,
          username: email.split('@')[0], // Use email prefix as username
          id_firebase: `email_${email}`, // Generate unique firebase ID
          country: '',
          market,
          provider: 'email',
          address: '',
          id_crossmint: '',
          id_twitter: '',
          age_attested_at: new Date(),
          ...termsAcceptance,
        },
      });
      const user = registration.user as UserDocument;

      if (user?.disabled) {
        throw new ForbiddenException(
          'This account is disabled. Contact support.',
        );
      }
      // #4336 review rounds 1 (F3) and 2 (R2-1): an EXISTING account handed
      // back by registration (created: false, found by `email_<address>`)
      // that was merged is refused, never forwarded: it was found by email.
      if (
        registration.created === false &&
        (await this.isMergedAccount(user._id))
      ) {
        throw mergedEmailSignInRefused();
      }

      const tokens = await this.issueSessionTokens({
        userId: user._id.toString(),
        session_version: readUserSessionVersion(user),
        firebaseId: user.id_firebase || `email_${email}`,
      });

      return {
        user,
        token: tokens.token,
        refresh_token: tokens.refresh_token,
      };
    } catch (error) {
      // Deliberate HTTP refusals (disabled account, registration source off,
      // age attestation) keep their status; only unexpected failures become a
      // 500, with the cause kept in the server log rather than the response.
      if (error instanceof HttpException) throw error;
      this.logger.error(
        `Email OTP login failed: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      throw new InternalServerErrorException('Email OTP login failed');
    }
  }
}
