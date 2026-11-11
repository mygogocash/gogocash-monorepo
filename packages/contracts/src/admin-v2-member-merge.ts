/**
 * Admin redesign v2, Phase 5 slice 4 (#4379): BE-09 merge two member
 * accounts, the types #4336 (the server) and #4337 (the admin page) build
 * against. The admin mock is `apps/admin/src/lib/mockAdminV2MemberMerge.ts`.
 *
 * This file is separate from `admin-v2-members-quest.ts` so the parallel
 * slice 3 (BE-10 GoGoPass reads) can edit that module without sharing lines.
 *
 * Paths, agreed here for #4336:
 * - `GET /admin/member-merges/preview?userId=&otherUserId=` — the compare
 *   sheet for boards 10A and 10C. Finding the other account by email, phone
 *   or member ID stays `GET /admin/members/lookup` (#4363). A lookup that
 *   finds nobody is board 10B; this preview is the sheet after a hit. Served
 *   by the API since #4336 slice A.
 * - `POST /admin/member-merges` — the merge write (board 10D). Until #4336
 *   slice B2 the API route is a guarded stub that moves nothing: see
 *   `ADMIN_V2_MEMBER_MERGE_NOT_READY_MESSAGE`.
 *
 * Who: Super Admin only. Every other role, including the Accountant, is 403
 * with `ADMIN_V2_MEMBER_MERGE_FORBIDDEN_MESSAGE`. Not `@MoneyApproval()`.
 * Country scope: the API reads both members inside the admin's assigned
 * markets. A member outside them is 403 "This record is outside your
 * assigned markets." Before that 403 the API reads only each member's id and
 * market, never a contact or sign-in field (#4336 slice B1). The 404 for an
 * unknown id still comes first, so a country-scoped Super Admin can tell an
 * unknown id from one outside their markets; accepted for a Super Admin only
 * route. The mock does not model scope.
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
 * no reversal. One rule for the preview and the write (#4336): the page's
 * "After the merge" wallet line and the write's `moved.walletBalance` are
 * both `sumMoneyLines` of the two cut balances, so board 10A and board 10D
 * show the same number. The kept wallet's own balance after the move is its
 * raw total cut once, which can differ from that sum by 0.01 (#4336 slice B1,
 * review L2 on #5165). Each cut drops less than 0.01 toward zero, so:
 * - both balances 0 or more: the wallet reads the sum or 0.01 more, never
 *   less (1,375.509 + 10.239 shows 1,385.73; the wallet reads 1,385.74);
 * - both below 0: the wallet reads the sum or 0.01 less, never more;
 * - one below 0: either way (1,375.501 + -10.239 shows 1,365.27; the wallet
 *   reads 1,365.26).
 * A total below 0 is what the member still owes: the member's own wallet
 * shows 0.00 for it (5.001 + -10.009 shows -5.00 here). The reconciliation
 * check on the write compares raw totals per currency, not this figure.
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
 * either account disabled (#5862 X3, the founder's #5376 rule that no admin
 * credit reaches a disabled account; the closed account's sign-ins would
 * also forward past its hold), either wallet frozen, either account erased
 * or waiting to be deleted, the
 * same id twice, an account already merged, an account outside Thailand
 * (founder, 1 Nov 2026, answer 1 A on #4336), or a withdrawal in progress on
 * both accounts (answer 2 A). Each write-time block answers 409 with its
 * message, found on the locked rows inside the write's transaction, and
 * nothing moves.
 *
 * `mergeId` is the idempotency key (#4336 slice B1, from the #5160 round-3
 * review). The page frees an id on a refusal and keeps it after a timeout, a
 * 5xx or the replay's coded 403 (rule 4). When a send of an id that got no
 * answer is sent again, only a 404, a 409 or the head-office-only 403 (all
 * answered after the lookup) frees it; a refusal that can answer before the
 * lookup keeps the id and says the first send may still go through (review
 * L2 on #5694). So the API keeps these rules:
 * 1. The `mergeId` lookup runs before any refusal check on the two
 *    accounts as they are now (404, 409 block), so a retry of a merge that
 *    went through is never `already_merged`: it is the 201 replay, or the
 *    replay's coded 403 when either stored account is now outside the
 *    admin's markets (rule 4). The checks that answer before the lookup (the
 *    role, the switch, a missing scope) are not about the accounts, and can
 *    still refuse such a retry.
 * 2. A repeat of a `mergeId` whose merge is still running answers 503 with
 *    `Retry-After`, never a 4xx, so the page keeps the id.
 * 3. A refusal leaves no record under its `mergeId`: the id is not reserved,
 *    and the same id may be sent again later. The replay's coded 403
 *    (`ADMIN_V2_MEMBER_MERGE_REPLAY_OUT_OF_SCOPE_CODE`) is not such a
 *    refusal: the merge under that id went through, so the page keeps the
 *    id. A refusal that answers before the lookup says nothing about an
 *    earlier send of the same id whose answer was lost; a new id for that
 *    pair is still refused (the closed account's merge pointer), so nothing
 *    moves twice.
 * 4. A finished `mergeId` for the same kept and closed accounts answers 201
 *    with `duplicate: true` and the first result, and moves nothing again.
 *    That result names both members and holds the reason and the picture
 *    names, so before it answers, the API checks both stored accounts
 *    against the admin's markets (when either is outside them, 403 with
 *    `ADMIN_V2_MEMBER_MERGE_REPLAY_OUT_OF_SCOPE_CODE` and its message, with
 *    nothing answered or logged; #4336, review L1 on #5671) and logs the
 *    replay as a personal-data read
 *    (`ADMIN_V2_MEMBER_MERGE_RESULT_READ_ACTION`, naming both members, never
 *    their data). If that read cannot be logged, the replay fails with a
 *    5xx and the page keeps the id (#4336, the #5601 privacy review).
 * 5. The same `mergeId` for another pair, or the same pair with the sides
 *    swapped, is 409 `ADMIN_V2_MEMBER_MERGE_KEY_REUSE_MESSAGE` with
 *    `ADMIN_V2_MEMBER_MERGE_KEY_REUSE_CODE`.
 * 6. Nothing in the route or the write answers 404, 409 or the head-office
 *    only 403 (`ADMIN_V2_MEMBER_MERGE_MYCASHBACK_HQ_ONLY_CODE`) before the
 *    `mergeId` lookup: the page reads those three as "the lookup found no
 *    finished merge" and frees a resent id on them
 *    (`mergeRefusalSettlesEarlierSend` in the admin's merge model). A check
 *    added in front of the write (the route wiring, the picture store, the
 *    scope) answers 400, 401, 403 with no code, 413, 501 or 503, never
 *    those three; the route wiring adds a route-level spec that pins it
 *    (review round 1 L3 on #5717).
 * The id is claimed atomically: the merge record is inserted first, inside
 * the write's transaction, on a unique index. One merge per account at a
 * time, in either direction: a write that touches an account another merge,
 * withdrawal or wallet change is writing at that moment answers 503
 * `ADMIN_V2_MEMBER_MERGE_ACCOUNT_BUSY_MESSAGE` with `Retry-After`; a retry
 * after the first merge commits gets the `already_merged` 409.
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
 * path with each query value redacted. Two 403s and one 409 carry a `code`,
 * all allowlisted on the API: `ADMIN_V2_MEMBER_MERGE_MYCASHBACK_HQ_ONLY_CODE`,
 * `ADMIN_V2_MEMBER_MERGE_REPLAY_OUT_OF_SCOPE_CODE` and
 * `ADMIN_V2_MEMBER_MERGE_KEY_REUSE_CODE`; for every other the
 * page shows `message`, and the filter would strip an unknown code. Which
 * rule blocked a merge that can still be drawn is `blocked` on the preview,
 * not on this envelope.
 */
