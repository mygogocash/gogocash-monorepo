/**
 * Admin redesign v2, Phase 4 contracts (#4378), BE-12: give a list of
 * rewards in one confirmation, pay a reward later, and cancel a later payout
 * (page 4, Rewards and compensation). The types #3504 (the server) and #4373
 * (the page) build against. The admin mock is
 * `apps/admin/src/lib/mockAdminV2Rewards.ts`.
 *
 * Its own file, not `admin-v2-money-home.ts`, so the dashboard insights work
 * can keep editing that module without sharing lines (as the member merge
 * split from the members module, #4379).
 *
 * Founder decision A on #3504 (1 Nov 2026):
 * - Each reward pays on its own. A frozen wallet or an unknown member is
 *   `not_given`, the rest pay, and a retry never pays twice.
 * - At most 10,000.00 THB or 300.00 USD per reward
 *   (`ADMIN_V2_REWARD_CAP_MINOR`).
 * - A frozen wallet is never paid, now or later.
 * - A later payout can be cancelled until it pays, and it is recorded when
 *   the money moves: before then there is no reward record, no balance
 *   change and no Cash flow line.
 * Founder decisions on #3504 after the #5197 review (1 Nov 2026):
 * - (a) A: besides the cap per reward, one member gets at most 10,000.00 THB
 *   or 300.00 USD in total across the rows of one list
 *   (`ADMIN_V2_REWARD_MEMBER_LIST_CAP_MINOR`). The cap is per currency:
 *   10,000.00 THB and 300.00 USD are two separate totals, so one member can
 *   get both in one list, and the two are never converted or added. Refused
 *   as the cap per reward is: a 400 `REWARD_OVER_CAP` for the whole list,
 *   naming the member and the rows (`adminV2RewardListProblem`).
 * - (b) A: an account closed before a later payout's time is not paid: the
 *   payout is `not_given` with `account_closed`, the row form of #5124's
 *   `MEMBER_ACCOUNT_CLOSED`. Closed is `adminV2RewardAccountClosed`:
 *   anonymized, scheduled for deletion, or merged into another account
 *   (#4336 sets only `merged_into_user_id` on the closed one; read fail
 *   closed, as #5199 reads it). A row paying now, or scheduling, to such an
 *   account is refused the same way.
 * Founder decision on #5376 (3 Nov 2026): every admin credit refuses a
 * disabled account (`disabled: true`: the member cannot sign in), as it
 * refuses a closed one. A row paying now or scheduling, and a later payout at
 * its time, to a disabled account is `not_given` with `account_disabled`, the
 * row form of #5325's 403 `MEMBER_ACCOUNT_DISABLED`, read from the same
 * locked member row after the closed check (anonymizing also sets
 * `disabled`) and before the frozen one.
 *
 * What #3504's server must store, beyond today's reward record:
 * - On a reward a later payout paid: `scheduled_id`, `pay_at` and `late`, so
 *   its `given` row can show them.
 * - `pay_at` in the key's effect (the idempotency comparison), next to kind,
 *   reason, reference, amount and currency: the instant
 *   `adminV2RewardPayAtMs` reads from the sent `pay_at`, in UTC milliseconds,
 *   or null only when the row sent none. Never the text: the same instant
 *   written with another offset is the same `pay_at`. This holds for a later
 *   payout and for a row paid now alike, so the same list sent again
 *   replays, even after its `pay_at` has passed, and the same key sent with
 *   another `pay_at`, or without one, answers `key_conflict`. Today's
 *   `commitWalletAdjustment` effect hash (`wallet-adjustment-command.ts`)
 *   leaves `pay_at` out, so #3504 adds it to the hash for list rows. A later
 *   payout has no wallet adjustment until it pays, so its effect is kept on
 *   the scheduled payout under the same key, and a list sent again before it
 *   pays is compared with that. Whether a `given` row shows `pay_at` (only
 *   when a later payout paid it) is a separate display rule.
 *
 * Routes, all NEW (#3504 builds them). Today's API answers 404 for the two
 * writes and 400 "property status should not exist" for `status`, so a
 * client sends them only once #3504 ships:
 * - `POST /admin/rewards/give` (`ADMIN_V2_REWARD_GIVE_PATH`): the list (S1),
 *   with an optional later payout per row (S2).
 * - `POST /admin/rewards/scheduled/:id/cancel` (`adminV2RewardCancelPath`):
 *   cancel a later payout (S2).
 * - `GET /admin/rewards` (`ADMIN_V2_REWARD_HISTORY_PATH`) gains `status`;
 *   without it the answer is `given`, which is today's answer.
 *
 * Who, on both writes: the single give's guard (`withdraw.controller.ts`,
 * `create-conversion-reward`), `@Roles('superadmin')` with `@MoneyApproval()`.
 * - `WITHDRAW_APPROVAL_ACCOUNTANT_ONLY` unset (today): a Super Admin or the
 *   built-in Accountant; an admin, an editor and a viewer get 403
 *   `ADMIN_V2_REWARD_FORBIDDEN_MESSAGE`.
 * - `WITHDRAW_APPROVAL_ACCOUNTANT_ONLY=1`: only a role holding
 *   `withdraw:approve` (the Accountant); everyone else, a Super Admin
 *   included, gets 403 `ADMIN_V2_REWARD_MONEY_APPROVAL_MESSAGE`.
 * Head office only: a country-scoped admin gets 403
 * `ADMIN_V2_REWARD_HQ_ONLY_MESSAGE`. Header `ADMIN_V2_REWARD_ACTOR_HEADER`
 * must be the signed-in admin's id, else 409 `ADMIN_ACTOR_PRECONDITION_FAILED`
 * with `ADMIN_V2_REWARD_ACTOR_MESSAGE`. The list read stays `viewer` with
 * today's country scope. A page shows any 403's `message` as sent.
 *
 * Switches (default off, only the literal `1` turns one on; the founder flips
 * each, preview first):
 * - `ADMIN_V2_REWARD_LIST_SWITCH` (`REWARD_BATCH_ENABLED`): the list. A list
 *   row writes only the reward record, so the list is also off while
 *   `REWARD_GRANT_WALLET_ADJUSTMENT_ENABLED` is not `1`.
 * - `ADMIN_V2_REWARD_SCHEDULE_SWITCH` (`REWARD_SCHEDULE_ENABLED`): a later
 *   payout, on the API and on the stack that runs the crons.
 * The worker pays a due payout only while all three are ready: the schedule
 * switch, the reward record switch (`REWARD_GRANT_WALLET_ADJUSTMENT_ENABLED=1`)
 * and the idempotency index (`REWARD_CONVERSION_IDEMPOTENCY_INDEX_READY=true`).
 * While any one is not, a due payout stays `scheduled` (and can be
 * cancelled); once all are ready it pays at the next tick, marked `late`. It
 * never pays through the old conversion write.
 * Their feature-status keys are `ADMIN_V2_REWARD_FEATURE_KEYS`. They join
 * `ADMIN_V2_FEATURE_KEYS` (`admin-v2-shared.ts`) in the #3504 change that adds
 * the API's `FEATURES` entries, not before: the API spec
 * `feature-status.service.spec.ts` pins the API's list to that constant, and
 * the shared mock's fixture (`mockAdminV2Shared.ts`) follows it.
 *
 * Error codes: the API's filter passes a `code` to the client only when it is
 * on its allowlist (`apps/api/src/common/feature-error-codes.ts`). #3504 adds
 * every `ADMIN_V2_REWARD_ERROR_CODES` entry there (the actor code already is);
 * until then a client reads `message`. `REWARD_CONVERSION_IDEMPOTENCY_INDEX_
 * NOT_READY` is stripped, as on the quest prize credit.
 *
 * Money: every amount sent is decimal text in major units with at most 2
 * decimals ("100", "100.5", "100.50"), read into whole minor units (satang,
 * cents) by `adminV2RewardAmountMinor`, never through a float. The cap is
 * compared in minor units. A list row's `amount` is today's stored number in
 * major units: show it through `cutMoney2` and never add rows in the browser.
 *
 * Shared words with #4970 (points given later): `scheduled` and `cancelled`, a
 * cancel reason of 1 to 200 characters, and 409 for cancelling an item that
 * is final. Rewards say `paid` and `not_given`; points say `given` and
 * `could_not_give`. A late reward still pays and is marked `late: true`.
 *
 * The single give (`POST /withdraw/create-conversion-reward`) keeps its own
 * shape. Its frozen-wallet refusal is live since #5137 as 403
 * `MEMBER_WALLET_FROZEN` (the #3504 draft called it `REWARD_WALLET_FROZEN`);
 * #3504 S0 added the same cap there as 400 `REWARD_OVER_CAP`, and refuses an
 * account that is anonymized or scheduled for deletion with 403
 * `MEMBER_ACCOUNT_CLOSED` (#5124's rule, decision (b)); since #5376 it
 * refuses a disabled account with 403 `MEMBER_ACCOUNT_DISABLED`, after the
 * closed check and before the frozen one. A merged account
 * keeps #4336's 409 `MEMBER_ACCOUNT_MERGED` there; a list row answers it
 * `account_closed`. Since #4179 it also gives a compensation marked not for
 * an order, with its support ticket (`AdminV2RewardGrantRequest`).
 *
 * Field case is snake_case, as the rewards module. Erasable TypeScript only:
 * the API loads this file at Node runtime.
 */

