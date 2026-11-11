import mongoose, { Types } from 'mongoose';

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

import {
  assertInScope,
  marketCodesOf,
  type AdminGeoAccess,
} from 'src/admin/scope/admin-geo-scope';
import { isSyntheticFirebaseId } from 'src/auth/social-link-policy';
import { resolveGoGoPassBenefitEnvironment } from 'src/customer-billing/gogopass-benefits';
import { isCountedMobile } from 'src/user/sign-in-methods';

/**
 * #4336 slice A: the pure rules that turn stored rows into the merge compare
 * sheet (`packages/contracts/src/admin-v2-member-merge.ts`). No reads here;
 * MemberMergePreviewService loads the rows.
 */

/**
 * The only `users` fields read before the scope check (#4336 slice B1, L1 of
 * the #5165 review): no contact or sign-in field of a member outside the
 * admin's markets is loaded.
 */
export const MEMBER_MERGE_SCOPE_PROJECTION = { _id: 1, market: 1 } as const;

/**
 * Both stored forms of a member id. `user_id` on withdraws, withdraw methods,
 * conversions and points is a Mixed path (#2867,
 * `audit/mixed-object-id-paths.ts`) that Mongoose does not cast, so a filter
 * on one form misses rows stored in the other. `memberships.user_id` is an
 * ObjectId path since #2867: Mongoose casts both forms to the ObjectId there.
 */
export function memberMergeIdForms(id: Types.ObjectId): {
  $in: [Types.ObjectId, string];
} {
  return mongoose.trusted({ $in: [id, id.toHexString()] });
}

/**
 * The name shown for the account a closed account went into (L5 of the #5165
 * review): it is a third member, so its name only inside the admin's
 * markets, its id otherwise or when the row is gone.
 */
export function memberMergeKeptName(
  kept: MemberMergeUserRow | null,
  keptId: Types.ObjectId,
  access: AdminGeoAccess,
): string {
  if (!kept) return keptId.toHexString();
  try {
    assertInScope(marketCodesOf(kept), access.countrySet);
  } catch {
    return keptId.toHexString();
  }
  return memberMergeName(kept);
}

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
  // #5862 X3: a disabled account is a block (founder decision #5376).
  disabled: 1,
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
  disabled?: unknown;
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
function memberMergeGoGoPass(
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

/** The later date first; a missing date last. */
function laterFirst(left: Date | null, right: Date | null): number {
  return (right?.getTime() ?? -Infinity) - (left?.getTime() ?? -Infinity);
}

/**
 * The member's GoGoPass from all of their `memberships` rows (#4336 slice B1,
 * L3 of the #5165 review). While `memberships.user_id` was Mixed (#2867), its
 * unique index treated an ObjectId and its hex string as different keys, so
 * a member could hold one row under each form: a legacy admin row under the
 * string and the RevenueCat projector's row under the ObjectId. Every row is
 * read; the pass is chosen by rule, never by which row Mongo returns first: a
 * renewing pass wins (so `both_gogopass` cannot be skipped), then the later
 * period end, then the store name.
 */
export function memberMergeGoGoPassOf(
  rows: readonly MemberMergeMembershipRow[],
  now: Date,
  env: NodeJS.ProcessEnv = process.env,
): AdminV2MemberMergeGoGoPass | null {
  const passes = rows
    .map((row) => memberMergeGoGoPass(row, now, env))
    .filter((pass): pass is AdminV2MemberMergeGoGoPass => pass !== null);
  passes.sort(
    (left, right) =>
      Number(right.renews) - Number(left.renews) ||
      laterFirst(new Date(left.renewsAt), new Date(right.renewsAt)) ||
      String(left.store).localeCompare(String(right.store)),
  );
  return passes[0] ?? null;
}

/**
 * The admin-granted membership the label names when there is no current
 * pass: a current, active, non-RevenueCat row, the latest end first, then the
 * tier id, so two rows under the two id forms always give the same answer.
 */
export function memberMergeTierRow(
  rows: readonly MemberMergeMembershipRow[],
  now: Date,
): MemberMergeMembershipRow | null {
  const current = rows.filter((row) => {
    const endDate = validDate(row.end_date);
    return (
      row.source !== 'revenuecat' &&
      text(row.status).toLowerCase() === 'active' &&
      endDate !== null &&
      endDate.getTime() > now.getTime()
    );
  });
  current.sort(
    (left, right) =>
      laterFirst(validDate(left.end_date), validDate(right.end_date)) ||
      String(left.tier_id).localeCompare(String(right.tier_id)),
  );
  return current[0] ?? null;
}

/**
 * Where `users.merged_into_user_id` points (#4336 slice B1, L4 of the #5165
 * review). Fails closed: any stored value other than null or absent means the
 * account was merged. A value that is not an id still reads as merged, with no
 * id to name, so a wrong-typed write can never reopen a closed account.
 */
export type MemberMergePointer =
  { merged: false } | { merged: true; keptId: Types.ObjectId | null };

export function memberMergePointer(value: unknown): MemberMergePointer {
  if (value === undefined || value === null) return { merged: false };
  if (value instanceof Types.ObjectId) return { merged: true, keptId: value };
  if (typeof value === 'string' && /^[0-9a-f]{24}$/i.test(value)) {
    return { merged: true, keptId: new Types.ObjectId(value.toLowerCase()) };
  }
  return { merged: true, keptId: null };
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