export interface AdminV2MemberMergeErrorBody {
  statusCode: number;
  message: string;
  timestamp: string;
  path: string;
  /** Only on the two coded 403s and the key-reuse 409 below. */
  code?:
    | typeof ADMIN_V2_MEMBER_MERGE_MYCASHBACK_HQ_ONLY_CODE
    | typeof ADMIN_V2_MEMBER_MERGE_REPLAY_OUT_OF_SCOPE_CODE
    | typeof ADMIN_V2_MEMBER_MERGE_KEY_REUSE_CODE;
}

/**
 * 403 on the write (founder, 6 Nov 2026; privacy review L-P1 on #4336): the
 * account being closed has MyCashback accounts linked to it, and a merge
 * moves those links, which only head office may do (as the MyCashback
 * linking flow is head office only). A country- or region-scoped Super Admin
 * gets this before anything moves; head office merges as usual. A merge with
 * no MyCashback links to move keeps the scope rule above. Checked on the
 * locked rows, after the `mergeId` lookup and the market scope.
 */
export const ADMIN_V2_MEMBER_MERGE_MYCASHBACK_HQ_ONLY_CODE =
  "MEMBER_MERGE_MYCASHBACK_HQ_ONLY";
export const ADMIN_V2_MEMBER_MERGE_MYCASHBACK_HQ_ONLY_MESSAGE =
  "Only a head office admin can merge these accounts: the account being closed has MyCashback accounts linked to it.";