import type { MinorUnits } from "./money.ts";

/* ---------- Routes, headers and switches ---------- */

export const ADMIN_V2_REWARD_GIVE_PATH = "/admin/rewards/give";
export const ADMIN_V2_REWARD_HISTORY_PATH = "/admin/rewards";

/**
 * The member-row fields that close an account for rewards, as stored. Read
 * from the same locked member row as the frozen check.
 */
export interface AdminV2RewardAccountState {
  /** #5124: set once the account is anonymized. */
  anonymized_at?: unknown;
  /** #5124: set while a deletion is scheduled. */
  deletion_scheduled_for?: unknown;
  /** #4336: set once the account was merged into another. */
  merged_into_user_id?: unknown;
}

/**
 * Closed, so never paid (founder, 1 Nov 2026, (b) A): any of the three
 * fields holds a value other than null or absent. #5124's `isAccountClosed`
 * (anonymized or scheduled for deletion) plus #4336's merge pointer, read
 * fail closed as #5199 reads it: a value that is not an id ("", 0, an
 * object) still reads as merged, so a wrong-typed write never reopens an
 * account.
 */
export function adminV2RewardAccountClosed(
  member: AdminV2RewardAccountState,
): boolean {
  return (
    member.anonymized_at != null ||
    member.deletion_scheduled_for != null ||
    member.merged_into_user_id != null
  );
}

/** `POST /admin/rewards/scheduled/:id/cancel`. */
export function adminV2RewardCancelPath(scheduledId: string): string {
  return `/admin/rewards/scheduled/${encodeURIComponent(scheduledId)}/cancel`;
}

export const ADMIN_V2_REWARD_ACTOR_HEADER = "X-Expected-Admin-Id";

/** S1: the list. Only the literal `1` turns it on. */
export const ADMIN_V2_REWARD_LIST_SWITCH = "REWARD_BATCH_ENABLED";
/** S2: a later payout and its worker. Only the literal `1` turns it on. */
export const ADMIN_V2_REWARD_SCHEDULE_SWITCH = "REWARD_SCHEDULE_ENABLED";

/**
 * `GET /admin/feature-status` keys for the two switches, in this order.
 * `reward_list` is on when `ADMIN_V2_REWARD_LIST_SWITCH` and the reward
 * record switch are both on; `reward_schedule` is on when
 * `ADMIN_V2_REWARD_SCHEDULE_SWITCH` and the reward record switch are both on.
 * The idempotency index is not a switch: while it is not ready, a write
 * answers its 503 and a due payout waits. See the header for when the keys
 * join `ADMIN_V2_FEATURE_KEYS`.
 */
export const ADMIN_V2_REWARD_FEATURE_KEYS = [
  "reward_list",
  "reward_schedule",
] as const;
export type AdminV2RewardFeatureKey =
  (typeof ADMIN_V2_REWARD_FEATURE_KEYS)[number];

/**
 * Platform activity actions, one per effect, each written in the same
 * transaction as its effect. `granted` is today's action for a paid reward
 * (also when the worker pays it, with `actor_type: 'system'` and given by the
 * admin who scheduled it). `listGiven` is one event per list, holding the
 * counts. The last four are a later payout's: scheduled, cancelled (with the
 * reason), refused at its time, and failed after its last attempt.
 */
export const ADMIN_V2_REWARD_ACTIVITY_ACTIONS = {
  granted: "conversion.reward_granted",
  listGiven: "reward.list_given",
  scheduled: "reward.scheduled",
  cancelled: "reward.schedule_cancelled",
  notGiven: "reward.schedule_not_given",
  failed: "reward.schedule_failed",
} as const;

/* ---------- Limits ---------- */

export const ADMIN_V2_REWARD_KINDS = [
  "giveaway",
  "prize",
  "compensation",
] as const;
export type AdminV2RewardKind = (typeof ADMIN_V2_REWARD_KINDS)[number];

/**
 * The kinds a list row takes. A compensation must name its order (#3114), so
 * a list refuses it. #4179 opened a compensation not for an order on the
 * single give and on Add extra cashback only (see below).
 */
export const ADMIN_V2_REWARD_LIST_KINDS = ["giveaway", "prize"] as const;
export type AdminV2RewardListKind = (typeof ADMIN_V2_REWARD_LIST_KINDS)[number];

export const ADMIN_V2_REWARD_CURRENCIES = ["THB", "USD"] as const;
export type AdminV2RewardCurrency = (typeof ADMIN_V2_REWARD_CURRENCIES)[number];

/**
 * Decision A: the most one reward pays, in whole minor units (satang, cents),
 * as the money layer's branded `MinorUnits` (`money.ts`).
 */
export const ADMIN_V2_REWARD_CAP_MINOR: {
  readonly THB: MinorUnits<"THB">;
  readonly USD: MinorUnits<"USD">;
} = {
  THB: 1_000_000 as MinorUnits<"THB">,
  USD: 30_000 as MinorUnits<"USD">,
};
/**
 * Founder, 1 Nov 2026 ((a) A on #3504): besides the cap per reward, one
 * member gets at most this in total across the rows of one list, per
 * currency, in whole minor units. The same amounts as the cap per reward, kept
 * apart so either can change on its own. See `adminV2RewardListProblem`.
 */
export const ADMIN_V2_REWARD_MEMBER_LIST_CAP_MINOR: {
  readonly THB: MinorUnits<"THB">;
  readonly USD: MinorUnits<"USD">;
} = {
  THB: 1_000_000 as MinorUnits<"THB">,
  USD: 30_000 as MinorUnits<"USD">,
};
/** The same caps as a page writes them. */
export const ADMIN_V2_REWARD_CAP_TEXT: Readonly<
  Record<AdminV2RewardCurrency, string>
> = { THB: "10,000.00", USD: "300.00" };

/** Rows in one list. */
export const ADMIN_V2_REWARD_LIST_MAX_ROWS = 50;
/** A row's key: 1 to 128 of A-Z a-z 0-9 . _ : -, as the single give's Idempotency-Key. */
export const ADMIN_V2_REWARD_KEY_MAX_LENGTH = 128;
/** After trimming, as the reward record (`REWARD_REASON_MAX`). */
export const ADMIN_V2_REWARD_REASON_MAX_LENGTH = 500;
/** After trimming, as the reward record (`REWARD_REFERENCE_MAX`). */
export const ADMIN_V2_REWARD_REFERENCE_MAX_LENGTH = 200;
/** A cancel's reason, after trimming: the words shared with #4970. */
export const ADMIN_V2_REWARD_CANCEL_REASON_MAX_LENGTH = 200;
/** A `pay_at` up to 5 minutes past pays now ("now or later", #3511). */
export const ADMIN_V2_REWARD_PAY_AT_GRACE_MS = 5 * 60_000;
/** The furthest a `pay_at` may be. */
export const ADMIN_V2_REWARD_PAY_AT_MAX_DAYS = 90;
/** The worker pays a due payout within this; paid later than this, it is `late`. */
export const ADMIN_V2_REWARD_PAY_WITHIN_MS = 5 * 60_000;
/** Tries per due payout; after the last it is `failed` and never pays by itself. */
export const ADMIN_V2_REWARD_SCHEDULE_MAX_ATTEMPTS = 5;

/* ---------- Errors ---------- */

