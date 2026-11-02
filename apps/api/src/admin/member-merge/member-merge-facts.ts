import {
  ADMIN_V2_MEMBER_MERGE_ENTITLEMENT_ID,
  ADMIN_V2_MEMBER_MERGE_FACTS,
  ADMIN_V2_MEMBER_MERGE_SIGN_IN_METHODS,
  type AdminV2MemberMergeAccount,
  type AdminV2MemberMergeDeletion,
  type AdminV2MemberMergeFact,
  type AdminV2MemberMergeGoGoPass,
  type AdminV2MemberMergeSignInMethod,
  type AdminV2MemberMergeStore,
} from '@gogocash/contracts';

import { isSyntheticFirebaseId } from 'src/auth/social-link-policy';
import { resolveGoGoPassBenefitEnvironment } from 'src/customer-billing/gogopass-benefits';
import { isCountedMobile } from 'src/user/sign-in-methods';

/**
 * #4336 slice A: the pure rules that turn stored rows into the merge compare
 * sheet (`packages/contracts/src/admin-v2-member-merge.ts`). No reads here;
 * MemberMergePreviewService loads the rows.
 */

/** The `users` fields the preview reads. Nothing else leaves Mongo. */
export const MEMBER_MERGE_USER_PROJECTION = {
  _id: 1,
  username: 1,
  email: 1,
  mobile: 1,
  verified_phone_e164: 1,
  id_firebase: 1,
  provider: 1,
  id_password: 1,
  id_google: 1,
  id_line: 1,
  credit_score: 1,
  wallet_frozen: 1,
  wallet_frozen_at: 1,
  wallet_frozen_by: 1,
  market: 1,
  anonymized_at: 1,
  deletion_requested_at: 1,
  deletion_scheduled_for: 1,
  merged_into_user_id: 1,
  createdAt: 1,
} as const;

export type MemberMergeUserRow = {
  _id: unknown;
  username?: unknown;
  email?: unknown;
  mobile?: unknown;
  verified_phone_e164?: unknown;
  id_firebase?: unknown;
  provider?: unknown;
  id_password?: unknown;
  id_google?: unknown;
  id_line?: unknown;
  credit_score?: unknown;
  wallet_frozen?: unknown;
  wallet_frozen_at?: unknown;
  wallet_frozen_by?: unknown;
  market?: unknown;
  anonymized_at?: unknown;
  deletion_requested_at?: unknown;
  deletion_scheduled_for?: unknown;
  merged_into_user_id?: unknown;
  createdAt?: unknown;
};

/** One `memberships` row as the preview reads it. */
export type MemberMergeMembershipRow = {
  source?: unknown;
  status?: unknown;
  end_date?: unknown;
  tier_id?: unknown;
  provider_entitlement_id?: unknown;
  provider_environment?: unknown;
  provider_status?: unknown;
  provider_store?: unknown;
  will_renew?: unknown;
};

export const MEMBER_MERGE_MEMBERSHIP_PROJECTION = {
  _id: 0,
  source: 1,
  status: 1,
  end_date: 1,
  tier_id: 1,
  provider_entitlement_id: 1,
  provider_environment: 1,
  provider_status: 1,
  provider_store: 1,
  will_renew: 1,
} as const;

/** The name an erased account shows, as the admin mock and member pages do. */
const MEMBER_MERGE_ERASED_NAME = 'Deleted member';

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function validDate(value: unknown): Date | null {
  return value instanceof Date && !Number.isNaN(value.getTime()) ? value : null;
}

export function isoOrNull(value: unknown): string | null {
  return validDate(value)?.toISOString() ?? null;
}

/**
 * The account's deletion state, by the member pages' rule: personal data
 * removed is `erased`; a deletion asked for or scheduled is `scheduled`.
 */
export function memberMergeDeletion(
  user: MemberMergeUserRow,
): AdminV2MemberMergeDeletion {
  if (user.anonymized_at !== undefined && user.anonymized_at !== null) {
    return 'erased';
  }
  const requested =
    user.deletion_requested_at !== undefined &&
    user.deletion_requested_at !== null;
  const scheduled =
    user.deletion_scheduled_for !== undefined &&
    user.deletion_scheduled_for !== null;
  return requested || scheduled ? 'scheduled' : 'none';
}

/**
 * The launch market, upper case, or null when none is stored (a pre-#1890
 * account, which the storage contract reads as Thailand). Any other value is
 * passed on as stored, so an unknown one is never read as Thailand.
 */
export function memberMergeMarket(user: MemberMergeUserRow): string | null {
  const market = text(user.market);
  return market ? market.toUpperCase() : null;
}

/** The display name: the username; an erased account shows the deletion name. */
export function memberMergeName(user: MemberMergeUserRow): string {
  if (memberMergeDeletion(user) === 'erased') return MEMBER_MERGE_ERASED_NAME;
  return text(user.username) || String(user._id);
}

/** A real Firebase login, not a stand-in (`line_`, `telegram_`, `minipay:`, `email_`, `deleted:`). */
function realFirebaseLogin(idFirebase: unknown): boolean {
  const value = text(idFirebase);
  return (
    !isSyntheticFirebaseId(value) &&
    !value.startsWith('email_') &&
    !value.startsWith('deleted:')
  );
}

