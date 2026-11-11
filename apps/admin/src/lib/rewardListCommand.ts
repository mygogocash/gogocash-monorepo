/**
 * The durable list command behind page 4's list give (#4373 slice 2a,
 * `POST /admin/rewards/give`, #3504 S1). A sibling of `rewardGrantCommand.ts`,
 * which stays unchanged: it takes that file's browser-wide Web Lock, so a
 * list send and a single give never run at once across tabs, and follows its
 * storage rules (one saved item per browser, owned by one admin, read fail
 * closed, keys from Web Crypto).
 *
 * Each reward in a list has its own idempotency key, saved with the reward it
 * names before the request leaves and kept until the server proves that
 * reward's outcome. A lost answer, a reload or a second tab sends the same
 * key again, and the server replays it instead of paying twice. A refusal of
 * the whole list keeps every key. A row's key is released only when the
 * server's answer for that row proves the key holds nothing (`rowReleased`).
 *
 * Slice 2b: a reward that pays later carries its `pay_at` text in its
 * intent, saved with its key, so a retry sends the same text; one that pays
 * now sends none. `scheduled` proves a row only when that row sent `pay_at`,
 * at that instant.
 *
 * #5421, Pay now instead: a later reward that was sent, is not done, and
 * whose time is more than 5 minutes past can never be sent again with its
 * `pay_at` (the server refuses that window for a key that holds nothing).
 * Pay now sends that row alone, under the SAME key and with NO `pay_at`,
 * marked `payNow` before the request leaves; every later send of the row
 * (Pay now or Give) sends no `pay_at` either. `pay_at` is in the key's effect
 * hash, so a key the earlier send kept answers `key_conflict` and writes
 * nothing: the row is "kept earlier", done, and never sent again or
 * re-keyed. A key that held nothing pays once; one an earlier Pay now paid
 * replays. A row sent again (`sent`) that is not done may have paid, so it
 * is never removed, cleared or dropped by a new list (the #5410 review).
 *
 * #5421 review round 1, L4: such a row never stops the browser giving other
 * rewards. While paying later is switched off, a row that would send its
 * `pay_at` is held back (`isRewardListRowHeld`): saved as it is and not
 * sent, since the server refuses the whole list for a later row whose key
 * holds nothing. Clear list keeps each row that may have paid and clears
 * the rest.
 *
 * #5532 (the #5515 review, round 3, L2): the server's own refusal of a row's
 * paid time ("pay_at must be now or later", `rewardListPastRowId`) shows that
 * time passed, so Pay now may send that row while this browser's clock is
 * behind the server's, and a slow clock no longer keeps every Give refused
 * until it catches up.
 */
import {
  ADMIN_V2_REWARD_LIST_MAX_ROWS,
  ADMIN_V2_REWARD_NOT_GIVEN_CODES,
  ADMIN_V2_REWARD_PAY_AT_GRACE_MS,
  adminV2RewardAmountMinor,
  adminV2RewardListProblem,
  adminV2RewardPayAtMs,
  adminV2RewardRowMessage,
} from "@gogocash/contracts";
import type {
  AdminV2RewardCurrency,
  AdminV2RewardGiveRow,
  AdminV2RewardListKind,
  AdminV2RewardNotGivenCode,
} from "@gogocash/contracts";

import {
  createRewardIdempotencyKey,
  isValidRewardIdempotencyKey,
  readDurableRewardGrantCommand,
  withRewardGrantCommandLock,
  type RewardCommandStorage,
} from "./rewardGrantCommand";

const REWARD_LIST_STORAGE_KEY = "gogocash.admin.rewardList.v1";
const MEMBER_ID = /^[0-9a-f]{24}$/;
/** A row id, a record id or a scheduled id as saved: bounded, no spaces. */
const SAVED_ID = /^[A-Za-z0-9._:-]{1,160}$/;
/**
 * Whole-list refusals the route answers before it writes any row: sign-in,
 * the role and money-approval guards, the body pipe, the actor check, head
 * office, and the list and pay_at checks (`reward-give.controller.ts`,
 * `reward-list.service.ts` `give`).
 */
const PRE_WRITE_STATUSES: readonly number[] = [
  400, 401, 403, 404, 409, 413, 422, 429,
];
/** The two switch refusals, also answered before any row is written. */
const PRE_WRITE_503_CODES: readonly string[] = [
  "REWARD_BATCH_DISABLED",
  "REWARD_SCHEDULE_DISABLED",
];

const ANOTHER_ADMIN =
  "Another admin has a saved reward list in this browser. Reconcile it under that account first.";
const LIST_CHANGED =
  "This list changed in another tab. Check it below, then press Give again.";
const SINGLE_PENDING =
  "A reward sent from this browser has no clear answer yet. Retry that exact reward before giving a list.";
const SINGLE_OTHER_ADMIN =
  "Another admin has a saved reward command in this browser. Reconcile it under that account first.";
const NO_ADMIN = "The signed-in admin identity is missing.";
const NOTHING_TO_SEND = "Add a reward to the list first.";
const TOO_MANY = `A list holds at most ${ADMIN_V2_REWARD_LIST_MAX_ROWS} rewards.`;
const TAKEN = "A member can be in the list only once.";
const NO_KEY =
  "Could not create a valid key for each reward, so nothing was sent.";