/**
 * The codes a BE-12 refusal carries (see the header for the allowlist):
 * - `REWARD_BATCH_DISABLED` 503: the list switch is off. Nothing written.
 * - `REWARD_SCHEDULE_DISABLED` 503: a row pays later and the schedule switch
 *   is off. Nothing in the list written.
 * - `REWARD_OVER_CAP` 400: a row is above the cap per reward, or a member's
 *   rows in the list add up to more than the cap per member per list.
 *   Nothing written.
 * - `REWARD_ALREADY_PAID` 409: a cancel of a payout that already paid.
 * - `REWARD_NOT_SCHEDULED` 409: a cancel of a payout that is cancelled, not
 *   given or failed.
 * - `ADMIN_ACTOR_PRECONDITION_FAILED` 409: the actor header (live today).
 * Every other refusal carries no code: the page shows `message`.
 */
export const ADMIN_V2_REWARD_ERROR_CODES = [
  "REWARD_BATCH_DISABLED",
  "REWARD_SCHEDULE_DISABLED",
  "REWARD_OVER_CAP",
  "REWARD_ALREADY_PAID",
  "REWARD_NOT_SCHEDULED",
  "ADMIN_ACTOR_PRECONDITION_FAILED",
] as const;
export type AdminV2RewardErrorCode =
  (typeof ADMIN_V2_REWARD_ERROR_CODES)[number];

/**
 * What a refused request answers with: the API filter's envelope (one
 * `message` string, a list of messages joined with ", "; `path` with each
 * query value redacted), plus `code` for the refusals listed above.
 */
export interface AdminV2RewardErrorBody {
  statusCode: number;
  message: string;
  timestamp: string;
  path: string;
  code?: AdminV2RewardErrorCode;
}

export const ADMIN_V2_REWARD_FORBIDDEN_MESSAGE =
  "You don't have permission for this action. Ask an administrator if you need access.";
/**
 * `MONEY_APPROVAL_FORBIDDEN_MESSAGE` (`apps/api/src/admin/money-approval.ts`):
 * the 403 for anyone without `withdraw:approve` while
 * `WITHDRAW_APPROVAL_ACCOUNTANT_ONLY=1`, a Super Admin included.
 */
export const ADMIN_V2_REWARD_MONEY_APPROVAL_MESSAGE =
  "Only admins with the Accountant role can approve withdrawals and money grants. Ask a Super Admin to assign the Accountant role if you need access.";
/** `assertMintingIsHq`, as the single give. */
export const ADMIN_V2_REWARD_HQ_ONLY_MESSAGE = "Minting stays HQ-only.";
export const ADMIN_V2_REWARD_ACTOR_MESSAGE =
  "The signed-in admin changed after this reward was reviewed. Review it again before submitting.";
export const ADMIN_V2_REWARD_LIST_OFF_MESSAGE =
  "Giving a list of rewards is switched off. Nothing was given.";
export const ADMIN_V2_REWARD_SCHEDULE_OFF_MESSAGE =
  "Paying a reward later is switched off. Nothing in the list was given.";
/** 400 when `rows` is missing, not a list, empty or longer than 50. */
export const ADMIN_V2_REWARD_LIST_ROWS_MESSAGE =
  "rows must hold 1 to 50 rewards. Nothing was given.";
/** The single give's words (`withdraw.service.ts`), for a compensation row. */
export const ADMIN_V2_REWARD_COMPENSATION_MESSAGE =
  "Compensation must name its order. Give it from the member's page with Add extra cashback, type Compensation.";
export const ADMIN_V2_REWARD_CANCEL_REASON_MESSAGE =
  "reason must be between 1 and 200 characters";
export const ADMIN_V2_REWARD_BAD_SCHEDULED_ID_MESSAGE =
  "The scheduled reward id is not valid.";
export const ADMIN_V2_REWARD_SCHEDULED_NOT_FOUND_MESSAGE =
  "Scheduled reward not found";
export const ADMIN_V2_REWARD_ALREADY_PAID_MESSAGE =
  "This reward was already paid, so it cannot be cancelled.";
export const ADMIN_V2_REWARD_NOT_SCHEDULED_MESSAGE =
  "This reward is no longer waiting to be paid, so it cannot be cancelled.";

/* ---------- Shared checks (the API, the mock and the page call these) ---------- */

/** Decimal text in major units: no sign, no exponent, no leading zero, at most 2 decimals. */
const AMOUNT_TEXT = /^(0|[1-9]\d{0,8})(?:\.(\d{1,2}))?$/;
const KEY_TEXT = /^[A-Za-z0-9._:-]{1,128}$/;
const MEMBER_ID = /^[0-9a-f]{24}$/i;
/** A date and time with its offset: `Z` or `+hh:mm` / `-hh:mm`. */
const PAY_AT_TEXT =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(?:Z|([+-])(\d{2}):(\d{2}))$/;
const ROW_FIELDS: readonly string[] = [
  "key",
  "user",
  "reward_kind",
  "reason",
  "reference",
  "amount",
  "currency",
  "pay_at",
];
const DAY_MS = 86_400_000;

/**
 * An amount's whole minor units (satang, cents), or null when the text is
 * not a positive amount with at most 2 decimals. "0.29" is 29, never
 * 28.999…; "1.005", "1e3", " 5", ".5" and "007" are null. Built from the
 * digits with integer arithmetic only; at most 9 digits before the point.
 */
export function adminV2RewardAmountMinor(amount: string): MinorUnits | null {
  const match = AMOUNT_TEXT.exec(amount);
  if (!match) return null;
  const minor =
    Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
  return minor > 0 ? (minor as MinorUnits) : null;
}

/**
 * A `pay_at` in ms since 1970 (UTC), or null. The accepted form, exactly:
 * `YYYY-MM-DDTHH:MM`, then optionally `:SS`, then optionally `.` and 1 to 3
 * digits (a fraction of a second: ".5" is 500 ms), then `Z` or an offset
 * `+HH:MM` / `-HH:MM` (hours 00 to 14, minutes 00 to 59). `T` and `Z` are
 * upper case. Anything else is null, so the API answers 400: no offset, a
 * space for `T`, a lower-case `t` or `z`, `+0700` or `+07`, more than 3
 * fraction digits, or a time that is not on the calendar (30 Feb, 29 Feb in
 * a common year, 24:00, :60). `Date.toISOString()` and the page's
 * `2026-11-01T10:00:00+07:00` both fit. "2026-11-01T10:00+07:00" is
 * 2026-11-01T03:00:00.000Z.
 */
export function adminV2RewardPayAtMs(payAt: string): number | null {
  const match = PAY_AT_TEXT.exec(payAt);
  if (!match) return null;
  const [, y, mo, d, h, mi, s = "0", ms = "0", sign, oh = "0", om = "0"] =
    match;
  const year = Number(y);
  const month = Number(mo);
  const day = Number(d);
  const hour = Number(h);
  const minute = Number(mi);
  const second = Number(s);
  const offsetHours = Number(oh);
  const offsetMinutes = Number(om);
  if (month < 1 || month > 12 || hour > 23 || minute > 59 || second > 59) {
    return null;
  }
  if (offsetHours > 14 || offsetMinutes > 59) return null;
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (day < 1 || day > daysInMonth) return null;
  const offset =
    (sign === "-" ? -1 : 1) * (offsetHours * 60 + offsetMinutes) * 60_000;
  return (
    Date.UTC(
      year,
      month - 1,
      day,
      hour,
      minute,
      second,
      Number(ms.padEnd(3, "0")),
    ) - offset
  );
}

/**
 * Whether a `pay_at` may be sent at `now`, or the problem's words. Up to 5
 * minutes past pays now; later than `now` schedules; earlier than 5 minutes
 * past, or more than 90 days ahead, is refused. The API checks this only for
 * a row whose key is new. So a list sent again answers as before, however
 * much time has passed, for every row that was paid or scheduled. A row that
 * was not given kept nothing, so it is checked again in full, this window
 * included: sent again after its time, that row turns the whole list into a
 * 400. A page fixes or drops such a row before sending the list again.
 */
export function adminV2RewardPayAtWindowProblem(
  payAtMs: number,
  now: number,
): string | null {
  if (payAtMs < now - ADMIN_V2_REWARD_PAY_AT_GRACE_MS) {
    return "pay_at must be now or later.";
  }
  if (payAtMs > now + ADMIN_V2_REWARD_PAY_AT_MAX_DAYS * DAY_MS) {
    return `pay_at must be at most ${ADMIN_V2_REWARD_PAY_AT_MAX_DAYS} days ahead.`;
  }
  return null;
}