/**
 * 403 on a replay (rules 1, 3 and 4; #4336, review L1 on #5671): this
 * `mergeId` already merged this pair, but one of the two stored accounts is
 * now outside the admin's markets (an account's market or the admin's scope
 * changed after the merge, typically while its answer was lost and before
 * Try again). The merge went through and nothing moves again; only its
 * result is withheld, and no read is logged. Unlike every other 403 here it
 * is not "nothing moved": the page keeps the id, shows `message` as sent and
 * offers no Try again. The API answers it only after the lookup has found a
 * finished merge under this id for this same pair.
 */
export const ADMIN_V2_MEMBER_MERGE_REPLAY_OUT_OF_SCOPE_CODE =
  "MEMBER_MERGE_REPLAY_OUT_OF_SCOPE";
export const ADMIN_V2_MEMBER_MERGE_REPLAY_OUT_OF_SCOPE_MESSAGE =
  "This merge already went through, so nothing moved again. Its result can't be shown: one of the two accounts is now outside your assigned markets.";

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
/**
 * The key-reuse 409's code (rule 5): the shared request-key code, so the admin
 * error kit reads the admin's own earlier try, not someone else's change
 * (#5710 round 2).
 */
export const ADMIN_V2_MEMBER_MERGE_KEY_REUSE_CODE = "REQUEST_KEY_REUSED";
export const ADMIN_V2_MEMBER_MERGE_PICTURE_TYPE_MESSAGE =
  "Pictures must be JPG or PNG.";
/** `market_not_supported` (founder, 1 Nov 2026, answer 1 A on #4336). */
export const ADMIN_V2_MEMBER_MERGE_MARKET_MESSAGE =
  "Can't merge: only accounts in Thailand can be merged for now.";
/** `withdrawal_in_progress` (founder, 1 Nov 2026, answer 2 A on #4336). */
export const ADMIN_V2_MEMBER_MERGE_WITHDRAWAL_MESSAGE =
  "Can't merge: both accounts have a withdrawal in progress. Pay or reject one first.";
/**
 * 501 from the API's write while the switch is on and the write itself is
 * not built yet (#4336 slices A and B1, until slice B2). Nothing moves. Not
 * 503: a 503 on this path means a retry in a few seconds can pass; this
 * answer does not change on a retry.
 */
export const ADMIN_V2_MEMBER_MERGE_NOT_READY_MESSAGE =
  "Merging accounts is not available yet. Nothing was moved.";
/**
 * The API's own 503s on the merge write carry `Retry-After` with this many
 * seconds: the busy answer at the parser today, and the frame's 503s once
 * slice B2's route sets the header from `retryAfterSeconds`. Any 503 on this
 * path (a deploy drain's plain-text 503 included, which has neither header
 * nor message) means nothing was refused: the same request, with the same
 * `mergeId`, can pass on a retry.
 */