const NOT_SAVED =
  "This browser could not save the list's keys, so nothing was sent.";
const CHANGE_NOT_SAVED = "This browser could not save the change.";
const UNPROVEN =
  "The server's answer did not prove every reward in the list. Each keeps its key.";
/**
 * Where a reward that may have paid shows, and the guard after it (#5421
 * review round 2, M1): a key that holds nothing shows nothing in Given
 * rewards, yet pays once sent, so it is never given again by hand.
 */
const FIND_IT =
  "look for it in Given rewards under More filters, with Status set to All statuses";
/**
 * #5532 round 2 (its fresh review, M2): where a reward an earlier send may
 * have given shows, and the guard, said once for each blocked message about
 * such a reward. Its key can still pay it, so not there means not given yet.
 */
const CHECK_IT = `To see whether an earlier send gave it, ${FIND_IT}. If it is not there, it has not been given yet, but the key this browser keeps can still pay it. Unless it shows Cancelled, Not given or Failed there, do not give it again by hand.`;
const CHECK_EACH = `To see whether an earlier send gave one, ${FIND_IT}. If one is not there, it has not been given yet, but the key this browser keeps can still pay it. Unless one shows Cancelled, Not given or Failed there, do not give it again by hand.`;
const MAY_HAVE_PAID = `This reward may have been given by an earlier send, so it cannot be removed. Send it again with the same key. To see whether it was given, ${FIND_IT}. If it is not there, it has not been given yet, but the key this browser keeps can still pay it. Unless it shows Cancelled, Not given or Failed there, do not give it again by hand.`;
const GIVEN_STAYS =
  "A given reward stays in the list until you start a new list.";
const STILL_UNRESOLVED = `Every reward in this list may have been given by an earlier send, so none can be cleared. Send each again with the same key. To see whether one was given, ${FIND_IT}. If one is not there, it has not been given yet, but the key this browser keeps can still pay it. Unless one shows Cancelled, Not given or Failed there, do not give it again by hand.`;
/**
 * Held while the server reports paying later off, or while the page cannot
 * tell whether it is on (#5421 review round 2, L1).
 */
const HELD_ONLY =
  "Every reward left in this list pays later and is held back until this page reads that paying later is on, so nothing was sent. Each keeps its key.";
const NOT_PAYABLE =
  "Pay now instead is only for a later reward sent with no clear answer whose paid time passed more than 5 minutes ago. Nothing was sent.";
/**
 * #5532 round 2: a blocked Give, or a Pay now it cannot send, leaves a reward
 * an earlier send may have given on its key, so the words say where Given
 * rewards shows it; with no such reward they say only what was not sent.
 * Round 3 (N2): the key is named only for a reward that may have been
 * given, since one sent before and released holds no key.
 */
const NOT_SAVED_KEPT = `${NOT_SAVED} Each reward that may have been given keeps its key. ${CHECK_EACH}`;
const NOT_PAYABLE_KEPT = `${NOT_PAYABLE} The reward stays on its key. ${CHECK_IT}`;
/** Only a reward Pay now can send gets this far: one an earlier send may have given. */
const PAY_NOW_NOT_SAVED = `This browser could not save Pay now, so nothing was sent, and the reward stays on its key. ${CHECK_IT}`;
const PAY_NOW_UNPROVEN =
  "The server's answer did not prove this reward's outcome. It keeps its key.";
/**
 * #5532: the server's words for a `pay_at` more than 5 minutes past
 * (`adminV2RewardPayAtWindowProblem`), in its 400 for the whole list.
 */
const PAST_PROBLEM = "pay_at must be now or later.";

/** One reward as Review pinned it. Never changed once it has a key. */
export type RewardListIntent = Readonly<{
  /** The member ID, 24 hex characters, lower case. */
  user: string;
  reward_kind: AdminV2RewardListKind;
  /** Trimmed, 1 to 500 characters. */
  reason: string;
  /** Trimmed; "" sends no `reference`. */
  reference: string;
  /** Decimal text with at most 2 decimals, as typed and checked. */
  amount: string;
  currency: AdminV2RewardCurrency;
  /** Slice 2b's later payout, the exact text sent; null pays now, sends none. */
  pay_at: string | null;
}>;

/** The server's proven answer for one row. */
export type RewardListAnswer =
  | Readonly<{ outcome: "paid"; record_id: string; replayed: boolean }>
  | Readonly<{
      outcome: "scheduled";
      scheduled_id: string;
      pay_at: string;
      replayed: boolean;
    }>
  | Readonly<{ outcome: "not_given"; code: AdminV2RewardNotGivenCode }>;

export type RewardListRow = Readonly<{
  /** The page's own id for the card; never sent. */
  id: string;
  intent: RewardListIntent;
  /** Null until the row's first send, and again after a release. */
  key: string | null;
  /** True while a send of this key may have written on the server: a retry. */
  sent: boolean;
  /**
   * #5421: Pay now instead was pressed for this later reward, so from then on
   * it is sent with no `pay_at`, under the same key. Only ever set on a later
   * reward that was sent; a list saved before #5421 reads as false.
   */
  payNow: boolean;
  answer: RewardListAnswer | null;
}>;