/** A 400 about one row: "Row 3: <problem> Nothing in the list was given." (index from 0). */
export function adminV2RewardRowMessage(
  index: number,
  problem: string,
): string {
  return `Row ${index + 1}: ${problem} Nothing in the list was given.`;
}

/**
 * A 400 about several rows (indexes from 0, in order): "Rows 1, 3 and 4:
 * <problem> Nothing in the list was given."; one row reads as
 * `adminV2RewardRowMessage`.
 */
export function adminV2RewardRowsMessage(
  indexes: readonly number[],
  problem: string,
): string {
  if (indexes.length === 1) return adminV2RewardRowMessage(indexes[0], problem);
  const names = indexes.map((index) => String(index + 1));
  const last = names.pop();
  return `Rows ${names.join(", ")} and ${last}: ${problem} Nothing in the list was given.`;
}

/**
 * Whole minor units as a page writes the amount, from integers only:
 * 1000001 is "10,000.01", 30000 is "300.00".
 */
export function adminV2RewardMinorText(minor: number): string {
  const cents = minor % 100;
  const whole = String((minor - cents) / 100).replace(
    /\B(?=(\d{3})+(?!\d))/g,
    ",",
  );
  return `${whole}.${String(cents).padStart(2, "0")}`;
}

/** The first problem with a list, as the 400 answers it. */
export interface AdminV2RewardListProblem {
  /** The row that fails, counted from 0; null when `rows` itself is wrong. */
  row: number | null;
  /**
   * The rows the message names, from 0, in order: the failing row alone, or
   * for a member's total every row of that member and currency up to and
   * including the one that took it over; empty when `rows` itself is wrong.
   */
  rows: number[];
  /** The member (lower case) whose total in this list is over the cap; else null. */
  user: string | null;
  /**
   * `REWARD_OVER_CAP` for a reward above the cap per reward, or a member's
   * rows above the cap per member per list; null for every other problem.
   */
  code: "REWARD_OVER_CAP" | null;
  /** The 400's `message`. */
  message: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isListKind(value: unknown): value is AdminV2RewardListKind {
  return ADMIN_V2_REWARD_LIST_KINDS.some((kind) => kind === value);
}

function isCurrency(value: unknown): value is AdminV2RewardCurrency {
  return ADMIN_V2_REWARD_CURRENCIES.some((currency) => currency === value);
}

/** One row's first problem without the clock, or null. Fields in request order. */
function rowProblem(
  value: unknown,
): { code: "REWARD_OVER_CAP" | null; problem: string } | null {
  const fail = (problem: string) => ({ code: null, problem });
  if (!isRecord(value)) {
    return fail(
      "must be an object with key, user, reward_kind, reason, amount and currency.",
    );
  }
  const extra = Object.keys(value).find((name) => !ROW_FIELDS.includes(name));
  if (extra !== undefined) return fail(`property ${extra} should not exist.`);
  if (typeof value.key !== "string" || !KEY_TEXT.test(value.key)) {
    return fail(
      `key must be 1 to ${ADMIN_V2_REWARD_KEY_MAX_LENGTH} letters, digits or . _ : -.`,
    );
  }
  if (typeof value.user !== "string" || !MEMBER_ID.test(value.user)) {
    return fail("user must be a 24-character member ID.");
  }
  if (value.reward_kind === "compensation") {
    return fail(ADMIN_V2_REWARD_COMPENSATION_MESSAGE);
  }
  if (!isListKind(value.reward_kind)) {
    return fail("reward_kind must be giveaway or prize.");
  }
  const reason = typeof value.reason === "string" ? value.reason.trim() : "";
  if (!reason || reason.length > ADMIN_V2_REWARD_REASON_MAX_LENGTH) {
    return fail(
      `reason must be between 1 and ${ADMIN_V2_REWARD_REASON_MAX_LENGTH} characters.`,
    );
  }
  if (
    value.reference !== undefined &&
    (typeof value.reference !== "string" ||
      value.reference.trim().length > ADMIN_V2_REWARD_REFERENCE_MAX_LENGTH)
  ) {
    return fail(
      `reference must be text of at most ${ADMIN_V2_REWARD_REFERENCE_MAX_LENGTH} characters.`,
    );
  }
  const minor =
    typeof value.amount === "string"
      ? adminV2RewardAmountMinor(value.amount)
      : null;
  if (minor === null) {
    return fail(
      "amount must be above 0 with at most 2 decimals, written as text like 100 or 100.50.",
    );
  }
  if (!isCurrency(value.currency)) return fail("currency must be THB or USD.");
  if (minor > ADMIN_V2_REWARD_CAP_MINOR[value.currency]) {
    return {
      code: "REWARD_OVER_CAP",
      problem: `amount must be at most ${ADMIN_V2_REWARD_CAP_TEXT[value.currency]} ${value.currency} per reward.`,
    };
  }
  if (
    value.pay_at !== undefined &&
    (typeof value.pay_at !== "string" ||
      adminV2RewardPayAtMs(value.pay_at) === null)
  ) {
    return fail(
      "pay_at must be a date and time with its offset, like 2026-11-01T10:00:00+07:00.",
    );
  }
  return null;
}

/**
 * The first problem with a list's `rows`, or null when every row is well
 * formed. Rows are checked in order and the first problem wins. Inside a row:
 * the fields in the request's order (the cap per reward included), whether
 * its key repeats an earlier row's, then whether it takes its member's total
 * in this list over `ADMIN_V2_REWARD_MEMBER_LIST_CAP_MINOR` (founder, 1 Nov
 * 2026, (a) A). That total is per member (the ID's case ignored) and per
 * currency, in whole minor units, across every row of the list: a row paying
 * now and a later payout alike, and a row that would end up not given, since
 * the check runs before any row does. Each list is counted on its own. Both
 * caps refuse the same way: a 400 with `code` `REWARD_OVER_CAP` for the whole
 * list, nothing written. The clock is not read: `pay_at`'s window is
 * `adminV2RewardPayAtWindowProblem`, checked after this for the rows whose key
 * is new.
 */
export function adminV2RewardListProblem(
  rows: unknown,
): AdminV2RewardListProblem | null {
  if (
    !Array.isArray(rows) ||
    rows.length === 0 ||
    rows.length > ADMIN_V2_REWARD_LIST_MAX_ROWS
  ) {
    return {
      row: null,
      rows: [],
      user: null,
      code: null,
      message: ADMIN_V2_REWARD_LIST_ROWS_MESSAGE,
    };
  }
  const seen = new Map<string, number>();
  /** Per member and currency: the minor units so far and the rows they came from. */
  const totals = new Map<string, { minor: number; rows: number[] }>();
  for (const [index, value] of rows.entries()) {
    const found = rowProblem(value);
    if (found) {
      return {
        row: index,
        rows: [index],
        user: null,
        code: found.code,
        message: adminV2RewardRowMessage(index, found.problem),
      };
    }
    // rowProblem passed, so these fields are well formed.
    const { key, user, amount, currency } = value as AdminV2RewardGiveRow;
    const earlier = seen.get(key);
    if (earlier !== undefined) {
      return {
        row: index,
        rows: [index],
        user: null,
        code: null,
        message: adminV2RewardRowMessage(
          index,
          `key is already used by row ${earlier + 1}.`,
        ),
      };
    }
    seen.set(key, index);
    const member = user.toLowerCase();
    const totalKey = `${member}|${currency}`;
    const total = totals.get(totalKey) ?? { minor: 0, rows: [] };
    total.minor += adminV2RewardAmountMinor(amount) ?? 0;
    total.rows.push(index);
    totals.set(totalKey, total);
    const cap = ADMIN_V2_REWARD_MEMBER_LIST_CAP_MINOR[currency];
    if (total.minor > cap) {
      return {
        row: index,
        rows: [...total.rows],
        user: member,
        code: "REWARD_OVER_CAP",
        message: adminV2RewardRowsMessage(
          total.rows,
          `member ${member} would get ${adminV2RewardMinorText(total.minor)} ${currency} in this list, over the ${adminV2RewardMinorText(cap)} ${currency} one member can get in one list.`,
        ),
      };
    }
  }
  return null;
}

/* ---------- A compensation not for an order (#4179) ---------- */

/**
 * Founder decision A on #4179 (1 Nov 2026). A compensation either names the
 * order it pays for (#3114: partner, shop offer ID and order number; Involve
 * orders only; never paid twice for one order), unchanged, or is marked not
 * for an order (`not_for_order: true`) for a problem that has none: a late
 * payout, a double fee, an outage. Its `reference` must then name the
 * support ticket. A marked compensation names no order field, so it never
 * meets the order checks and never holds a partner row; a mark sent with any
 * order field is refused, so the mark cannot skip those checks.
 *
 * The ticket, after trimming: 3 to 100 visible characters on one line, with
 * at least one digit. Refused anywhere in it: control characters (line
 * breaks and tabs included), invisible formatting characters (zero-width
 * spaces and joiners, bidi overrides and isolates, the soft hyphen, a byte
 * order mark), line and paragraph separators, private-use and unassigned
 * code points, which could hide or reorder what an auditor reads. No fixed
 * pattern: tickets come from LINE OA, Messenger, email and a helpdesk, so
 * any one shape would refuse real tickets. The digit refuses placeholders
 * such as "n/a", "none" or "-", which would hide the problem the ticket
 * records. The text is stored and hashed as typed (trimmed, not
 * NFKC-folded): with the hidden characters refused, what is left is what an
 * auditor sees, and the admin's hash twin trims only.
 *
 * Where (both through the one reward record writer):
 * - `POST /withdraw/create-conversion-reward` (`AdminV2RewardGrantRequest`):
 *   Give a reward on page 4 and the classic Create Reward. Only while
 *   `REWARD_GRANT_WALLET_ADJUSTMENT_ENABLED=1`; with that switch off the
 *   grant would be a conversion, which keeps no kind, mark or ticket, so the
 *   mark is checked as with the switch on (400 for a mark on another kind or
 *   a bad ticket) and a well-formed one is refused with 503
 *   `COMPENSATION_NOT_FOR_ORDER_OFF`, both after the key's replay checks.
 *   The pipe refuses an order field here, as today.
 * - `POST /admin/wallets/:userId/adjust` (Add extra cashback on the member's
 *   page), the same fields beside `type` and `amount`.
 * A list row (`POST /admin/rewards/give`) still takes no compensation.
 *
 * Idempotency: the mark is part of the key's effect, beside amount,
 * currency, reason, reference (the ticket), kind and type, so the same key
 * sent with another ticket, without the mark, or for an order is a 409. The
 * Platform activity entry of the grant records `not_for_order: true` and the
 * ticket as `reference`, and nothing more about the member than its
 * neighbours. The reason, amount, cap, currency, closed account, frozen
 * wallet, roles and money approval are each route's as before.
 *
 * Refusals, each a 400 with `code` and `message` (codes are not on the API's
 * allowlist yet, so a page reads `message`):
 * `adminV2CompensationNotForOrderProblem` returns the first one.
 */
export const ADMIN_V2_COMPENSATION_TICKET_MIN_LENGTH = 3;
export const ADMIN_V2_COMPENSATION_TICKET_MAX_LENGTH = 100;

export const ADMIN_V2_COMPENSATION_NOT_FOR_ORDER_MESSAGES = {
  /** The mark is not a boolean (the pipe refuses it first). */
  COMPENSATION_NOT_FOR_ORDER_INVALID:
    "not_for_order must be true or false. Nothing was credited.",
  /** The mark on a giveaway or a prize. */
  COMPENSATION_NOT_FOR_ORDER_UNEXPECTED:
    "Only a compensation can be marked not for an order. Nothing was credited.",
  /** The mark with any of the three order fields. */
  COMPENSATION_NOT_FOR_ORDER_WITH_ORDER:
    "A compensation marked not for an order names no order: remove the partner, shop offer ID and order number, or remove the mark. Nothing was credited.",
  /** The mark with no reference, or a blank one. */
  COMPENSATION_TICKET_REQUIRED:
    "A compensation not for an order must name its support ticket in the reference. Nothing was credited.",
  /** The mark with a reference that is not a ticket (see the header). */
  COMPENSATION_TICKET_INVALID:
    "The ticket reference must be 3 to 100 visible characters on one line, with at least one digit, for example CS-2041. Nothing was credited.",
} as const;
export type AdminV2CompensationNotForOrderCode =
  keyof typeof ADMIN_V2_COMPENSATION_NOT_FOR_ORDER_MESSAGES;

/** 503 on the single give while the reward record switch is off. */
export const ADMIN_V2_COMPENSATION_NOT_FOR_ORDER_OFF_CODE =
  "COMPENSATION_NOT_FOR_ORDER_OFF";
export const ADMIN_V2_COMPENSATION_NOT_FOR_ORDER_OFF_MESSAGE =
  "Giving a compensation not for an order is switched off. Nothing was credited.";

/** A refusal's body, as the API throws it. */
export interface AdminV2CompensationNotForOrderProblem {
  code: AdminV2CompensationNotForOrderCode;
  message: string;
}

/** The fields of a grant the check reads; anything else is ignored. */
export interface AdminV2CompensationNotForOrderInput {
  reward_kind?: unknown;
  not_for_order?: unknown;
  reference?: unknown;
  order_partner?: unknown;
  order_shop_offer_id?: unknown;
  order_number?: unknown;
}

const TICKET_DIGIT = /\p{Nd}/u;
/**
 * Characters a ticket may not hold: control (Cc, tab and line feed
 * included), invisible formatting (Cf: zero-width, bidi, soft hyphen, BOM),
 * line and paragraph separators (Zl, Zp), private use (Co), unassigned (Cn).
 */
const TICKET_HIDDEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Co}\p{Cn}]/u;

