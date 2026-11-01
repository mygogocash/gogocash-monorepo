/**
 * Admin redesign v2, Phase 5 slice 4 (#4379): BE-09 merge two member
 * accounts, the types #4336 (the server) and #4337 (the admin page) build
 * against. The admin mock is `apps/admin/src/lib/mockAdminV2MemberMerge.ts`.
 *
 * This file is separate from `admin-v2-members-quest.ts` so the parallel
 * slice 3 (BE-10 GoGoPass reads) can edit that module without sharing lines.
 *
 * Paths, agreed here for #4336 (nothing in the API serves them yet):
 * - `GET /admin/member-merges/preview?userId=&otherUserId=` — the compare
 *   sheet for boards 10A and 10C. Finding the other account by email, phone
 *   or member ID stays `GET /admin/members/lookup` (#4363). A lookup that
 *   finds nobody is board 10B; this preview is the sheet after a hit.
 * - `POST /admin/member-merges` — the merge write (board 10D).
 *
 * Who: Super Admin only. Every other role, including the Accountant, is 403
 * with `ADMIN_V2_MEMBER_MERGE_FORBIDDEN_MESSAGE`. Not `@MoneyApproval()`.
 *
 * Switch: `ADMIN_V2_MEMBER_MERGE_SWITCH` (`MEMBER_MERGE_ENABLED`), default
 * off on the API (D9, #4348). With it off the write moves nothing and answers
 * 403 `ADMIN_V2_MEMBER_MERGE_OFF_MESSAGE`. The preview still answers, with
 * `blocked.code` `switched_off`, so the page can draw the sheet and keep
 * Merge accounts off. The founder flips the switch after the staging dry run.
 *
 * Money: wallet amounts are major units (THB). Each balance is cut to 2
 * decimals with `cutMoney2`, and the kept balance is `sumMoneyLines` of the
 * two, so the add cuts and never rounds (#3106). No referral bonus, no fee,
 * no reversal.
 *
 * GoGoPass (founder, 1 Nov 2026, decision A on #4336): the entitlement id is
 * `gogopass`. When both accounts still renew, the merge is blocked
 * (`both_gogopass`) until the member cancels one in the store. A pass that
 * no longer renews does not block, its leftover days are not added, and it
 * does not move onto an account that has no renewing pass. A renewing pass
 * moves onto the kept account only when the kept account is not itself
 * renewing (`adminV2MemberMergeGoGoPassOutcome`).
 *
 * Refused at merge time, not only on the preview (re-checked on the write):
 * either wallet frozen, either account erased or waiting to be deleted, the
 * same id twice, or an account already merged. One `mergeId` is the
 * idempotency key: the same pair again answers the first result and moves
 * nothing twice; the same id for a different pair is 409.
 *
 * The kept account keeps its user id, email, phone and credit score. The
 * other account closes: its admin line is `Merged into <kept name>`.
 * Pictures are optional JPG or PNG, at most four, each at most 1 MB decoded,
 * sent as base64 in the JSON body. The API writes one Platform activity
 * entry (`ADMIN_V2_MEMBER_MERGE_ACTIVITY_ACTION`) inside the same transaction,
 * and logs the preview as `ADMIN_V2_MEMBER_MERGE_PREVIEW_ACTION`.
 *
 * Field case is camelCase (a brand-new shape). Erasable TypeScript only: the
 * API loads this file at Node runtime.
 */

/* ---------- Errors ---------- */

/**
 * What a refused request answers with. The API's global filter sends
 * `{ statusCode, message, timestamp, path }`. `message` is one string; a
 * list of validation messages is joined with ", ". `path` is the request
 * path with each query value redacted. No refusal below carries a `code`:
 * the page shows `message`, and the filter would strip an unknown code.
 * Which rule blocked a merge that can still be drawn is `blocked` on the
 * preview, not on this envelope.
 */
export interface AdminV2MemberMergeErrorBody {
  statusCode: number;
  message: string;
  timestamp: string;
  path: string;
}

export const ADMIN_V2_MEMBER_MERGE_FORBIDDEN_MESSAGE =
  "You don't have permission for this action. Ask an administrator if you need access.";
export const ADMIN_V2_MEMBER_MERGE_OFF_MESSAGE =
  "Merging accounts is switched off.";