export type RewardListCommand = Readonly<{
  ownerId: string;
  rows: readonly RewardListRow[];
}>;

/** A reward Review added that was never sent: it has no key yet. */
export type RewardListDraft = Readonly<{
  id: string;
  intent: RewardListIntent;
}>;

export type RewardListSendResult =
  | Readonly<{ kind: "blocked"; words: string }>
  | Readonly<{ kind: "answered"; command: RewardListCommand }>
  | Readonly<{
      kind: "refused";
      command: RewardListCommand;
      error: unknown;
      /** The ids of the rows sent, in order: the server's "Row N" is the Nth. */
      sent: readonly string[];
    }>
  | Readonly<{ kind: "unsure"; command: RewardListCommand; error: unknown }>;

export type RewardListChange =
  | Readonly<{ kind: "blocked"; words: string }>
  | Readonly<{ kind: "saved"; command: RewardListCommand | null }>;

type LockedInput = Readonly<{
  storage: RewardCommandStorage;
  ownerId: string;
  /** `rewardListFingerprint` of the list the page showed; "" for none. */
  shown: string;
}>;

type Opened =
  | { ok: true; ownerId: string; current: RewardListCommand | null }
  | { ok: false; words: string };

type SendingRow = {
  id: string;
  give: AdminV2RewardGiveRow;
  retry: boolean;
  /** The row's answer before this send, given back by a refusal before any write. */
  earlier: RewardListAnswer | null;
};
type Settled = { answer: RewardListAnswer | undefined; retry: boolean };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNotGivenCode(value: unknown): value is AdminV2RewardNotGivenCode {
  return ADMIN_V2_REWARD_NOT_GIVEN_CODES.some((code) => code === value);
}

function isIsoInstant(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const time = new Date(value);
  return !Number.isNaN(time.getTime()) && time.toISOString() === value;
}