function compensationProblem(
  code: AdminV2CompensationNotForOrderCode,
): AdminV2CompensationNotForOrderProblem {
  return { code, message: ADMIN_V2_COMPENSATION_NOT_FOR_ORDER_MESSAGES[code] };
}

/**
 * The first problem with a marked compensation's ticket (`reference`), or
 * null when it is a ticket. Trimmed first; empty is no ticket.
 */
export function adminV2CompensationTicketProblem(
  reference: unknown,
): AdminV2CompensationNotForOrderProblem | null {
  const ticket = typeof reference === "string" ? reference.trim() : "";
  if (!ticket) return compensationProblem("COMPENSATION_TICKET_REQUIRED");
  if (
    ticket.length < ADMIN_V2_COMPENSATION_TICKET_MIN_LENGTH ||
    ticket.length > ADMIN_V2_COMPENSATION_TICKET_MAX_LENGTH ||
    TICKET_HIDDEN.test(ticket) ||
    !TICKET_DIGIT.test(ticket)
  ) {
    return compensationProblem("COMPENSATION_TICKET_INVALID");
  }
  return null;
}

/**
 * The first problem with a grant's mark, or null. Not marked (`not_for_order`
 * absent, null or false) is never a problem here: the grant keeps today's
 * rules. Marked, in this order: the mark must be `true`, the kind
 * compensation (trimmed, any case), no order field may be named (any value
 * but undefined and null names one, as #3114 counts them), and `reference`
 * must be a ticket.
 */
export function adminV2CompensationNotForOrderProblem(
  input: AdminV2CompensationNotForOrderInput,
): AdminV2CompensationNotForOrderProblem | null {
  const mark = input.not_for_order;
  if (mark === undefined || mark === null || mark === false) return null;
  if (mark !== true) {
    return compensationProblem("COMPENSATION_NOT_FOR_ORDER_INVALID");
  }
  const kind =
    typeof input.reward_kind === "string"
      ? input.reward_kind.trim().toLowerCase()
      : "";
  if (kind !== "compensation") {
    return compensationProblem("COMPENSATION_NOT_FOR_ORDER_UNEXPECTED");
  }
  const namesOrder = [
    input.order_partner,
    input.order_shop_offer_id,
    input.order_number,
  ].some((value) => value !== undefined && value !== null);
  if (namesOrder) {
    return compensationProblem("COMPENSATION_NOT_FOR_ORDER_WITH_ORDER");
  }
  return adminV2CompensationTicketProblem(input.reference);
}

/* ---------- POST /withdraw/create-conversion-reward ---------- */