export const ADMIN_V2_MEMBER_MERGE_RETRY_AFTER_SECONDS = 5;
/**
 * 503 on the write: two merge writes are already in progress on this server,
 * with or without pictures, counted from the parser's gate until both the
 * body is read and the answer has ended (#5129). From slice B2 that includes
 * the merge itself, up to the 60 s slot limit.
 */
export const ADMIN_V2_MEMBER_MERGE_BUSY_MESSAGE =
  "The server is busy receiving another account merge. Try again in a few seconds.";
/** 503 on the write: this `mergeId` is still being merged (idempotency rule 2). */
export const ADMIN_V2_MEMBER_MERGE_RUNNING_MESSAGE =
  "This merge is still running. Nothing was moved twice. Try again in a few seconds.";
/** 503 on the write: another merge or money change is writing one of the two accounts. */
export const ADMIN_V2_MEMBER_MERGE_ACCOUNT_BUSY_MESSAGE =
  "One of these accounts is being changed right now. Nothing was moved. Try again in a few seconds.";
/** 503 on the write: the merge record store is not ready (its unique index). */
export const ADMIN_V2_MEMBER_MERGE_UNAVAILABLE_MESSAGE =
  "Merging accounts is unavailable for a moment. Nothing was moved. Try again in a few seconds.";
/**
 * 503 on the preview: a member's wallet balance cannot be read right now (an
 * offer's cashback policy is still being verified, a currency rate cannot be
 * read, or the withdrawal fee setting is missing). No read is logged; the
 * page's Try again reads again.
 */
export const ADMIN_V2_MEMBER_MERGE_BALANCE_UNAVAILABLE_MESSAGE =
  "This member's wallet balance can't be read right now. Try again in a few minutes.";
/** The closed account's name when its stored merged-into pointer is not a valid id. */
export const ADMIN_V2_MEMBER_MERGE_UNKNOWN_KEPT_NAME = "another account";
/**
 * The only launch market whose accounts merge for now (answer 1 A). A
 * member's market is `users.market`; one stored before that field existed
 * has none and is Thailand, the storage default.
 */
export const ADMIN_V2_MEMBER_MERGE_MARKET = "TH";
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
/**
 * The personal-data read a replay of a finished `mergeId` writes (rule 4):
 * the stored result shows both members' names, the reason and the picture
 * names again. A new merge writes `ADMIN_V2_MEMBER_MERGE_ACTIVITY_ACTION`
 * instead.
 */
export const ADMIN_V2_MEMBER_MERGE_RESULT_READ_ACTION =
  "member.merge_result_viewed";

/** The page's "Can't merge: <name>'s wallet is frozen." */
export function adminV2MemberMergeFrozenMessage(name: string): string {
  return `Can't merge: ${name}'s wallet is frozen.`;
}

/**
 * #5862 X3: "Can't merge: <name>'s account is disabled." A disabled account
 * cannot sign in, often because of a fraud or support hold (founder
 * decision, 3 Nov 2026, #5376: every admin credit refuses it).
 */
export function adminV2MemberMergeDisabledMessage(name: string): string {
  return `Can't merge: ${name}'s account is disabled.`;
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

/**
 * The account a closed account went into. On the API the kept account's name
 * is shown only when that account is inside the admin's markets (its id
 * otherwise), and its id joins the preview's read log. A stored pointer that
 * is not a valid id still reads as merged (fail closed): `userId` is "" and
 * `name` is `ADMIN_V2_MEMBER_MERGE_UNKNOWN_KEPT_NAME`.
 */
export interface AdminV2MemberMergeClosedInto {
  userId: string;
  name: string;
}

/**
 * One account on the compare sheet. Every key is sent; a missing fact is
 * null, 0 or an empty list, never an absent key. `walletBalance` is already
 * cut to 2 decimals. `questPoints` is this month's whole points.
 *
 * On the API (#4336): `walletBalance` is the account's signed THB ledger
 * (cashback less reserved withdrawals plus wallet adjustments), so an account
 * that still owes a partner take-back reads below 0 here, where its wallet
 * shows 0; the merge adds the two ledgers, so the sheet shows what is added.
 * `pendingWithdrawals` counts unfinished withdrawals (pending, or waiting for
 * the member's payout details), the ones `withdrawal_in_progress` blocks on.
 * `questPoints` is the points added less taken back this Bangkok calendar
 * month. `lastLogin` is null until the API stores sign-ins.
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
  /**
   * #5862 X3: the account is disabled (`users.disabled`): it cannot sign
   * in. An erased account is also disabled; it reads `deletion: "erased"`.
   */
  disabled: boolean;
  gogopass: AdminV2MemberMergeGoGoPass | null;
  /** Set once this account was merged into another. */
  mergedInto: AdminV2MemberMergeClosedInto | null;
  deletion: AdminV2MemberMergeDeletion;
}