export const ADMIN_V2_MEMBER_MERGE_SAME_ACCOUNT_MESSAGE =
  "Choose two different accounts.";
export const ADMIN_V2_MEMBER_MERGE_NOT_FOUND_MESSAGE = "User not found";
export const ADMIN_V2_MEMBER_MERGE_BAD_ID_MESSAGE =
  "The user id you provided is not valid.";
export const ADMIN_V2_MEMBER_MERGE_BOTH_PASS_MESSAGE =
  "Both accounts have GoGoPass. Ask the member to cancel one in the App Store or Google Play first.";
export const ADMIN_V2_MEMBER_MERGE_ERASED_MESSAGE =
  "Can't merge: this member's personal data was deleted.";
export const ADMIN_V2_MEMBER_MERGE_DELETION_SCHEDULED_MESSAGE =
  "Can't merge: this member is waiting to be deleted.";
export const ADMIN_V2_MEMBER_MERGE_CONFIRM_MESSAGE =
  "Tick that you checked both accounts belong to this member.";
export const ADMIN_V2_MEMBER_MERGE_KEY_REUSE_MESSAGE =
  "This mergeId is already bound to a different merge.";
export const ADMIN_V2_MEMBER_MERGE_PICTURE_TYPE_MESSAGE =
  "Pictures must be JPG or PNG.";
export const ADMIN_V2_MEMBER_MERGE_REASON_MAX_LENGTH = 500;
export const ADMIN_V2_MEMBER_MERGE_ID_MAX_LENGTH = 128;
export const ADMIN_V2_MEMBER_MERGE_MAX_PICTURES = 4;
/** Decoded size. The write is JSON, so four pictures stay under about 6 MB on the wire. */
export const ADMIN_V2_MEMBER_MERGE_MAX_PICTURE_BYTES = 1024 * 1024;
export const ADMIN_V2_MEMBER_MERGE_FILE_NAME_MAX_LENGTH = 120;

/** D9. Only the literal `1` turns the merge on; unset keeps it off. */
export const ADMIN_V2_MEMBER_MERGE_SWITCH = "MEMBER_MERGE_ENABLED";

export const ADMIN_V2_MEMBER_MERGE_PREVIEW_PATH =
  "/admin/member-merges/preview";
export const ADMIN_V2_MEMBER_MERGE_PATH = "/admin/member-merges";
export const ADMIN_V2_MEMBER_MERGE_PREVIEW_ACTION =
  "member.merge_preview_viewed";
export const ADMIN_V2_MEMBER_MERGE_ACTIVITY_ACTION = "member.accounts_merged";

/** The page's "Can't merge: <name>'s wallet is frozen." */
export function adminV2MemberMergeFrozenMessage(name: string): string {
  return `Can't merge: ${name}'s wallet is frozen.`;
}

/** The closed account's admin line on its user id. */
export function adminV2MemberMergeClosedLabel(keptName: string): string {
  return `Merged into ${keptName}`;
}

/** 409 when a write targets an account that was already merged. */
export function adminV2MemberMergeAlreadyMessage(keptName: string): string {
  return `Can't merge: this account was merged into ${keptName}.`;
}

/* ---------- The compare sheet ---------- */

/**
 * Sign-in methods that move with the closing account. The member can then
 * sign in to the kept account with either account's methods. This is the
 * linked-method list, not the sign-in log's `authMethod`.
 */
export const ADMIN_V2_MEMBER_MERGE_SIGN_IN_METHODS = [
  "email",
  "phone",
  "line",
  "google",
  "apple",
] as const;
export type AdminV2MemberMergeSignInMethod =
  (typeof ADMIN_V2_MEMBER_MERGE_SIGN_IN_METHODS)[number];

export const ADMIN_V2_MEMBER_MERGE_STORES = [
  "app_store",
  "play_store",
  "web",
] as const;
export type AdminV2MemberMergeStore =
  (typeof ADMIN_V2_MEMBER_MERGE_STORES)[number];

/** The entitlement id is frozen: `gogopass`. */
export const ADMIN_V2_MEMBER_MERGE_ENTITLEMENT_ID = "gogopass";

export interface AdminV2MemberMergeGoGoPass {
  entitlementId: typeof ADMIN_V2_MEMBER_MERGE_ENTITLEMENT_ID;
  /** True while the current period has not ended. */
  active: boolean;
  /** True while the store will charge again. Decision A blocks only this. */
  renews: boolean;
  /** When the current period ends (ISO 8601). */
  renewsAt: string;
  store: AdminV2MemberMergeStore | null;
}