/**
 * The single give's body (Give a reward on page 4, the classic Create
 * Reward), with an `Idempotency-Key` header and the actor header. Unknown
 * fields are refused by the pipe. `reward_kind`, `reason` and `reference`
 * are read only while `REWARD_GRANT_WALLET_ADJUSTMENT_ENABLED=1` (with it
 * off the grant is a conversion named by `reward_type`). A compensation is
 * refused (400 `COMPENSATION_FROM_MEMBER_WALLET`) unless it is marked not
 * for an order, with its ticket in `reference` (#4179, see above).
 */
export interface AdminV2RewardGrantRequest {
  /** The reward's name; the page sends the reason. */
  reward_type: string;
  /** Major units, above 0, at most 2 decimals, at most the cap. */
  reward_amount: number;
  reward_currency: AdminV2RewardCurrency;
  /** The member ID, 24 hex characters. */
  user: string;
  reward_kind?: AdminV2RewardKind;
  /** Trimmed, 1 to 500 characters. */
  reason?: string;
  /** Trimmed, at most 200; the ticket when `not_for_order` is true. */
  reference?: string;
  /** #4179: true marks a compensation not for an order; false or absent does not. */
  not_for_order?: boolean;
}

/* ---------- POST /admin/rewards/give ---------- */

/**
 * One reward. Unknown fields are refused.
 * - `key`: names this reward for good (see `ADMIN_V2_REWARD_KEY_MAX_LENGTH`).
 *   Kept per member, as the reward record's index `{ user_id,
 *   idempotency_key }`. Use a fresh random key per row (a UUID), and the
 *   same key when sending the same row again, a `failed` row included. A key
 *   an earlier reward conversion already holds (the single give's or a
 *   quest prize's `reward_idempotency_key`, for any member or by another
 *   admin) is that row's `key_conflict`, never a 409 for the whole list.
 * - `user`: the member ID, 24 hex characters, case ignored.
 * - `reason`: trimmed, 1 to 500 characters. `reference`: trimmed, at most
 *   200; empty is the same as absent.
 * - `amount`: decimal text in major units of `currency`, above 0, at most 2
 *   decimals, at most the cap.
 * - `pay_at`: absent pays now. Else a date and time with its offset, in the
 *   exact form `adminV2RewardPayAtMs` reads; anything else is 400. Up to 5
 *   minutes past pays now; later is a
 *   later payout (needs the schedule switch); earlier, or more than 90 days
 *   ahead, is 400. Stored in UTC: "2026-11-01T10:00:00+07:00" is
 *   "2026-11-01T03:00:00.000Z".
 */
export interface AdminV2RewardGiveRow {
  key: string;
  user: string;
  reward_kind: AdminV2RewardListKind;
  reason: string;
  reference?: string;
  amount: string;
  currency: AdminV2RewardCurrency;
  pay_at?: string;
}

/**
 * `POST /admin/rewards/give` body. Checked in this order, each stopping the
 * list with nothing written: the role (403); the pipe (400 "property <name>
 * should not exist" for a key other than `rows`); the actor header (409); the
 * list switch, or the reward record switch, off (503
 * `REWARD_BATCH_DISABLED`); the idempotency index not ready (503, message
 * only); head office (403); `adminV2RewardListProblem` (400, with `code`
 * `REWARD_OVER_CAP` for a cap problem); then, for the rows whose key is new,
 * the `pay_at` window (400, `adminV2RewardRowMessage`) and the schedule
 * switch when any of them pays later (503 `REWARD_SCHEDULE_DISABLED`). A new
 * row to the acting admin's own member account never stops the list: it is
 * that row's `own_account`, and neither check reads it.
 */
export interface AdminV2RewardGiveRequest {
  rows: AdminV2RewardGiveRow[];
}

export const ADMIN_V2_REWARD_OUTCOMES = [
  "paid",
  "scheduled",
  "not_given",
] as const;
export type AdminV2RewardOutcome = (typeof ADMIN_V2_REWARD_OUTCOMES)[number];

/**
 * Why a row was not given. Nothing is kept for such a row, so the same list
 * sent again checks it again in full, its `pay_at` window included.
 * - `wallet_frozen`: the member's wallet is frozen, now or for a later
 *   payout (decision A). The check runs inside the credit's transaction
 *   against the member row it locks, so a freeze that races it wins.
 * - `member_not_found`: no member has that ID.
 * - `account_closed`: the account is closed, now or for a later payout
 *   (founder, 1 Nov 2026, (b) A): anonymized, scheduled for deletion, or
 *   merged into another account (`adminV2RewardAccountClosed`). The row form
 *   of #5124's 403 `MEMBER_ACCOUNT_CLOSED`, read from the same locked member
 *   row as the frozen check. A merged account is not paid to the kept one:
 *   forwarding would need a founder decision.
 * - `account_disabled` (#5376, founder 3 Nov 2026): the account is disabled
 *   (`disabled: true`), so the member cannot sign in, now or for a later
 *   payout. The row form of #5325's 403 `MEMBER_ACCOUNT_DISABLED`, read from
 *   the same locked member row.
 * The member checks run in #5124's order: `member_not_found`, then
 * `account_closed`, then `account_disabled`, then `wallet_frozen`, so a
 * closed account with a frozen wallet is `account_closed`, and an anonymized
 * account (anonymizing also sets `disabled`) is `account_closed` too.
 * - `key_conflict`: the key already names a different reward. Either this
 *   member's key holds another kind, reason, reference, amount, currency or
 *   `pay_at` (reason and reference compared trimmed, amount in minor units,
 *   `pay_at` in UTC), or an earlier reward conversion holds the key (the
 *   single give's or a quest prize's `reward_idempotency_key`, for any
 *   member or by another admin). Always this row only: the server maps the
 *   writers' 409 to `key_conflict` and never answers the whole list 409,
 *   since rows before it may already be paid.
 * - `own_account` (#5862 R-M1, review round 1 L-3): the member account is the
 *   acting admin's own (the same email, compared as the two-person rule
 *   compares it), now or for a later payout. No admin credit goes to the
 *   admin's own member account; another admin can give it. Read before any
 *   row is written and again on the member row each row's own transaction
 *   locks, so an email changed between the two reads is this code too, never
 *   `failed`. Final for its key, like the member checks above: nothing is
 *   kept, and the other rows still pay. The row form of the single give's
 *   403 `ADMIN_SELF_CREDIT_REFUSED`. Checked after the key read (a key that
 *   already paid replays) and before the closed, disabled and frozen checks.
 * - `failed`: the row's own write definitely did not commit (its transaction
 *   aborted, for example on a lock that timed out); nothing was paid and
 *   nothing kept. Answered only for a definite abort: when a commit's result
 *   is unknown, the server reads the key again before it answers. Send the
 *   row again under the same `key`, never a new one, so it can never pay
 *   twice.
 */
export const ADMIN_V2_REWARD_NOT_GIVEN_CODES = [
  "wallet_frozen",
  "member_not_found",
  "account_closed",
  "account_disabled",
  "key_conflict",
  "own_account",
  "failed",
] as const;
export type AdminV2RewardNotGivenCode =
  (typeof ADMIN_V2_REWARD_NOT_GIVEN_CODES)[number];

/**
 * One row's result, in the order sent.
 * - `paid`: `record_id` is the reward record (a Given rewards row's
 *   `source_id`). It wrote one record and one `granted` event in one
 *   transaction, plus its payout record when the #3114 S2b mode is `apply`.
 * - `scheduled`: `scheduled_id` and `pay_at` (UTC, with milliseconds). No
 *   record, no balance change; one `scheduled` event.
 * - `not_given`: `code` says why.
 * `replayed` is true when this member's key already held this same reward
 * (a row that was paid or scheduled before): the row gets its first answer
 * again, and nothing is written. A later payout always replays as
 * `scheduled` with its first `scheduled_id` and counts in
 * `counts.scheduled`, even when it has since paid, been cancelled, been not
 * given or failed. Its state now is on the list (`status`), so a page draws
 * a replayed row from there, not from `outcome` or the counts. A row that
 * was not given is never `replayed`: nothing was kept for it.
 */
export interface AdminV2RewardRowResult {
  key: string;
  /** The member ID as sent, in lower case. */
  user: string;
  outcome: AdminV2RewardOutcome;
  code?: AdminV2RewardNotGivenCode;
  record_id?: string;
  scheduled_id?: string;
  pay_at?: string;
  replayed: boolean;
}