/**
 * Why Merge accounts stays off. The page shows `message` as it is.
 * Checked in this order, first hit wins: `switched_off` (only while the
 * switch is off), `erased`, `deletion_scheduled`, `already_merged`,
 * `account_disabled` (#5862 X3: closed before disabled before frozen, as
 * every admin credit checks them; the other account when both are),
 * `wallet_frozen` (the other account when both are frozen), `both_gogopass`,
 * `market_not_supported` (the other account when neither is in Thailand),
 * `withdrawal_in_progress` (both accounts have `pendingWithdrawals` above 0;
 * a pair rule). `adminV2MemberMergeBlock` is that order, shared by the API
 * and the admin mock.
 */
export const ADMIN_V2_MEMBER_MERGE_BLOCK_CODES = [
  "switched_off",
  "erased",
  "deletion_scheduled",
  "already_merged",
  "account_disabled",
  "wallet_frozen",
  "both_gogopass",
  "market_not_supported",
  "withdrawal_in_progress",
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
 * The facts of one account a block reads. A full sheet account is one; the
 * API's write re-check builds only these, from the rows it locked.
 */
export type AdminV2MemberMergeBlockFacts = Pick<
  AdminV2MemberMergeAccount,
  | "userId"
  | "name"
  | "deletion"
  | "mergedInto"
  | "disabled"
  | "walletFrozen"
  | "gogopass"
  | "pendingWithdrawals"
>;

/**
 * What decides the block besides the two sheets. `markets` holds each
 * account's launch market (`users.market`, upper case, null when the account
 * has none stored); it is not on the sheet.
 */
export interface AdminV2MemberMergeBlockInput {
  member: AdminV2MemberMergeBlockFacts;
  other: AdminV2MemberMergeBlockFacts;
  switchedOff: boolean;
  markets: { member: string | null; other: string | null };
}

/** A missing market is Thailand, the storage default; anything else must be "TH". */
function adminV2MemberMergeInThailand(market: string | null): boolean {
  return market === null || market === ADMIN_V2_MEMBER_MERGE_MARKET;
}

/**
 * The first block for a pair in `ADMIN_V2_MEMBER_MERGE_BLOCK_CODES` order, or
 * null when the pair can merge. The preview sends it as `blocked`; the write
 * answers 409 with its `message`. Where a rule can hit either account, the
 * other account (the one found) is named first.
 */
export function adminV2MemberMergeBlock(
  input: AdminV2MemberMergeBlockInput,
): AdminV2MemberMergeBlock | null {
  const { member, other } = input;
  const either = [other, member];
  if (input.switchedOff) {
    return {
      code: "switched_off",
      message: ADMIN_V2_MEMBER_MERGE_OFF_MESSAGE,
      userId: null,
    };
  }
  const erased = either.find((row) => row.deletion === "erased");
  if (erased) {
    return {
      code: "erased",
      message: ADMIN_V2_MEMBER_MERGE_ERASED_MESSAGE,
      userId: erased.userId,
    };
  }
  const scheduled = either.find((row) => row.deletion === "scheduled");
  if (scheduled) {
    return {
      code: "deletion_scheduled",
      message: ADMIN_V2_MEMBER_MERGE_DELETION_SCHEDULED_MESSAGE,
      userId: scheduled.userId,
    };
  }
  const merged = either.find((row) => row.mergedInto !== null);
  if (merged?.mergedInto) {
    return {
      code: "already_merged",
      message: adminV2MemberMergeAlreadyMessage(merged.mergedInto.name),
      userId: merged.userId,
    };
  }
  const disabled = either.find((row) => row.disabled);
  if (disabled) {
    return {
      code: "account_disabled",
      message: adminV2MemberMergeDisabledMessage(disabled.name),
      userId: disabled.userId,
    };
  }
  const frozen = either.find((row) => row.walletFrozen);
  if (frozen) {
    return {
      code: "wallet_frozen",
      message: adminV2MemberMergeFrozenMessage(frozen.name),
      userId: frozen.userId,
    };
  }
  if (member.gogopass?.renews === true && other.gogopass?.renews === true) {
    return {
      code: "both_gogopass",
      message: ADMIN_V2_MEMBER_MERGE_BOTH_PASS_MESSAGE,
      userId: null,
    };
  }
  const abroad = !adminV2MemberMergeInThailand(input.markets.other)
    ? other
    : !adminV2MemberMergeInThailand(input.markets.member)
      ? member
      : null;
  if (abroad) {
    return {
      code: "market_not_supported",
      message: ADMIN_V2_MEMBER_MERGE_MARKET_MESSAGE,
      userId: abroad.userId,
    };
  }
  if (member.pendingWithdrawals > 0 && other.pendingWithdrawals > 0) {
    return {
      code: "withdrawal_in_progress",
      message: ADMIN_V2_MEMBER_MERGE_WITHDRAWAL_MESSAGE,
      userId: null,
    };
  }
  return null;
}

/**
 * `GET /admin/member-merges/preview`. `member` is `userId` (the profile the
 * admin started from) and `other` is `otherUserId`. 400 when an id is not
 * 24 hex (the mock also accepts its `u<n>` ids) or the two ids are the same.
 * 404 `ADMIN_V2_MEMBER_MERGE_NOT_FOUND_MESSAGE` when either member is unknown.
 * 403 on the API when either member is outside the admin's markets. 503 on
 * the API `ADMIN_V2_MEMBER_MERGE_BALANCE_UNAVAILABLE_MESSAGE` when a member's
 * wallet balance cannot be read right now; no other 400 or 503 comes from
 * the balance read. 200 when both exist, including when
 * `blocked` is set: board 10C is a 200, and so is the sheet while the switch
 * is off (`switched_off`). Every 200 is logged as one
 * `ADMIN_V2_MEMBER_MERGE_PREVIEW_ACTION` read naming both members, and the
 * account each was merged into when one is shown.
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
 *
 * Before any of that, on the API: a role below Super Admin is 403
 * `ADMIN_V2_MEMBER_MERGE_FORBIDDEN_MESSAGE`; with the switch off, 403
 * `ADMIN_V2_MEMBER_MERGE_OFF_MESSAGE`. With the switch off a body over 256 KB
 * (pictures usually take a write over it; one small picture may not) is 413
 * "Request body is too large" before that 403, since only a switched-on
 * merge is read at 6 MiB (#5129). With it on, a write that arrives while two
 * merge writes are already in progress on this server is 503
 * `ADMIN_V2_MEMBER_MERGE_BUSY_MESSAGE` with `Retry-After` before its body is
 * read.
 *
 * After the body: the `mergeId` rules above, then 404, 403 (scope) and the
 * 409 blocks. The write's other 503s, each with `Retry-After` once slice
 * B2's route sets it: `ADMIN_V2_MEMBER_MERGE_RUNNING_MESSAGE` (this id is
 * still running), `ADMIN_V2_MEMBER_MERGE_ACCOUNT_BUSY_MESSAGE` (an account
 * is being written) and `ADMIN_V2_MEMBER_MERGE_UNAVAILABLE_MESSAGE` (the
 * record store is not ready). A deploy drain answers a plain 503 with
 * neither; any 503 means nothing was refused.
 * Until #4336 slice B2, a write that passes the switch is 501
 * `ADMIN_V2_MEMBER_MERGE_NOT_READY_MESSAGE` and nothing moves.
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