/** The contract method a Firebase `sign_in_provider` is, when it is one of the five. */
function firebaseMethod(
  provider: unknown,
): AdminV2MemberMergeSignInMethod | null {
  switch (text(provider).toLowerCase()) {
    case 'password':
    case 'emaillink':
      return 'email';
    case 'phone':
      return 'phone';
    case 'google.com':
    case 'google':
      return 'google';
    case 'apple.com':
      return 'apple';
    default:
      return null;
  }
}

/**
 * The linked sign-in methods the contract names (email, phone, line, google,
 * apple), in its order. Built from the fields sign-in resolves an account by
 * (`user/sign-in-methods.ts`):
 * - the account's own Firebase login, by the provider it registered with
 *   (Apple has no field of its own: `apple.com` on a real Firebase uid);
 * - `id_password` (email and password linked from Profile) is email;
 * - `verified_phone_e164`, or a `mobile` the legacy phone lookup finds, is phone;
 * - `id_google` is google and `id_line` is line.
 * Facebook and Telegram also sign in but the contract has no name for them
 * yet, so they are not listed (#4336 spec, settled in the build PR).
 */
export function memberMergeSignInMethods(
  user: MemberMergeUserRow,
): AdminV2MemberMergeSignInMethod[] {
  const have = new Set<AdminV2MemberMergeSignInMethod>();
  if (realFirebaseLogin(user.id_firebase)) {
    const method = firebaseMethod(user.provider);
    if (method) have.add(method);
  }
  if (text(user.id_password)) have.add('email');
  if (text(user.verified_phone_e164) || isCountedMobile(user.mobile)) {
    have.add('phone');
  }
  if (text(user.id_google)) have.add('google');
  if (text(user.id_line)) have.add('line');
  return ADMIN_V2_MEMBER_MERGE_SIGN_IN_METHODS.filter((method) =>
    have.has(method),
  );
}

/** The phone the member pages show: `mobile`, else the verified number. */
export function memberMergePhone(user: MemberMergeUserRow): string | null {
  return text(user.mobile) || text(user.verified_phone_e164) || null;
}

function storeOf(value: unknown): AdminV2MemberMergeStore | null {
  switch (text(value).toLowerCase()) {
    case 'app_store':
    case 'mac_app_store':
      return 'app_store';
    case 'play_store':
      return 'play_store';
    case 'stripe':
    case 'rc_billing':
      return 'web';
    default:
      return null;
  }
}

function isGoGoPassRow(
  row: MemberMergeMembershipRow,
  env: NodeJS.ProcessEnv,
): boolean {
  return (
    row.source === 'revenuecat' &&
    row.provider_entitlement_id === ADMIN_V2_MEMBER_MERGE_ENTITLEMENT_ID &&
    row.provider_environment === resolveGoGoPassBenefitEnvironment(env)
  );
}

/**
 * The member's GoGoPass, from their RevenueCat membership in the environment
 * whose benefits are honoured here (as the GoGoPass admin reads choose it).
 * Null when there is none or its period has ended, so an ended pass never
 * reads as one the kept account "keeps". `renews` is RevenueCat's
 * `will_renew`, the flag decision A blocks on.
 */
export function memberMergeGoGoPass(
  row: MemberMergeMembershipRow | null,
  now: Date,
  env: NodeJS.ProcessEnv = process.env,
): AdminV2MemberMergeGoGoPass | null {
  if (!row || !isGoGoPassRow(row, env)) return null;
  const endDate = validDate(row.end_date);
  if (!endDate || endDate.getTime() <= now.getTime()) return null;
  if (text(row.provider_status).toLowerCase() === 'expired') return null;
  return {
    entitlementId: ADMIN_V2_MEMBER_MERGE_ENTITLEMENT_ID,
    active: true,
    renews: row.will_renew === true,
    renewsAt: endDate.toISOString(),
    store: storeOf(row.provider_store),
  };
}

/**
 * The membership label: "GoGoPass" for a current pass, the tier's name for a
 * current admin-granted membership, otherwise "none".
 */
export function memberMergeMembershipLabel(
  row: MemberMergeMembershipRow | null,
  tierName: string | null,
  now: Date,
  env: NodeJS.ProcessEnv = process.env,
): string {
  if (!row) return 'none';
  if (row.source === 'revenuecat') {
    return memberMergeGoGoPass(row, now, env) ? 'GoGoPass' : 'none';
  }
  const endDate = validDate(row.end_date);
  const current =
    text(row.status).toLowerCase() === 'active' &&
    endDate !== null &&
    endDate.getTime() > now.getTime();
  return current && tierName ? tierName : 'none';
}

function sameValue(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

/** The facts whose values are equal, in the contract's order (as the mock compares them). */
export function memberMergeSameFacts(
  member: AdminV2MemberMergeAccount,
  other: AdminV2MemberMergeAccount,
): AdminV2MemberMergeFact[] {
  return ADMIN_V2_MEMBER_MERGE_FACTS.filter((fact) =>
    sameValue(member[fact], other[fact]),
  );
}