/** Rows per `outcome` (a replayed row by its first answer); they add up to the rows sent. */
export interface AdminV2RewardGiveCounts {
  paid: number;
  scheduled: number;
  not_given: number;
}

/**
 * `POST /admin/rewards/give`, 200 (not 201: rows can differ). One result per
 * row, and one `listGiven` event holding the counts. Balance before plus the
 * paid rows equals the balance after; two identical lists at once pay each
 * row once.
 */
export interface AdminV2RewardGiveResponse {
  results: AdminV2RewardRowResult[];
  counts: AdminV2RewardGiveCounts;
}

/* ---------- A later payout ---------- */

/**
 * A later payout's states. `scheduled` until its time; then `paid` (in the
 * credit's transaction), `not_given` (at its time: its key already held by
 * another reward record, then a missing member, a closed account, a
 * disabled account or a frozen wallet, in that order on the locked member
 * row; one `notGiven` event, no money, no retry) or, after
 * `ADMIN_V2_REWARD_SCHEDULE_MAX_ATTEMPTS` failed tries, `failed` (one `failed`
 * event; it never pays by itself). `cancelled` from `scheduled` only. A
 * payout that came due while the worker could not pay (the schedule switch,
 * the reward record switch or the index not ready; or the worker down)
 * stays `scheduled`, can still be cancelled, and pays at the next tick once
 * it can, marked `late`. A cancel racing the payout ends as exactly one of
 * the two.
 */
export const ADMIN_V2_REWARD_SCHEDULE_STATUSES = [
  "scheduled",
  "paid",
  "cancelled",
  "not_given",
  "failed",
] as const;
export type AdminV2RewardScheduleStatus =
  (typeof ADMIN_V2_REWARD_SCHEDULE_STATUSES)[number];

/**
 * Why a later payout was not given at its time.
 * - `account_closed` (founder, 1 Nov 2026, (b) A): the account was
 *   anonymized, scheduled for deletion or merged away after the payout was
 *   scheduled (`adminV2RewardAccountClosed`); refused as #5124 refuses a
 *   closed account.
 * - `account_disabled` (#5376): the account was disabled after the payout
 *   was scheduled; refused as #5325 refuses a disabled account.
 * - `key_conflict`: another reward record already holds this payout's key
 *   for this member, for example a single give that spent the same key
 *   before the worker ran. The worker pays through the same writer and key,
 *   so it reads the key first and never replays someone else's record as
 *   this payout's, nor retries until `failed`: the payout is `not_given`,
 *   with no money and no record. Checked before the member checks, as the
 *   writer reads the key before it locks the member row.
 */
export const ADMIN_V2_REWARD_SCHEDULE_NOT_GIVEN_CODES = [
  "wallet_frozen",
  "member_not_found",
  "account_closed",
  "account_disabled",
  "key_conflict",
] as const;
export type AdminV2RewardScheduleNotGivenCode =
  (typeof ADMIN_V2_REWARD_SCHEDULE_NOT_GIVEN_CODES)[number];

/**
 * `POST /admin/rewards/scheduled/:id/cancel` body: `reason` only, trimmed, 1
 * to 200 characters (else 400 `ADMIN_V2_REWARD_CANCEL_REASON_MESSAGE`).
 * Checked in this order: the role (403), the actor header (409), head office
 * (403), the id (24 hex, else 400 `ADMIN_V2_REWARD_BAD_SCHEDULED_ID_MESSAGE`),
 * the reason (400), an unknown id (404
 * `ADMIN_V2_REWARD_SCHEDULED_NOT_FOUND_MESSAGE`), then the state: `paid` is
 * 409 `REWARD_ALREADY_PAID`; `cancelled`, `not_given` and `failed` are 409
 * `REWARD_NOT_SCHEDULED`. No switch: a cancel only stops a payout, so it
 * works while the schedule switch is off, also for a payout whose time has
 * passed and that waits to pay late. A cancel writes one `cancelled`
 * event in the same transaction and answers 200 with the payout's list row
 * (`AdminV2RewardHistoryRow`, `status: "cancelled"`).
 */
export interface AdminV2RewardCancelRequest {
  reason: string;
}

/* ---------- GET /admin/rewards with status ---------- */

/**
 * NEW `status` on today's list. `given` is the default: without `status` the
 * answer is the same as `status=given`, today's answer, the reward records
 * including a later payout once it paid. The others are
 * later payouts in that state (a payout that paid shows only as its given
 * row). `all` is every row. Another value is 400
 * `ADMIN_V2_REWARD_STATUS_MESSAGE`. A row refused when the list was given is
 * not listed: nothing was kept for it.
 */
export const ADMIN_V2_REWARD_HISTORY_STATUSES = [
  "given",
  "scheduled",
  "cancelled",
  "not_given",
  "failed",
  "all",
] as const;
export type AdminV2RewardHistoryStatus =
  (typeof ADMIN_V2_REWARD_HISTORY_STATUSES)[number];
export const ADMIN_V2_REWARD_STATUS_MESSAGE =
  "status must be one of the following values: given, scheduled, cancelled, not_given, failed, all";

/** A row's `status`: the query's words without `all`. */
export const ADMIN_V2_REWARD_ROW_STATUSES = [
  "given",
  "scheduled",
  "cancelled",
  "not_given",
  "failed",
] as const;
export type AdminV2RewardRowStatus =
  (typeof ADMIN_V2_REWARD_ROW_STATUSES)[number];

/** Where a row comes from. NEW: `scheduled_reward`, a later payout not (yet) paid. */
export const ADMIN_V2_REWARD_HISTORY_SOURCES = [
  "wallet_adjustment",
  "reward_conversion",
  "scheduled_reward",
] as const;
export type AdminV2RewardHistorySource =
  (typeof ADMIN_V2_REWARD_HISTORY_SOURCES)[number];

/**
 * `GET /admin/rewards` query: today's keys plus NEW `status`. Today's filters
 * apply to every status; `from` and `to` read a row's time (`given_at`, else
 * `pay_at`).
 */
export interface AdminV2RewardHistoryQuery {
  page?: number;
  limit?: number;
  user?: string;
  given_by?: string;
  q?: string;
  kind?: AdminV2RewardKind;
  from?: string;
  to?: string;
  status?: AdminV2RewardHistoryStatus;
}

/**
 * One row: today's fields, plus the NEW ones once #3504 ships (a client
 * treats them as absent until then).
 * - A `given` row is today's row; one paid by a later payout also carries
 *   `scheduled_id`, `pay_at` and `late`.
 * - Any other row is a later payout: `source` `scheduled_reward`,
 *   `source_id` and `scheduled_id` its id, `given_at` null, `given_by` the
 *   admin who scheduled it; `not_given_code` on a `not_given` row; the
 *   `cancelled_*` fields and `cancel_reason` on a `cancelled` row.
 * Order: `status=scheduled` is the next payout first (`pay_at` ascending,
 * then `source_id` ascending); every other status, and no status, is newest
 * first (the row's time, `given_at` else `pay_at`, descending, then
 * `source_id` descending, as today's `_id: -1`).
 */
export interface AdminV2RewardHistoryRow {
  given_at: string | null;
  user_id: string | null;
  username: string | null;
  reward_kind: AdminV2RewardKind | null;
  /** Today's stored number, major units of `currency`. Show through `cutMoney2`; never add. */
  amount: number;
  currency: string;
  reason: string | null;
  reference: string | null;
  /** The admin's name. */
  given_by: string | null;
  source: AdminV2RewardHistorySource;
  source_id: string;
  /** NEW. */
  status?: AdminV2RewardRowStatus;
  /** NEW: the later payout this row is, or that paid it. */
  scheduled_id?: string;
  /** NEW: when the later payout was set to pay (UTC). */
  pay_at?: string;
  /** NEW, on a row a later payout paid: true when paid more than 5 minutes after `pay_at`. */
  late?: boolean;
  /** NEW, on a `not_given` row. */
  not_given_code?: AdminV2RewardScheduleNotGivenCode;
  /** NEW, on a `cancelled` row. */
  cancelled_at?: string;
  /** NEW, on a `cancelled` row: the admin's name. */
  cancelled_by?: string;
  /** NEW, on a `cancelled` row: trimmed. */
  cancel_reason?: string;
}