export const ADMIN_V2_MEMBER_MERGE_GOGOPASS_MOVES = [
  "moved",
  "kept",
  "none",
] as const;
export type AdminV2MemberMergeGoGoPassMove =
  (typeof ADMIN_V2_MEMBER_MERGE_GOGOPASS_MOVES)[number];

/**
 * What happens to GoGoPass on an allowed merge. Do not call this when both
 * accounts renew: that merge is blocked and nothing moves.
 * - `moved`: the closing account renews and the kept one does not. The
 *   renewing pass (its `renewsAt`) becomes the kept account's pass. Leftover
 *   days on a cancelled pass are not added.
 * - `kept`: the kept account already has a pass. It stays as it is.
 * - `none`: the kept account has no pass, and the closing pass does not
 *   renew, so nothing is copied across.
 */
export function adminV2MemberMergeGoGoPassOutcome(
  kept: AdminV2MemberMergeGoGoPass | null,
  closed: AdminV2MemberMergeGoGoPass | null,
): AdminV2MemberMergeGoGoPassMove {
  if (closed?.renews === true && kept?.renews !== true) return "moved";
  if (kept) return "kept";
  return "none";
}

export const ADMIN_V2_MEMBER_MERGE_DELETIONS = [
  "none",
  "scheduled",
  "erased",
] as const;
export type AdminV2MemberMergeDeletion =
  (typeof ADMIN_V2_MEMBER_MERGE_DELETIONS)[number];

/**
 * Facts the page puts side by side. `same` on the preview lists the keys
 * whose values are equal, in this order (the "Same on both" pills).
 */
export const ADMIN_V2_MEMBER_MERGE_FACTS = [
  "email",
  "phone",
  "signInMethods",
  "memberSince",
  "lastLogin",
  "walletBalance",
  "conversions",
  "friendsInvited",
  "withdrawals",
  "pendingWithdrawals",
  "questPoints",
  "payoutMethods",
  "membership",
  "creditScore",
  "walletFrozen",
  "gogopass",
] as const;
export type AdminV2MemberMergeFact =
  (typeof ADMIN_V2_MEMBER_MERGE_FACTS)[number];

export interface AdminV2MemberMergeClosedInto {
  userId: string;
  name: string;
}

/**
 * One account on the compare sheet. Every key is sent; a missing fact is
 * null, 0 or an empty list, never an absent key. `walletBalance` is already
 * cut to 2 decimals. `questPoints` is this month's whole points.
 */
export interface AdminV2MemberMergeAccount {
  userId: string;
  name: string;
  email: string | null;
  phone: string | null;
  signInMethods: AdminV2MemberMergeSignInMethod[];
  /** When the account opened (ISO 8601). */
  memberSince: string;
  /** The last sign-in (ISO 8601), or null. */
  lastLogin: string | null;
  walletBalance: number;
  conversions: number;
  friendsInvited: number;
  withdrawals: number;
  pendingWithdrawals: number;
  questPoints: number;
  /** Saved payout methods. The kept account's default stays the default. */
  payoutMethods: number;
  /** The membership label ("Basic", "GoGoPass", or "none"). */
  membership: string;
  creditScore: number;
  walletFrozen: boolean;
  /** Who froze the wallet; null when it is not frozen. */
  walletFrozenBy: string | null;
  walletFrozenAt: string | null;
  gogopass: AdminV2MemberMergeGoGoPass | null;
  /** Set once this account was merged into another. */
  mergedInto: AdminV2MemberMergeClosedInto | null;
  deletion: AdminV2MemberMergeDeletion;
}

/**
 * Why Merge accounts stays off. The page shows `message` as it is.
 * Checked in this order, first hit wins: `switched_off` (only while the
 * switch is off), `erased`, `deletion_scheduled`, `already_merged`,
 * `wallet_frozen` (the other account when both are frozen), `both_gogopass`.
 */
export const ADMIN_V2_MEMBER_MERGE_BLOCK_CODES = [
  "switched_off",
  "erased",
  "deletion_scheduled",
  "already_merged",
  "wallet_frozen",
  "both_gogopass",
] as const;
export type AdminV2MemberMergeBlockCode =
  (typeof ADMIN_V2_MEMBER_MERGE_BLOCK_CODES)[number];