function errorWords(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * #5421: a Pay now answered `key_conflict`. The key already holds this
 * reward as the earlier send kept it (its later payout, or a record it paid
 * at once), so nothing was written: done, and never sent again or re-keyed.
 */
export function isRewardListRowKeptEarlier(row: RewardListRow): boolean {
  return (
    row.payNow &&
    row.answer?.outcome === "not_given" &&
    row.answer.code === "key_conflict"
  );
}

/** Paid, kept as a later payout, or kept earlier: the server proved it. */
export function isRewardListRowDone(row: RewardListRow): boolean {
  return (
    row.answer?.outcome === "paid" ||
    row.answer?.outcome === "scheduled" ||
    isRewardListRowKeptEarlier(row)
  );
}

/**
 * Sent with no answer that proves it given or never kept, so it may have
 * paid: it can only be sent again with the same key, never removed, cleared
 * or dropped by a new list. A retry answered not given, with any code, is
 * one: the earlier send of its key may still be running on the server (the
 * #5410 review, LOW-2).
 */
export function isRewardListRowUnresolved(row: RewardListRow): boolean {
  return row.sent && !isRewardListRowDone(row);
}

/**
 * #5421 review round 1, L4: whether Give holds this row back while the
 * server does not report paying later on (`scheduleOff`). It is not done and
 * would send its `pay_at`, and the server refuses the whole list (503
 * `REWARD_SCHEDULE_DISABLED`) for a later row whose key holds nothing, so
 * sending it would stop every other reward. It stays saved as it is (key,
 * mark and answer), is never dropped or re-keyed, and is sent with the same
 * key once paying later is back on; Pay now instead sends no `pay_at`.
 */
export function isRewardListRowHeld(
  row: RewardListRow,
  scheduleOff: boolean,
): boolean {
  return (
    scheduleOff &&
    row.intent.pay_at !== null &&
    !row.payNow &&
    !isRewardListRowDone(row)
  );
}

/**
 * Whether Pay now instead may send this row: a later reward that was sent,
 * is not done, and whose paid time is more than 5 minutes past, so the
 * server would refuse its `pay_at` again. Past by `nowMs`, the browser's
 * clock, or by `serverPast`: the server refused this row's own paid time as
 * past (`rewardListPastRowId`), which holds while this browser's clock is
 * behind the server's (#5532). Either only decides when the button shows;
 * the key decides what pays.
 */
export function canPayRewardListRowNow(
  row: RewardListRow,
  nowMs: number,
  serverPast = false,
): boolean {
  if (row.intent.pay_at === null || !row.sent || row.key === null) {
    return false;
  }
  if (isRewardListRowDone(row)) return false;
  if (serverPast) return true;
  const payAtMs = adminV2RewardPayAtMs(row.intent.pay_at);
  return payAtMs !== null && nowMs > payAtMs + ADMIN_V2_REWARD_PAY_AT_GRACE_MS;
}

/**
 * #5532: the id of the row a refused send proves past by the server's own
 * clock, or null. The server checks a new key's `pay_at` window after the
 * list checks, and refuses the first row whose paid time is more than 5
 * minutes past with a 400, "Row N: pay_at must be now or later. Nothing in
 * the list was given." (`adminV2RewardRowMessage`), N counting the rows
 * sent: `sent`, the refused result's ids in the order sent. That refusal,
 * not this browser's clock, shows the row's paid time has passed. It never
 * shows it early: the server's own clock passed it.
 */
export function rewardListPastRowId(
  error: unknown,
  sent: readonly string[],
): string | null {
  if (!isRecord(error) || failureOf(error).status !== 400) return null;
  const message = isRecord(error.data) ? error.data.message : undefined;
  if (typeof message !== "string") return null;
  for (const [index, id] of sent.entries()) {
    if (message === adminV2RewardRowMessage(index, PAST_PROBLEM)) return id;
  }
  return null;
}

function parseIntent(value: unknown): RewardListIntent {
  if (!isRecord(value)) throw new Error("invalid intent");
  const { user, reward_kind, reason, reference, amount, currency, pay_at } =
    value;
  if (
    typeof user !== "string" ||
    !MEMBER_ID.test(user) ||
    (reward_kind !== "giveaway" && reward_kind !== "prize") ||
    typeof reason !== "string" ||
    reason === "" ||
    reason !== reason.trim() ||
    typeof reference !== "string" ||
    reference !== reference.trim() ||
    typeof amount !== "string" ||
    adminV2RewardAmountMinor(amount) === null ||
    (currency !== "THB" && currency !== "USD") ||
    (pay_at !== null &&
      (typeof pay_at !== "string" || adminV2RewardPayAtMs(pay_at) === null))
  ) {
    throw new Error("invalid intent");
  }
  return { user, reward_kind, reason, reference, amount, currency, pay_at };
}

function parseAnswer(value: unknown): RewardListAnswer | null {
  if (value === null) return null;
  if (!isRecord(value)) throw new Error("invalid answer");
  const { outcome, record_id, scheduled_id, pay_at, code, replayed } = value;
  if (
    outcome === "paid" &&
    typeof record_id === "string" &&
    SAVED_ID.test(record_id) &&
    typeof replayed === "boolean"
  ) {
    return { outcome, record_id, replayed };
  }
  if (
    outcome === "scheduled" &&
    typeof scheduled_id === "string" &&
    SAVED_ID.test(scheduled_id) &&
    isIsoInstant(pay_at) &&
    typeof replayed === "boolean"
  ) {
    return { outcome, scheduled_id, pay_at, replayed };
  }
  if (outcome === "not_given" && isNotGivenCode(code)) {
    return { outcome, code };
  }
  throw new Error("invalid answer");
}

function parseRow(value: unknown): RewardListRow {
  if (
    !isRecord(value) ||
    typeof value.id !== "string" ||
    !SAVED_ID.test(value.id) ||
    typeof value.sent !== "boolean"
  ) {
    throw new Error("invalid row");
  }
  let key: string | null = null;
  if (value.key !== null) {
    if (
      typeof value.key !== "string" ||
      !isValidRewardIdempotencyKey(value.key)
    ) {
      throw new Error("invalid row");
    }
    key = value.key;
  }
  // A row with no key was never sent, or was released: it is never "sent".
  if (key === null && value.sent) throw new Error("invalid row");
  // #5421: a list saved before Pay now has no mark; any mark is a boolean.
  if (value.payNow !== undefined && typeof value.payNow !== "boolean") {
    throw new Error("invalid row");
  }
  const payNow = value.payNow === true;
  const intent = parseIntent(value.intent);
  const answer = parseAnswer(value.answer);
  // The mark is only ever saved on a later reward that was sent, and a send
  // with no pay_at is never proven scheduled.
  if (
    payNow &&
    (intent.pay_at === null || !value.sent || answer?.outcome === "scheduled")
  ) {
    throw new Error("invalid row");
  }
  return { id: value.id, intent, key, sent: value.sent, payNow, answer };
}

/**
 * The saved list, or null. Anything that does not read back exactly throws,
 * so a key is never dropped without a word.
 */
export function readRewardListCommand(
  storage: RewardCommandStorage,
): RewardListCommand | null {
  try {
    const raw = storage.getItem(REWARD_LIST_STORAGE_KEY);
    if (!raw) return null;
    const value: unknown = JSON.parse(raw);
    if (
      !isRecord(value) ||
      value.version !== 1 ||
      typeof value.ownerId !== "string" ||
      !value.ownerId.trim() ||
      !Array.isArray(value.rows) ||
      value.rows.length === 0 ||
      value.rows.length > ADMIN_V2_REWARD_LIST_MAX_ROWS
    ) {
      throw new Error("invalid list");
    }
    const rows = value.rows.map((row: unknown) => parseRow(row));
    const keys = rows.flatMap((row) => (row.key === null ? [] : [row.key]));
    if (
      new Set(rows.map((row) => row.id)).size !== rows.length ||
      new Set(keys).size !== keys.length
    ) {
      throw new Error("invalid list");
    }
    return { ownerId: value.ownerId.trim(), rows };
  } catch {
    throw new Error(
      "The saved reward list could not be verified. Reconcile it before giving another reward.",
    );
  }
}

function canonicalAnswer(
  answer: RewardListAnswer | null,
): RewardListAnswer | null {
  if (answer === null) return null;
  if (answer.outcome === "paid") {
    const { record_id, replayed } = answer;
    return { outcome: "paid", record_id, replayed };
  }
  if (answer.outcome === "scheduled") {
    const { scheduled_id, pay_at, replayed } = answer;
    return { outcome: "scheduled", scheduled_id, pay_at, replayed };
  }
  return { outcome: "not_given", code: answer.code };
}

/** Keys in one order, so a saved list and its copy compare equal. */
function canonicalRow(row: RewardListRow): RewardListRow {
  const { user, reward_kind, reason, reference, amount, currency, pay_at } =
    row.intent;
  return {
    id: row.id,
    intent: { user, reward_kind, reason, reference, amount, currency, pay_at },
    key: row.key,
    sent: row.sent,
    payNow: row.payNow,
    answer: canonicalAnswer(row.answer),
  };
}

/** What the page showed, compared inside the lock before any change. */
export function rewardListFingerprint(
  command: RewardListCommand | null,
): string {
  if (command === null) return "";
  return JSON.stringify({
    ownerId: command.ownerId,
    rows: command.rows.map(canonicalRow),
  });
}

function save(storage: RewardCommandStorage, command: RewardListCommand) {
  try {
    if (command.rows.length === 0) {
      storage.removeItem(REWARD_LIST_STORAGE_KEY);
    } else {
      storage.setItem(
        REWARD_LIST_STORAGE_KEY,
        JSON.stringify({
          version: 1,
          ownerId: command.ownerId,
          rows: command.rows.map(canonicalRow),
        }),
      );
    }
    return true;
  } catch {
    return false;
  }
}

/** The row as `POST /admin/rewards/give` takes it. */
function giveRow(row: RewardListRow, key: string): AdminV2RewardGiveRow {
  const { intent } = row;
  return {
    key,
    user: intent.user,
    reward_kind: intent.reward_kind,
    reason: intent.reason,
    ...(intent.reference ? { reference: intent.reference } : {}),
    amount: intent.amount,
    currency: intent.currency,
    // A row that pays now sends no pay_at: a browser clock ahead of the
    // server's would make "now" a later payout, and a "now" read again on a
    // retry would be another effect (#3504 S1 review INFO-3). A row marked
    // Pay now instead sends none either, on every send (#5421).
    ...(intent.pay_at !== null && !row.payNow ? { pay_at: intent.pay_at } : {}),
  };
}

/** A refusal's status and code, from the axios answer or a thrown Error. */
function failureOf(error: unknown): {
  status: number | null;
  code: string | null;
} {
  if (!isRecord(error)) return { status: null, code: null };
  const data: Record<string, unknown> = isRecord(error.data) ? error.data : {};
  const code = typeof error.code === "string" ? error.code : data.code;
  return {
    status: typeof error.status === "number" ? error.status : null,
    code: typeof code === "string" ? code : null,
  };
}

/** A refused send's status and code, for the page's words (#5421 review round 1, L2). */
export function rewardListRefusalOf(error: unknown): {
  status: number | null;
  code: string | null;
} {
  return failureOf(error);
}

/**
 * A refusal of the whole list answered before any row was written. Anything
 * else (no answer, a 5xx, a 503 without a list code) may follow rows that
 * already paid, since the list's own audit row is written after them.
 */
function isDefiniteListRefusal(error: unknown): boolean {
  const { status, code } = failureOf(error);
  if (status === null) return false;
  if (PRE_WRITE_STATUSES.includes(status)) return true;
  return status === 503 && code !== null && PRE_WRITE_503_CODES.includes(code);
}

/** Every row's answer, or null unless the response proves each one. */
function proveAnswer(
  response: unknown,
  sent: readonly AdminV2RewardGiveRow[],
): RewardListAnswer[] | null {
  if (!isRecord(response)) return null;
  const results = response.results;
  const counts = response.counts;
  if (!Array.isArray(results) || !isRecord(counts)) return null;
  if (results.length !== sent.length) return null;
  const answers: RewardListAnswer[] = [];
  const tally = { paid: 0, scheduled: 0, not_given: 0 };
  for (const [index, value] of results.entries()) {
    const row = sent[index];
    if (
      !row ||
      !isRecord(value) ||
      value.key !== row.key ||
      value.user !== row.user ||
      typeof value.replayed !== "boolean"
    ) {
      return null;
    }
    if (
      value.outcome === "paid" &&
      typeof value.record_id === "string" &&
      SAVED_ID.test(value.record_id)
    ) {
      answers.push({
        outcome: "paid",
        record_id: value.record_id,
        replayed: value.replayed,
      });
      tally.paid += 1;
    } else if (
      value.outcome === "scheduled" &&
      row.pay_at !== undefined &&
      typeof value.scheduled_id === "string" &&
      SAVED_ID.test(value.scheduled_id) &&
      isIsoInstant(value.pay_at) &&
      Date.parse(value.pay_at) === adminV2RewardPayAtMs(row.pay_at)
    ) {
      answers.push({
        outcome: "scheduled",
        scheduled_id: value.scheduled_id,
        pay_at: value.pay_at,
        replayed: value.replayed,
      });
      tally.scheduled += 1;
    } else if (
      value.outcome === "not_given" &&
      isNotGivenCode(value.code) &&
      value.replayed === false
    ) {
      answers.push({ outcome: "not_given", code: value.code });
      tally.not_given += 1;
    } else {
      return null;
    }
  }
  if (
    counts.paid !== tally.paid ||
    counts.scheduled !== tally.scheduled ||
    counts.not_given !== tally.not_given
  ) {
    return null;
  }
  return answers;
}

/**
 * Whether a `not_given` answer releases the row's key (the table in the
 * slice 2a spec, from the server's order of checks):
 * - `failed` keeps it: the contract asks for the same key again.
 * - A first send (a key never sent, refused before any row was written, or
 *   answered `failed`) releases every other code: nothing is held under a
 *   key the server never kept. `own_account` (#5862 review round 1, L-3, the
 *   admin's own member account) is one of them: the server answers it per
 *   row, never as a refusal of the whole list, so a kept row of that member
 *   never stops the other rewards.
 * - A retry keeps it for every code. The earlier send of the same key had no
 *   answer and may still be running on the server: a retry answered
 *   `wallet_frozen` before it, and then an unfreeze, would let that earlier
 *   send pay under the old key while the page sent a new one (the 2a money
 *   review, LOW-2). A merged account (`account_closed`) and a missing member
 *   are also refused before the key is read again (#5384), and `key_conflict`
 *   may be this row's own earlier send. A kept key that held nothing pays
 *   once on the next send; one an earlier send paid replays.
 */
function rowReleased(code: AdminV2RewardNotGivenCode, retry: boolean): boolean {
  if (code === "failed") return false;
  if (!retry) return true;
  return false;
}

function openList(input: LockedInput): Opened {
  const ownerId = input.ownerId.trim();
  if (!ownerId) return { ok: false, words: NO_ADMIN };
  let current: RewardListCommand | null;
  try {
    current = readRewardListCommand(input.storage);
  } catch (error) {
    return { ok: false, words: errorWords(error) };
  }
  if (current && current.ownerId !== ownerId) {
    return { ok: false, words: ANOTHER_ADMIN };
  }
  if (rewardListFingerprint(current) !== input.shown) {
    return { ok: false, words: LIST_CHANGED };
  }
  return { ok: true, ownerId, current };
}

/** An id for a card the page adds; never sent to the server. */
export function createRewardListRowId(): string {
  return `row-${createRewardIdempotencyKey()}`;
}

/**
 * Sends the list inside the browser-wide lock: the saved rows that are not
 * done, plus the drafts, each with its key. Refuses, sending nothing, while
 * a single reward has no clear answer, while another admin's list is saved,
 * or when the saved list is not the one the page showed. While `scheduleOff`,
 * a row that would send its `pay_at` is held back, saved as it is and not
 * sent (`isRewardListRowHeld`).
 */
export function sendRewardList(
  input: LockedInput & {
    drafts: readonly RewardListDraft[];
    request: (rows: AdminV2RewardGiveRow[]) => Promise<unknown>;
    createKey?: () => string;
    /**
     * The page does not read paying later as on: the server reports it off,
     * or the page cannot tell (#5421 review round 1, L4; round 2, L1).
     */
    scheduleOff?: boolean;
  },
): Promise<RewardListSendResult> {
  return withRewardGrantCommandLock(async (): Promise<RewardListSendResult> => {
    let single: ReturnType<typeof readDurableRewardGrantCommand>;
    try {
      single = readDurableRewardGrantCommand(input.storage);
    } catch (error) {
      return { kind: "blocked", words: errorWords(error) };
    }
    const opened = openList(input);
    if (!opened.ok) return { kind: "blocked", words: opened.words };
    const { ownerId, current } = opened;
    if (single?.status === "pending") {
      return {
        kind: "blocked",
        words: single.ownerId === ownerId ? SINGLE_PENDING : SINGLE_OTHER_ADMIN,
      };
    }
    // A list whose every reward is done gives way to the next one; a row
    // that may have paid is never dropped (isRewardListRowUnresolved).
    const base =
      current && !current.rows.every(isRewardListRowDone) ? current.rows : [];
    const members = new Set(base.map((row) => row.intent.user));
    const rows: RewardListRow[] = [...base];
    for (const draft of input.drafts) {
      if (members.has(draft.intent.user)) {
        return { kind: "blocked", words: TAKEN };
      }
      members.add(draft.intent.user);
      rows.push({
        ...draft,
        key: null,
        sent: false,
        payNow: false,
        answer: null,
      });
    }
    if (rows.length > ADMIN_V2_REWARD_LIST_MAX_ROWS) {
      return { kind: "blocked", words: TOO_MANY };
    }
    const createKey = input.createKey ?? createRewardIdempotencyKey;
    const scheduleOff = input.scheduleOff === true;
    const used = new Set(rows.flatMap((row) => (row.key ? [row.key] : [])));
    const staged: RewardListRow[] = [];
    const sending: SendingRow[] = [];
    let held = 0;
    for (const row of rows) {
      if (isRewardListRowDone(row)) {
        staged.push(row);
        continue;
      }
      // Held back as it is: no new key, no mark, nothing sent (round 1, L4).
      if (isRewardListRowHeld(row, scheduleOff)) {
        staged.push(row);
        held += 1;
        continue;
      }
      let key = row.key;
      if (key === null) {
        let fresh: string;
        try {
          fresh = createKey();
        } catch {
          return { kind: "blocked", words: NO_KEY };
        }
        if (!isValidRewardIdempotencyKey(fresh) || used.has(fresh)) {
          return { kind: "blocked", words: NO_KEY };
        }
        used.add(fresh);
        key = fresh;
      }
      // Marked as possibly sent before the request leaves; a Pay now mark
      // stays, so the row is sent with no pay_at (#5421).
      const next: RewardListRow = { ...row, key, sent: true, answer: null };
      staged.push(next);
      sending.push({
        id: row.id,
        give: giveRow(next, key),
        retry: row.sent,
        earlier: row.answer,
      });
    }
    if (sending.length === 0) {
      return { kind: "blocked", words: held > 0 ? HELD_ONLY : NOTHING_TO_SEND };
    }
    const gives = sending.map((item) => item.give);
    // The contract's own check, the server's first problem, before anything
    // is saved or sent.
    const problem = adminV2RewardListProblem(gives);
    if (problem) return { kind: "blocked", words: problem.message };
    const inFlight: RewardListCommand = { ownerId, rows: staged };
    if (!save(input.storage, inFlight)) {
      // #5532 round 2: the kept key is named only while the list holds a
      // reward an earlier send may have given (round 3, N2).
      return {
        kind: "blocked",
        words: base.some(isRewardListRowUnresolved)
          ? NOT_SAVED_KEPT
          : NOT_SAVED,
      };
    }
    let response: unknown;
    try {
      response = await input.request(gives);
    } catch (error) {
      if (!isDefiniteListRefusal(error)) {
        return { kind: "unsure", command: inFlight, error };
      }
      // Refused before any row was written: every key stays, and each row
      // gets back what it had before this send: whether it was a retry, and
      // its earlier answer (the 2a money review, round 2, INFO-2).
      const before = new Map(
        sending.map((item): [string, SendingRow] => [item.id, item]),
      );
      const refused: RewardListCommand = {
        ownerId,
        rows: staged.map((row) => {
          const item = before.get(row.id);
          return item === undefined
            ? row
            : { ...row, sent: item.retry, answer: item.earlier };
        }),
      };
      if (!save(input.storage, refused)) {
        return { kind: "unsure", command: inFlight, error };
      }
      return {
        kind: "refused",
        command: refused,
        error,
        sent: sending.map((item) => item.id),
      };
    }
    const answers = proveAnswer(response, gives);
    if (answers === null) {
      return { kind: "unsure", command: inFlight, error: new Error(UNPROVEN) };
    }
    const settled = new Map(
      sending.map((item, index): [string, Settled] => [
        item.id,
        { answer: answers[index], retry: item.retry },
      ]),
    );
    const answered: RewardListCommand = {
      ownerId,
      rows: staged.map((row) => {
        const done = settled.get(row.id);
        const answer = done?.answer;
        if (!done || !answer) return row;
        if (answer.outcome !== "not_given") return { ...row, answer };
        if (rowReleased(answer.code, done.retry)) {
          return { ...row, key: null, sent: false, answer };
        }
        return { ...row, sent: done.retry, answer };
      }),
    };
    if (!save(input.storage, answered)) {
      return { kind: "unsure", command: inFlight, error: new Error(UNPROVEN) };
    }
    return { kind: "answered", command: answered };
  });
}

/**
 * Pay now instead (#5421), inside the browser-wide lock: sends the one saved
 * row the page showed, under its own key and with no `pay_at`, one request
 * per call, and only while `canPayRewardListRowNow` holds at `nowMs` or by
 * `serverPast` (#5532). The row is saved as `payNow`, possibly sent, before
 * the request leaves, with no answer: an earlier answer is never kept while
 * it is out (the #5515 review, round 3, L3). Waits like `sendRewardList` for
 * a single reward with no clear answer, another admin's list, or a list that
 * changed in another tab.
 *
 * - A refusal before any write puts the list back as it was.
 * - No answer, or one that does not prove the row, keeps the key and the
 *   mark, so the next Pay now or Give sends the same key with no `pay_at`.
 * - A Pay now is always a retry (the row was sent), so its key is kept for
 *   every answer (`rowReleased`). `key_conflict` is kept earlier (done);
 *   another not-given code leaves it unresolved.
 */
export function payRewardListRowNow(
  input: LockedInput & {
    rowId: string;
    /** The browser's clock when Pay now was pressed. */
    nowMs: number;
    /**
     * #5532: the server refused this row's own paid time as past
     * (`rewardListPastRowId`), whatever this browser's clock says.
     */
    serverPast?: boolean;
    request: (rows: AdminV2RewardGiveRow[]) => Promise<unknown>;
  },
): Promise<RewardListSendResult> {
  return withRewardGrantCommandLock(async (): Promise<RewardListSendResult> => {
    let single: ReturnType<typeof readDurableRewardGrantCommand>;
    try {
      single = readDurableRewardGrantCommand(input.storage);
    } catch (error) {
      return { kind: "blocked", words: errorWords(error) };
    }
    const opened = openList(input);
    if (!opened.ok) return { kind: "blocked", words: opened.words };
    const { ownerId, current } = opened;
    if (single?.status === "pending") {
      return {
        kind: "blocked",
        words: single.ownerId === ownerId ? SINGLE_PENDING : SINGLE_OTHER_ADMIN,
      };
    }
    const row = current?.rows.find((item) => item.id === input.rowId);
    if (!current || !row) return { kind: "blocked", words: LIST_CHANGED };
    if (
      row.key === null ||
      !canPayRewardListRowNow(row, input.nowMs, input.serverPast === true)
    ) {
      // #5532 round 2: a reward an earlier send may have given stays on its key.
      return {
        kind: "blocked",
        words: isRewardListRowUnresolved(row) ? NOT_PAYABLE_KEPT : NOT_PAYABLE,
      };
    }
    const staged: RewardListRow = {
      ...row,
      sent: true,
      payNow: true,
      answer: null,
    };
    const give = giveRow(staged, row.key);
    const problem = adminV2RewardListProblem([give]);
    if (problem) return { kind: "blocked", words: problem.message };
    const withRow = (next: RewardListRow): RewardListCommand => ({
      ownerId,
      rows: current.rows.map((item) => (item.id === row.id ? next : item)),
    });
    const inFlight = withRow(staged);
    if (!save(input.storage, inFlight)) {
      return { kind: "blocked", words: PAY_NOW_NOT_SAVED };
    }
    let response: unknown;
    try {
      response = await input.request([give]);
    } catch (error) {
      if (!isDefiniteListRefusal(error)) {
        return { kind: "unsure", command: inFlight, error };
      }
      // Refused before any row was written: nothing changed on the server,
      // so the list goes back to what it was, mark and answer included.
      if (!save(input.storage, current)) {
        return { kind: "unsure", command: inFlight, error };
      }
      return { kind: "refused", command: current, error, sent: [row.id] };
    }
    const answer = proveAnswer(response, [give])?.[0];
    if (answer === undefined) {
      return {
        kind: "unsure",
        command: inFlight,
        error: new Error(PAY_NOW_UNPROVEN),
      };
    }
    const answered = withRow({ ...staged, answer });
    if (!save(input.storage, answered)) {
      return {
        kind: "unsure",
        command: inFlight,
        error: new Error(PAY_NOW_UNPROVEN),
      };
    }
    return { kind: "answered", command: answered };
  });
}

function removeRow(input: LockedInput & { rowId: string }): RewardListChange {
  const opened = openList(input);
  if (!opened.ok) return { kind: "blocked", words: opened.words };
  const { ownerId, current } = opened;
  const row = current?.rows.find((item) => item.id === input.rowId);
  if (!current || !row) return { kind: "blocked", words: LIST_CHANGED };
  if (isRewardListRowDone(row)) {
    return { kind: "blocked", words: GIVEN_STAYS };
  }
  if (isRewardListRowUnresolved(row)) {
    return { kind: "blocked", words: MAY_HAVE_PAID };
  }
  const next: RewardListCommand = {
    ownerId,
    rows: current.rows.filter((item) => item.id !== input.rowId),
  };
  if (!save(input.storage, next)) {
    return { kind: "blocked", words: CHANGE_NOT_SAVED };
  }
  return { kind: "saved", command: next.rows.length > 0 ? next : null };
}

/**
 * Removes a reward the page may drop: never sent, or a first send answered
 * not given. One sent again may have paid, so it is never removed.
 */
export function removeRewardListRow(
  input: LockedInput & { rowId: string },
): Promise<RewardListChange> {
  return withRewardGrantCommandLock(() => Promise.resolve(removeRow(input)));
}

function closeList(input: LockedInput): RewardListChange {
  const opened = openList(input);
  if (!opened.ok) return { kind: "blocked", words: opened.words };
  const rows = opened.current?.rows ?? [];
  const kept = rows.filter(isRewardListRowUnresolved);
  if (kept.length > 0 && kept.length === rows.length) {
    return { kind: "blocked", words: STILL_UNRESOLVED };
  }
  const next: RewardListCommand = { ownerId: opened.ownerId, rows: kept };
  if (!save(input.storage, next)) {
    return { kind: "blocked", words: CHANGE_NOT_SAVED };
  }
  return { kind: "saved", command: kept.length > 0 ? next : null };
}

/**
 * Clear list: every reward that cannot have paid unseen goes (given ones are
 * done, and first sends not given are not sent again). One sent again that
 * is not done may have paid, so it stays with its key, mark and answer until
 * a later send proves it (#5421, decision 2); the list closes once none is
 * left. A list of only such rewards is refused as it is (round 1, L4).
 */
export function closeRewardList(input: LockedInput): Promise<RewardListChange> {
  return withRewardGrantCommandLock(() => Promise.resolve(closeList(input)));
}