export interface AdminV2RewardHistoryMeta {
  total: number;
  page: number;
  limit: number;
  /** 0 when nothing matches. */
  totalPages: number;
}

/** `GET /admin/rewards`. */
export interface AdminV2RewardHistoryResponse {
  data: AdminV2RewardHistoryRow[];
  meta: AdminV2RewardHistoryMeta;
}

/* ---------- Releasing a reward key (#5484) ---------- */

/**
 * `POST /admin/rewards/key-release` (#5484, founder answer 4 Nov 2026,
 * option B): a money approver releases a reward key that the server refused
 * and that never paid, so the browser holding it can drop the reward without
 * clearing site data (which would reopen the double payment #5358 closed).
 *
 * Who: the give's guard, `@Roles('superadmin')` with `@MoneyApproval()`
 * (the Accountant only while `WITHDRAW_APPROVAL_ACCOUNTANT_ONLY=1`), then the
 * actor header (409 `ADMIN_ACTOR_PRECONDITION_FAILED`), then head office
 * (403 `ADMIN_V2_REWARD_HQ_ONLY_MESSAGE`). Never the admin who asked for the
 * reward: the server knows that admin from its own record of the refused
 * send, never from the request.
 *
 * The server records a send it refused for a reason that does not depend on
 * the key (`ADMIN_V2_REWARD_KEY_REFUSAL_CODES`): the key, the member, the
 * admin from the session and the refusal, the first one only. A key it never
 * refused cannot be released: send the reward again first. It either pays
 * once, replays an earlier payment, or is refused and recorded.
 *
 * Checked in this order, each with its own words:
 * 1. the key (400 `ADMIN_V2_REWARD_KEY_RELEASE_KEY_MESSAGE`, no code);
 * 2. the reason, 1 to 200 characters after trimming (400
 *    `REWARD_KEY_RELEASE_REASON_REQUIRED`);
 * 3. a key the server never refused (404 `REWARD_KEY_NEVER_REFUSED`);
 * 4. a key already released (409 `REWARD_KEY_ALREADY_RELEASED`);
 * 5. the admin who asked for the reward (403 `REWARD_KEY_RELEASE_BY_ASKER`);
 * 6. in one transaction, after locking the member row every grant locks: a
 *    reward recorded under the key for ANY member (a member merge moves a
 *    closed account's reward records to the kept account, #5484 review),
 *    paid (409 `REWARD_KEY_PAID`, `ADMIN_V2_REWARD_KEY_PAID_MESSAGE`) or
 *    kept as a later payout (409 `REWARD_KEY_PAID`,
 *    `ADMIN_V2_REWARD_KEY_SCHEDULED_MESSAGE`). Otherwise the key is voided
 *    for good and one `ADMIN_V2_REWARD_KEY_RELEASED_ACTION` event is
 *    written, in the same transaction.
 * A grant of a released key afterwards, on any route and for any member, is
 * refused: the single give, the quest prize and a credit on Add extra
 * cashback answer 409 `REWARD_KEY_RELEASED`, a list row and a later payout
 * at its time answer `key_conflict`. A grant of a key the server recorded as
 * refused for another member is refused too (409
 * `REWARD_KEY_HELD_FOR_ANOTHER_MEMBER`, a list row's `key_conflict`): a
 * release locks only its own member's row, so this is how a grant for
 * another member meets it.
 */
export const ADMIN_V2_REWARD_KEY_RELEASE_PATH = "/admin/rewards/key-release";
/** The release's reason, after trimming. */
export const ADMIN_V2_REWARD_KEY_RELEASE_REASON_MAX_LENGTH = 200;
/** The Platform activity action of a release. */
export const ADMIN_V2_REWARD_KEY_RELEASED_ACTION = "reward.key_released";

/**
 * The refusals the server records against a key, the only ones a release
 * accepts. Each is final for the key and was answered with nothing written:
 * - `account_closed`: anonymized or scheduled for deletion (#5124), or, on a
 *   list row, also merged (`adminV2RewardAccountClosed`);
 * - `account_disabled`: the account is disabled (#5376): the single give's
 *   403 `MEMBER_ACCOUNT_DISABLED`, or a list row's `account_disabled`;
 * - `account_merged`: the single give's 409 `MEMBER_ACCOUNT_MERGED` (#4336);
 * - `wallet_frozen`: the wallet is frozen (#5124);
 * - `member_not_found`: no member has that id;
 * - `over_cap`: the single give's 400 `REWARD_OVER_CAP` (#3504 S0);
 * - `compensation`: the single give's 400 for a new compensation (#3114).
 * A key conflict, a refusal before the key is read (the role, the actor
 * header, head office, a switch, a malformed body) and a failure that may
 * not be final (a lost lock, a timeout) are never recorded.
 */
export const ADMIN_V2_REWARD_KEY_REFUSAL_CODES = [
  "account_closed",
  "account_disabled",
  "account_merged",
  "wallet_frozen",
  "member_not_found",
  "over_cap",
  "compensation",
] as const;
export type AdminV2RewardKeyRefusalCode =
  (typeof ADMIN_V2_REWARD_KEY_REFUSAL_CODES)[number];

/** The codes of the release's refusals, and of a grant of a released key. */
export const ADMIN_V2_REWARD_KEY_RELEASE_ERROR_CODES = [
  "REWARD_KEY_RELEASE_REASON_REQUIRED",
  "REWARD_KEY_NEVER_REFUSED",
  "REWARD_KEY_ALREADY_RELEASED",
  "REWARD_KEY_RELEASE_BY_ASKER",
  "REWARD_KEY_PAID",
  "REWARD_KEY_RELEASED",
  "REWARD_KEY_HELD_FOR_ANOTHER_MEMBER",
] as const;
export type AdminV2RewardKeyReleaseErrorCode =
  (typeof ADMIN_V2_REWARD_KEY_RELEASE_ERROR_CODES)[number];

export const ADMIN_V2_REWARD_KEY_RELEASE_KEY_MESSAGE =
  "key must be 1 to 128 letters, digits or . _ : -.";
export const ADMIN_V2_REWARD_KEY_RELEASE_REASON_MESSAGE =
  "Give a reason for dropping this reward: 1 to 200 characters. Nothing was changed.";
export const ADMIN_V2_REWARD_KEY_NEVER_REFUSED_MESSAGE =
  "The server has no refused send of this reward, so it cannot be dropped. Send the reward again first: it either pays once or is refused, and a refused reward can then be dropped. Nothing was changed.";
export const ADMIN_V2_REWARD_KEY_ALREADY_RELEASED_MESSAGE =
  "This reward was already dropped. It can never pay. Nothing was changed.";
export const ADMIN_V2_REWARD_KEY_RELEASE_BY_ASKER_MESSAGE =
  "You asked for this reward, so you cannot drop it. Another admin with the Accountant role must drop it. Nothing was changed.";
export const ADMIN_V2_REWARD_KEY_PAID_MESSAGE =
  "This reward was already given under this key, so it cannot be dropped. Nothing was changed.";
export const ADMIN_V2_REWARD_KEY_SCHEDULED_MESSAGE =
  "This reward is kept as a later payout under this key, so it cannot be dropped. Cancel the payout instead. Nothing was changed.";
/** A grant of a released key: the single give and the quest prize. */
export const ADMIN_V2_REWARD_KEY_RELEASED_MESSAGE =
  "This reward was dropped by a money approver, so its key can never pay. Nothing was credited.";
/** A grant of a key the server recorded as refused for another member. */
export const ADMIN_V2_REWARD_KEY_OTHER_MEMBER_MESSAGE =
  "This reward's key was first sent for another member, so it cannot pay this one. Nothing was credited.";

/** `POST /admin/rewards/key-release` body. */
export interface AdminV2RewardKeyReleaseRequest {
  /** The reward's key: the single give's Idempotency-Key or a list row's `key`. */
  key: string;
  /** Why it is dropped: 1 to 200 characters after trimming. */
  reason: string;
}

/** 200: the key is voided for good. */
export interface AdminV2RewardKeyReleaseResponse {
  key: string;
  /** The member the server's record names, 24 hex lowercase. */
  user: string;
  /** The refusal the server recorded for the key. */
  refusal: AdminV2RewardKeyRefusalCode;
  release_id: string;
  /** UTC, with milliseconds. */
  released_at: string;
}