export interface AdminV2MemberMergeBlock {
  code: AdminV2MemberMergeBlockCode;
  message: string;
  /** The account the sentence is about; null for a switch or a pair rule. */
  userId: string | null;
}

/**
 * `GET /admin/member-merges/preview`. `member` is `userId` (the profile the
 * admin started from) and `other` is `otherUserId`. 400 when an id is not
 * 24 hex (the mock also accepts its `u<n>` ids) or the two ids are the same.
 * 404 `ADMIN_V2_MEMBER_MERGE_NOT_FOUND_MESSAGE` when either member is unknown.
 * 200 when both exist, including when `blocked` is set: board 10C is a 200.
 */
export interface AdminV2MemberMergePreviewResponse {
  member: AdminV2MemberMergeAccount;
  other: AdminV2MemberMergeAccount;
  /** Equal facts, in `ADMIN_V2_MEMBER_MERGE_FACTS` order. */
  same: AdminV2MemberMergeFact[];
  blocked: AdminV2MemberMergeBlock | null;
  readAction: typeof ADMIN_V2_MEMBER_MERGE_PREVIEW_ACTION;
}

/* ---------- The write ---------- */

export const ADMIN_V2_MEMBER_MERGE_PICTURE_TYPES = [
  "image/jpeg",
  "image/png",
] as const;
export type AdminV2MemberMergePictureType =
  (typeof ADMIN_V2_MEMBER_MERGE_PICTURE_TYPES)[number];

/**
 * One optional proof picture. `dataBase64` is the file, standard base64 with
 * no `data:` prefix, at most `ADMIN_V2_MEMBER_MERGE_MAX_PICTURE_BYTES` once
 * decoded. JPG or PNG only. At most `ADMIN_V2_MEMBER_MERGE_MAX_PICTURES`.
 */
export interface AdminV2MemberMergePicture {
  fileName: string;
  contentType: AdminV2MemberMergePictureType;
  dataBase64: string;
}

/** A picture as the activity entry and the 201 answer keep it: no bytes. */
export interface AdminV2MemberMergeStoredPicture {
  fileName: string;
  contentType: AdminV2MemberMergePictureType;
}

/**
 * `POST /admin/member-merges`. Any other key is 400 "property <key> should
 * not exist". Then, in order: `keptUserId` and `closedUserId` (the same id
 * rules as the preview, and the same-account 400), `reason` (trimmed, 1 to
 * 500 characters), `mergeId` (1 to 128 of A-Z a-z 0-9 . _ : -), `confirmed`
 * (exactly true), `pictures` when sent.
 */
export interface AdminV2MemberMergeRequest {
  keptUserId: string;
  closedUserId: string;
  reason: string;
  /** The idempotency key. A retry of this id moves nothing twice. */
  mergeId: string;
  /** The tick "I checked both accounts belong to <name>". */
  confirmed: boolean;
  pictures?: AdminV2MemberMergePicture[];
}

export interface AdminV2MemberMergeMoved {
  /** The kept account's balance after the add (cut, not rounded). */
  walletBalance: number;
  conversions: number;
  friendsInvited: number;
  withdrawals: number;
  pendingWithdrawals: number;
  questPoints: number;
  /** How many payout methods moved. The kept default stays the default. */
  payoutMethods: number;
  gogopass: AdminV2MemberMergeGoGoPassMove;
  /** The kept account's methods after the closing account's methods moved. */
  signInMethods: AdminV2MemberMergeSignInMethod[];
}

/**
 * `POST /admin/member-merges`, 201. `duplicate` is true only when this
 * `mergeId` already merged this pair. The closed account's records stay;
 * `closedLabel` is the admin line on its user id.
 */
export interface AdminV2MemberMergeResponse {
  mergeId: string;
  duplicate: boolean;
  /** When the merge was recorded (ISO 8601). */
  mergedAt: string;
  mergedBy: string;
  keptUserId: string;
  keptName: string;
  closedUserId: string;
  closedLabel: string;
  reason: string;
  pictures: AdminV2MemberMergeStoredPicture[];
  moved: AdminV2MemberMergeMoved;
  activityAction: typeof ADMIN_V2_MEMBER_MERGE_ACTIVITY_ACTION;
}
