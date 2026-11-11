/**
 * Admin redesign v2, Phase 4 mock (#4378), BE-12: answers the reward routes
 * typed in `packages/contracts/src/admin-v2-rewards.ts`, so page 4 (#4373)
 * can build the list, the later payout and the cancel while #3504 builds the
 * API. Fixture-only; `/api/backend` (real API) never reaches this module.
 *
 *   POST /admin/rewards/give                      key reward-give
 *   POST /admin/rewards/scheduled/:id/cancel      key reward-cancel
 *   GET  /admin/rewards[?status=]                 key rewards-history
 * It owns `GET /admin/rewards` with or without `status`: without it the
 * answer is `status=given`, as the API's default. The list key keeps the name
 * mockAdminV2Shared.ts used for this route (`rewards-history`) before this
 * module took it over, so a fixture string written for it still works; the
 * writes' keys are singular (`reward-give`, `reward-cancel`). The givers
 * (`GET /admin/rewards/givers`) and the summary stay with that module.
 *
 * Fixture switch: NEXT_PUBLIC_ADMIN_V2_MOCK, read on every request. A comma
 * list of <key>:<state>, where state is
 *   empty            the list with no rows (the writes ignore it);
 *   error            500 "Internal server error" (the drawn "Could not load");
 *   refused          403 with the API's words: "Minting stays HQ-only." on
 *                    the writes (a country admin), no permission on the list;
 *   off              the list switch REWARD_BATCH_ENABLED left unset: the
 *                    give is 503 REWARD_BATCH_DISABLED and writes nothing;
 *   schedule-off     the schedule switch REWARD_SCHEDULE_ENABLED left unset,
 *                    for the whole module whichever key carries it: a give
 *                    with a later row is 503 REWARD_SCHEDULE_DISABLED and
 *                    writes nothing, a list paying now still pays, the worker
 *                    stops, so a due payout stays `scheduled` (its `pay_at`
 *                    in the past) and can still be cancelled; once the state
 *                    is cleared it pays at the next request, marked `late`;
 *   accountant-only  WITHDRAW_APPROVAL_ACCOUNTANT_ONLY=1 on that write: only a
 *                    role holding withdraw:approve (the Accountant) passes;
 *                    everyone else, a Super Admin included, gets 403 with the
 *                    money-approval words.
 * The API defaults both switches to off; this mock defaults them to on, so
 * the page can draw every outcome without a variable. "*" applies to every
 * key; an exact key wins. Unknown keys and states are ignored. Example:
 *   NEXT_PUBLIC_ADMIN_V2_MOCK="reward-give:schedule-off" npm run dev
 *
 * Stories (members match the member-lookup fixture in mockAdminV2Shared.ts,
 * so a lookup hit gives here):
 * - 665f0c0ffee00000000000a1 somchai.k, a4 twin.a and a5 twin.b: paid.
 * - 665f0c0ffee00000000000a2 nok.p: wallet frozen, so `wallet_frozen` now
 *   and later (decision A).
 * - Any other 24-hex ID: `member_not_found`.
 * - Closed accounts, so `account_closed` now and later (founder, 1 Nov 2026,
 *   (b) A; the contract's `adminV2RewardAccountClosed`, checked before the
 *   frozen wallet as #5124 does): 665f0c0ffee00000000000c1 (anonymized, no
 *   name), c2 leaving.b (scheduled for deletion), c3 merged.m (merged into
 *   somchai.k: only `merged_into_user_id` is set, #4336) and c4 closed.frozen
 *   (scheduled for deletion and frozen: `account_closed`, not
 *   `wallet_frozen`). c1 is also disabled, as anonymizing sets `disabled`:
 *   still `account_closed`, since closed is checked first.
 * - 665f0c0ffee00000000000a3 (the lookup's disabled member, no username): a
 *   disabled account, so `account_disabled` now and later (#5376, founder
 *   3 Nov 2026), checked after closed and before frozen.
 * - One member's rows in one list add up to at most 10,000.00 THB or 300.00
 *   USD (founder, 1 Nov 2026, (a) A): 6,000.00 and 4,000.00 THB to somchai.k
 *   pay; 6,000.00 and 4,000.01 refuse the whole list, 400 REWARD_OVER_CAP
 *   naming the member and the rows (the contract's `adminV2RewardListProblem`).
 * - 665f0c0ffee00000000000f1 pim.r: its write never commits, so a row paying
 *   now is `failed`, and a later payout fails at its time.
 * - Key "story-paid-1" paid 500.00 THB to somchai.k ("October quest, 2nd
 *   place", reference QUEST-OCT-2): the same reward again is replayed, any
 *   other reward under that key to somchai.k is `key_conflict`.
 * - The same list sent twice: every row answers `replayed`.
 * - Later payouts, dated from when the mock loads: 665f0c0ffee0e00000000001
 *   (somchai.k, in 2 days) and ...0002 (twin.a, in 10 days) are waiting and
 *   can be cancelled; ...0003 was cancelled by krit.n; ...0004 (nok.p) was
 *   not given at its time, the wallet being frozen; ...0005 (pim.r) failed
 *   after 5 tries; ...0006 paid on time and ...0007 paid late. A cancel of
 *   ...0006 is 409 REWARD_ALREADY_PAID; of ...0003 to ...0005, 409
 *   REWARD_NOT_SCHEDULED. ...0008 (somchai.k) came due 30 minutes before the
 *   mock loaded: with `schedule-off` it is the "will pay late" state and can
 *   be cancelled; with the switch on the first request pays it, `late`.
 *   ...0009 (nok.p, due in a day) was scheduled before the wallet was frozen:
 *   at its time it is not given, `wallet_frozen`. ...000a (leaving.b, due in
 *   a day) was scheduled before the account's deletion was: at its time it
 *   is not given, `account_closed`; before then it can be cancelled.
 *   ...000b (merged.m) was scheduled before the merge and ...000c
 *   (closed.frozen) is due in a day: both are not given at their time,
 *   `account_closed`. ...000d (twin.b, key "story-spent-key") lost its key to
 *   a single give an hour ago (record ...f00000000004): at its time it is not
 *   given, `key_conflict`, and writes no record.
 * - The worker: on every request here, unless `schedule-off`, a waiting
 *   payout whose time has come is settled as the API's worker would (paid,
 *   `late` when more than 5 minutes after its time; or not given: its key
 *   held by another record, then the member missing, the account closed,
 *   the account disabled or the wallet frozen; or failed).
 *
 * Roles, as the API: the writes are superadmin with `@MoneyApproval()`. With
 * WITHDRAW_APPROVAL_ACCOUNTANT_ONLY unset, a Super Admin and the built-in
 * Accountant pass, and an admin, an editor, a viewer and a custom role are
 * refused here; `accountant-only` models the flag at `1` (mockApiCore skips
 * its classic write check for these POSTs, so every refusal is this
 * envelope). The list is a viewer read that refuses a custom role.
 *
 * Money: amounts are whole minor units in here, read from the request's
 * decimal text by the contract's `adminV2RewardAmountMinor`; a list row's
 * `amount` is those minor units through the money layer's `fromMinorUnits`.
 * No sum touches money.
 *
 * Not modelled: the X-Expected-Admin-Id check (the mock sees no headers),
 * the idempotency-index 503 and the reward record switch (`schedule-off`
 * stands for any of the worker's three not being ready), a list row whose
 * key another writer's record already holds (only the worker reads records
 * by key), a commit whose result is unknown, today's
 * `given_by`, `q`, `from` and `to` filters, and the refusals of a bad
 * `page`, `limit`, `user` or `kind`.
 * Given rows come only from this module: the classic Create Reward mock does
 * not add to them. State lives in this module until the process restarts.
 */
import {
  ADMIN_V2_REWARD_ALREADY_PAID_MESSAGE,
  ADMIN_V2_REWARD_BAD_SCHEDULED_ID_MESSAGE,
  ADMIN_V2_REWARD_CANCEL_REASON_MAX_LENGTH,
  ADMIN_V2_REWARD_CANCEL_REASON_MESSAGE,
  ADMIN_V2_REWARD_FORBIDDEN_MESSAGE,
  ADMIN_V2_REWARD_HISTORY_STATUSES,
  ADMIN_V2_REWARD_HQ_ONLY_MESSAGE,
  ADMIN_V2_REWARD_LIST_OFF_MESSAGE,
  ADMIN_V2_REWARD_MONEY_APPROVAL_MESSAGE,
  ADMIN_V2_REWARD_NOT_SCHEDULED_MESSAGE,
  ADMIN_V2_REWARD_PAY_WITHIN_MS,
  ADMIN_V2_REWARD_SCHEDULE_MAX_ATTEMPTS,
  ADMIN_V2_REWARD_SCHEDULE_OFF_MESSAGE,
  ADMIN_V2_REWARD_SCHEDULED_NOT_FOUND_MESSAGE,
  ADMIN_V2_REWARD_STATUS_MESSAGE,
  adminV2RewardAccountClosed,
  adminV2RewardAmountMinor,
  adminV2RewardListProblem,
  adminV2RewardPayAtMs,
  adminV2RewardPayAtWindowProblem,
  adminV2RewardRowMessage,
  fromMinorUnits,
  type AdminV2RewardAccountState,
  type AdminV2RewardCurrency,
  type AdminV2RewardErrorBody,
  type AdminV2RewardErrorCode,
  type AdminV2RewardGiveCounts,
  type AdminV2RewardGiveResponse,
  type AdminV2RewardGiveRow,
  type AdminV2RewardHistoryResponse,
  type AdminV2RewardHistoryRow,
  type AdminV2RewardHistoryStatus,
  type AdminV2RewardListKind,
  type AdminV2RewardRowResult,
  type AdminV2RewardScheduleNotGivenCode,
  type AdminV2RewardScheduleStatus,
} from "@gogocash/contracts";
import { roleCan } from "@/lib/rbac/roleStore";
import { meetsApiRoleFloor } from "@/lib/rbac/roles";

// Structural copies of mockApiCore's MockApiInput and MockApiResult. A type
// import from mockApiCore would close a cycle (mockApiCore imports this hook),
// which the no-circular-deps guard counts even though it is erased at runtime.
type MockApiInput = {
  method: string;
  path: string[];
  searchParams: URLSearchParams;
  body: unknown | undefined;
  role?: string;
};
type MockApiResult = { status: number; body: unknown };

type MockState =
  "empty" | "error" | "refused" | "off" | "schedule-off" | "accountant-only";
type RouteKey = "reward-give" | "reward-cancel" | "rewards-history";

const MOCK_STATES: readonly MockState[] = [
  "empty",
  "error",
  "refused",
  "off",
  "schedule-off",
  "accountant-only",
];
const ROUTE_KEYS: readonly RouteKey[] = [
  "reward-give",
  "reward-cancel",
  "rewards-history",
];
const INTERNAL_MESSAGE = "Internal server error";
const OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;
/** Who gives and cancels in the mock: it cannot see the signed-in admin. */
const MOCK_ADMIN = "Super Admin";
const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

/* ---------- Fixtures ---------- */

type Member = {
  /** "" once anonymized: the list shows no name. */
  username: string;
  frozen: boolean;
  /** #5376: `disabled: true` on the member row (the member cannot sign in). */
  disabled: boolean;
  /** The stored fields `adminV2RewardAccountClosed` reads. */
  account: AdminV2RewardAccountState;
  /** The mock's stand-in for a write that never commits. */
  busy: boolean;
};

const SOMCHAI = "665f0c0ffee00000000000a1";
const NOK = "665f0c0ffee00000000000a2";
const TWIN_A = "665f0c0ffee00000000000a4";
const TWIN_B = "665f0c0ffee00000000000a5";
/** The member lookup's disabled member (mockAdminV2Shared.ts). */
const DISABLED = "665f0c0ffee00000000000a3";
const GONE = "665f0c0ffee00000000000c1";
const LEAVING = "665f0c0ffee00000000000c2";
const MERGED = "665f0c0ffee00000000000c3";
const CLOSED_FROZEN = "665f0c0ffee00000000000c4";
const PIM = "665f0c0ffee00000000000f1";
/**
 * The mock admin's own member account (#5862 review round 3, L-1): a row that
 * names it is answered `not_given` / `own_account`, as the real API does,
 * with nothing kept. The members map carries it so the id is a known member.
 */
const OWN_MEMBER = "665f0c0ffee00000000000f2";

const OPEN = { frozen: false, disabled: false, account: {}, busy: false };
const MEMBERS: ReadonlyMap<string, Member> = new Map([
  [SOMCHAI, { ...OPEN, username: "somchai.k" }],
  [NOK, { ...OPEN, username: "nok.p", frozen: true }],
  [TWIN_A, { ...OPEN, username: "twin.a" }],
  [TWIN_B, { ...OPEN, username: "twin.b" }],
  [DISABLED, { ...OPEN, username: "", disabled: true }],
  [
    GONE,
    {
      ...OPEN,
      username: "",
      // Anonymizing also sets `disabled`: still closed, checked first.
      disabled: true,
      account: { anonymized_at: "2026-10-30T00:00:00.000Z" },
    },
  ],
  [
    LEAVING,
    {
      ...OPEN,
      username: "leaving.b",
      account: { deletion_scheduled_for: "2026-12-15T00:00:00.000Z" },
    },
  ],
  // #4336: the merge sets only the pointer on the account it closes.
  [
    MERGED,
    {
      ...OPEN,
      username: "merged.m",
      account: { merged_into_user_id: SOMCHAI },
    },
  ],
  [
    CLOSED_FROZEN,
    {
      ...OPEN,
      username: "closed.frozen",
      frozen: true,
      account: { deletion_scheduled_for: "2026-12-20T00:00:00.000Z" },
    },
  ],
  [PIM, { ...OPEN, username: "pim.r", busy: true }],
  [OWN_MEMBER, { ...OPEN, username: "mock.admin" }],
]);

/**
 * Why a member takes no reward, in #5124's order (closed, then disabled
 * (#5376), then frozen), for a row paying now, a row scheduling and a payout
 * at its time alike; or null.
 */
function memberRefusal(
  member: Member | undefined,
): AdminV2RewardScheduleNotGivenCode | null {
  if (!member) return "member_not_found";
  if (adminV2RewardAccountClosed(member.account)) return "account_closed";
  if (member.disabled) return "account_disabled";
  if (member.frozen) return "wallet_frozen";
  return null;
}

/** A reward record: what a given row reads. */
type RewardRecord = {
  record_id: string;
  /** The idempotency key it was written under, per member. */
  key: string;
  user_id: string;
  reward_kind: AdminV2RewardListKind;
  reason: string;
  reference: string | null;
  amount_minor: number;
  currency: AdminV2RewardCurrency;
  given_by: string;
  given_at: number;
  /** Set when a later payout paid it. */
  scheduled_id?: string;
  pay_at?: number;
  late?: boolean;
};

/** A later payout. */
type Payout = Omit<
  RewardRecord,
  "record_id" | "given_at" | "scheduled_id" | "pay_at" | "late"
> & {
  scheduled_id: string;
  pay_at: number;
  status: AdminV2RewardScheduleStatus;
  attempts: number;
  /** Set once it paid: the record it wrote. */
  record_id?: string;
  not_given_code?: AdminV2RewardScheduleNotGivenCode;
  cancelled_at?: number;
  cancelled_by?: string;
  cancel_reason?: string;
};

/** What a member's key holds: the reward it names and the first answer. */
type KeyEntry = { effect: string; result: AdminV2RewardRowResult };

let records: RewardRecord[] = [];
let payouts: Payout[] = [];
let keys = new Map<string, KeyEntry>();
let nextId = 0x100;

/** 24 hex: "e" for a later payout, "f" for a reward record. */
function mockId(kind: "e" | "f", n: number): string {
  return `665f0c0ffee0${kind}${n.toString(16).padStart(11, "0")}`;
}

function keyOf(userId: string, key: string): string {
  return `${userId}|${key}`;
}

/** The reward a key names: compared exactly, money in minor units, time in ms. */
function effectOf(
  userId: string,
  kind: AdminV2RewardListKind,
  reason: string,
  reference: string | null,
  amountMinor: number,
  currency: AdminV2RewardCurrency,
  payAtMs: number | null,
): string {
  return JSON.stringify([
    userId,
    kind,
    reason,
    reference,
    amountMinor,
    currency,
    payAtMs,
  ]);
}

/** The stories, dated back and forward from `now`. */
function seed(now: number): void {
  nextId = 0x100;
  const paidStory: RewardRecord = {
    record_id: mockId("f", 1),
    key: "story-paid-1",
    user_id: SOMCHAI,
    reward_kind: "prize",
    reason: "October quest, 2nd place",
    reference: "QUEST-OCT-2",
    amount_minor: 50_000,
    currency: "THB",
    given_by: MOCK_ADMIN,
    given_at: now - 2 * DAY_MS,
  };
  const waiting = (
    n: number,
    fields: Partial<Payout> &
      Pick<Payout, "user_id" | "amount_minor" | "currency" | "pay_at">,
  ): Payout => ({
    scheduled_id: mockId("e", n),
    key: `seed-payout-${n}`,
    reward_kind: "giveaway",
    reason: "November campaign",
    reference: null,
    given_by: MOCK_ADMIN,
    status: "scheduled",
    attempts: 0,
    ...fields,
  });
  payouts = [
    waiting(1, {
      user_id: SOMCHAI,
      reward_kind: "prize",
      reason: "Referral week winner",
      amount_minor: 25_000,
      currency: "THB",
      pay_at: now + 2 * DAY_MS,
    }),
    waiting(2, {
      user_id: TWIN_A,
      amount_minor: 1_550,
      currency: "USD",
      pay_at: now + 10 * DAY_MS,
    }),
    waiting(3, {
      user_id: SOMCHAI,
      amount_minor: 7_500,
      currency: "THB",
      pay_at: now + DAY_MS,
      status: "cancelled",
      cancelled_at: now - HOUR_MS,
      cancelled_by: "krit.n",
      cancel_reason: "Wrong amount; sent again as 57.00.",
    }),
    waiting(4, {
      user_id: NOK,
      amount_minor: 4_000,
      currency: "THB",
      pay_at: now - 12 * HOUR_MS,
      status: "not_given",
      not_given_code: "wallet_frozen",
    }),
    waiting(5, {
      user_id: PIM,
      reward_kind: "prize",
      amount_minor: 9_900,
      currency: "THB",
      pay_at: now - 2 * DAY_MS,
      status: "failed",
      attempts: ADMIN_V2_REWARD_SCHEDULE_MAX_ATTEMPTS,
    }),
    waiting(6, {
      user_id: TWIN_A,
      amount_minor: 2_000,
      currency: "USD",
      pay_at: now - DAY_MS,
      status: "paid",
      record_id: mockId("f", 2),
    }),
    waiting(7, {
      user_id: SOMCHAI,
      amount_minor: 15_000,
      currency: "THB",
      pay_at: now - 3 * DAY_MS,
      status: "paid",
      record_id: mockId("f", 3),
    }),
    // Came due before the mock loaded: waits while the schedule switch is
    // off (the "will pay late" state), pays late once it is on.
    waiting(8, {
      user_id: SOMCHAI,
      amount_minor: 3_000,
      currency: "THB",
      pay_at: now - 30 * MINUTE_MS,
    }),
    // Scheduled before nok.p's wallet was frozen: never paid at its time.
    waiting(9, {
      user_id: NOK,
      amount_minor: 6_000,
      currency: "THB",
      pay_at: now + DAY_MS,
    }),
    // Scheduled before leaving.b's deletion was: never paid at its time.
    waiting(10, {
      user_id: LEAVING,
      amount_minor: 4_500,
      currency: "THB",
      pay_at: now + DAY_MS,
    }),
    // Scheduled before merged.m was merged into somchai.k: never paid.
    waiting(11, {
      user_id: MERGED,
      amount_minor: 2_500,
      currency: "THB",
      pay_at: now + DAY_MS,
    }),
    // Closed and frozen: account_closed at its time, closed checked first.
    waiting(12, {
      user_id: CLOSED_FROZEN,
      amount_minor: 1_000,
      currency: "THB",
      pay_at: now + DAY_MS,
    }),
    // Its key was spent by a single give before the worker ran.
    waiting(13, {
      user_id: TWIN_B,
      key: "story-spent-key",
      amount_minor: 5_000,
      currency: "THB",
      pay_at: now + DAY_MS,
    }),
  ];
  const paidFrom = (payout: Payout, givenAt: number): RewardRecord => ({
    record_id: payout.record_id ?? "",
    key: payout.key,
    user_id: payout.user_id,
    reward_kind: payout.reward_kind,
    reason: payout.reason,
    reference: payout.reference,
    amount_minor: payout.amount_minor,
    currency: payout.currency,
    given_by: payout.given_by,
    given_at: givenAt,
    scheduled_id: payout.scheduled_id,
    pay_at: payout.pay_at,
    late: givenAt - payout.pay_at > ADMIN_V2_REWARD_PAY_WITHIN_MS,
  });
  records = [
    paidStory,
    paidFrom(payouts[5], now - DAY_MS + MINUTE_MS),
    paidFrom(payouts[6], now - 3 * DAY_MS + 2 * HOUR_MS),
    // The single give that spent twin.b's key "story-spent-key" an hour ago.
    {
      record_id: mockId("f", 4),
      key: "story-spent-key",
      user_id: TWIN_B,
      reward_kind: "giveaway",
      reason: "Given by hand",
      reference: null,
      amount_minor: 1_000,
      currency: "THB",
      given_by: "krit.n",
      given_at: now - HOUR_MS,
    },
  ];
  keys = new Map([
    [
      keyOf(SOMCHAI, "story-paid-1"),
      {
        effect: effectOf(
          SOMCHAI,
          paidStory.reward_kind,
          paidStory.reason,
          paidStory.reference,
          paidStory.amount_minor,
          paidStory.currency,
          null,
        ),
        result: {
          key: "story-paid-1",
          user: SOMCHAI,
          outcome: "paid",
          record_id: paidStory.record_id,
          replayed: false,
        },
      },
    ],
  ]);
}

seed(Date.now());

export function __resetMockAdminV2RewardsForTest(): void {
  seed(Date.now());
}

/* ---------- Answers and errors ---------- */

function ok(body: unknown): MockApiResult {
  return { status: 200, body };
}

/** The API's envelope (`SanitisedExceptionFilter`), plus an allowlisted code. */
function apiError(
  status: number,
  message: string,
  path: string,
  code?: AdminV2RewardErrorCode,
): MockApiResult {
  const body: AdminV2RewardErrorBody = {
    statusCode: status,
    message,
    timestamp: new Date().toISOString(),
    path,
    ...(code ? { code } : {}),
  };
  return { status, body };
}

/** The request path as the filter logs it: each query value redacted, the names kept. */
function apiPath(input: MockApiInput): string {
  const base = `/${input.path.join("/")}`;
  const names = [...input.searchParams.keys()];
  if (names.length === 0) return base;
  return `${base}?${names.map((name) => `${name}=[redacted]`).join("&")}`;
}

function isMockState(value: string | undefined): value is MockState {
  return MOCK_STATES.some((state) => state === value);
}

/** `NEXT_PUBLIC_ADMIN_V2_MOCK`, read on every request: an exact key wins over "*". */
function stateFor(key: RouteKey): MockState | null {
  const states = new Map<string, MockState>();
  for (const part of (process.env.NEXT_PUBLIC_ADMIN_V2_MOCK ?? "").split(",")) {
    const [name, state] = part.split(":").map((text) => text.trim());
    if (name && isMockState(state)) states.set(name, state);
  }
  return states.get(key) ?? states.get("*") ?? null;
}

/**
 * The schedule switch is one server setting, so `schedule-off` on any of this
 * module's keys (or "*") turns it off for the give and the worker alike.
 */
function scheduleSwitchOff(): boolean {
  return ROUTE_KEYS.some((key) => stateFor(key) === "schedule-off");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

/* ---------- The worker ---------- */

/**
 * Settles every waiting payout whose time has come, as the API's worker
 * would. With the schedule switch off the worker does not run: a due payout
 * stays `scheduled`, can be cancelled, and pays late once the switch is on.
 */
function settleDuePayouts(now: number): void {
  if (scheduleSwitchOff()) return;
  for (const payout of payouts) {
    if (payout.status !== "scheduled" || payout.pay_at > now) continue;
    // The writer reads the key before it locks the member: a record another
    // writer put under this payout's key is never replayed as this payout's.
    const keySpent = records.some(
      (record) =>
        record.user_id === payout.user_id && record.key === payout.key,
    );
    if (keySpent) {
      payout.status = "not_given";
      payout.not_given_code = "key_conflict";
      continue;
    }
    const member = MEMBERS.get(payout.user_id);
    const refused = memberRefusal(member);
    if (!member || refused !== null) {
      payout.status = "not_given";
      payout.not_given_code = refused ?? "member_not_found";
      continue;
    }
    if (member.busy) {
      payout.status = "failed";
      payout.attempts = ADMIN_V2_REWARD_SCHEDULE_MAX_ATTEMPTS;
      continue;
    }
    nextId += 1;
    const record: RewardRecord = {
      record_id: mockId("f", nextId),
      key: payout.key,
      user_id: payout.user_id,
      reward_kind: payout.reward_kind,
      reason: payout.reason,
      reference: payout.reference,
      amount_minor: payout.amount_minor,
      currency: payout.currency,
      given_by: payout.given_by,
      given_at: now,
      scheduled_id: payout.scheduled_id,
      pay_at: payout.pay_at,
      late: now - payout.pay_at > ADMIN_V2_REWARD_PAY_WITHIN_MS,
    };
    records.push(record);
    payout.status = "paid";
    payout.record_id = record.record_id;
  }
}

/* ---------- POST /admin/rewards/give ---------- */

type Plan =
  | { kind: "replayed"; result: AdminV2RewardRowResult }
  | { kind: "conflict"; key: string; user: string }
  | {
      kind: "new";
      row: AdminV2RewardGiveRow;
      user: string;
      reason: string;
      reference: string | null;
      amountMinor: number;
      payAtMs: number | null;
      later: boolean;
      effect: string;
    };

/** Plans one row that `adminV2RewardListProblem` passed; the window is checked by the caller. */
function planRow(row: AdminV2RewardGiveRow): Plan {
  const user = row.user.toLowerCase();
  const reason = row.reason.trim();
  const reference = row.reference?.trim() || null;
  // Both non-null: the list check read the same text first.
  const amountMinor = adminV2RewardAmountMinor(row.amount) ?? 0;
  const payAtMs =
    row.pay_at === undefined ? null : adminV2RewardPayAtMs(row.pay_at);
  const effect = effectOf(
    user,
    row.reward_kind,
    reason,
    reference,
    amountMinor,
    row.currency,
    payAtMs,
  );
  const stored = keys.get(keyOf(user, row.key));
  if (stored) {
    return stored.effect === effect
      ? { kind: "replayed", result: { ...stored.result, replayed: true } }
      : { kind: "conflict", key: row.key, user };
  }
  return {
    kind: "new",
    row,
    user,
    reason,
    reference,
    amountMinor,
    payAtMs,
    later: false,
    effect,
  };
}

/** Writes one new row: a record now, a payout later, or nothing when not given. */
function giveRow(
  plan: Extract<Plan, { kind: "new" }>,
  now: number,
): AdminV2RewardRowResult {
  const { row, user } = plan;
  const notGiven = (
    code: AdminV2RewardScheduleNotGivenCode | "own_account" | "failed",
  ): AdminV2RewardRowResult => ({
    key: row.key,
    user,
    outcome: "not_given",
    code,
    replayed: false,
  });
  // After the key read (a replay never reaches here), before the closed,
  // disabled and frozen checks; final for its key, nothing kept.
  if (user === OWN_MEMBER) return notGiven("own_account");
  const member = MEMBERS.get(user);
  const refused = memberRefusal(member);
  if (!member || refused !== null) {
    return notGiven(refused ?? "member_not_found");
  }
  const fields = {
    key: row.key,
    user_id: user,
    reward_kind: row.reward_kind,
    reason: plan.reason,
    reference: plan.reference,
    amount_minor: plan.amountMinor,
    currency: row.currency,
    given_by: MOCK_ADMIN,
  };
  let result: AdminV2RewardRowResult;
  if (plan.later && plan.payAtMs !== null) {
    nextId += 1;
    const payout: Payout = {
      ...fields,
      scheduled_id: mockId("e", nextId),
      pay_at: plan.payAtMs,
      status: "scheduled",
      attempts: 0,
    };
    payouts.push(payout);
    result = {
      key: row.key,
      user,
      outcome: "scheduled",
      scheduled_id: payout.scheduled_id,
      pay_at: iso(payout.pay_at),
      replayed: false,
    };
  } else {
    if (member.busy) return notGiven("failed");
    nextId += 1;
    const record: RewardRecord = {
      ...fields,
      record_id: mockId("f", nextId),
      given_at: now,
    };
    records.push(record);
    result = {
      key: row.key,
      user,
      outcome: "paid",
      record_id: record.record_id,
      replayed: false,
    };
  }
  keys.set(keyOf(user, row.key), { effect: plan.effect, result });
  return result;
}

function giveList(
  body: unknown,
  state: MockState | null,
  path: string,
): MockApiResult {
  const now = Date.now();
  // The pipe: `rows` is the body's only key.
  const extra = isRecord(body)
    ? Object.keys(body).find((name) => name !== "rows")
    : undefined;
  if (extra !== undefined) {
    return apiError(400, `property ${extra} should not exist`, path);
  }
  if (state === "off") {
    return apiError(
      503,
      ADMIN_V2_REWARD_LIST_OFF_MESSAGE,
      path,
      "REWARD_BATCH_DISABLED",
    );
  }
  if (state === "refused") {
    return apiError(403, ADMIN_V2_REWARD_HQ_ONLY_MESSAGE, path);
  }
  const rows = isRecord(body) ? body.rows : undefined;
  const problem = adminV2RewardListProblem(rows);
  if (problem) {
    return apiError(400, problem.message, path, problem.code ?? undefined);
  }
  settleDuePayouts(now);
  const plans: Plan[] = [];
  for (const [index, row] of (rows as AdminV2RewardGiveRow[]).entries()) {
    const plan = planRow(row);
    // The window only for a new key: a list sent again answers as before.
    if (plan.kind === "new" && plan.payAtMs !== null) {
      const late = adminV2RewardPayAtWindowProblem(plan.payAtMs, now);
      if (late)
        return apiError(400, adminV2RewardRowMessage(index, late), path);
      plan.later = plan.payAtMs > now;
    }
    plans.push(plan);
  }
  if (
    scheduleSwitchOff() &&
    plans.some((plan) => plan.kind === "new" && plan.later)
  ) {
    return apiError(
      503,
      ADMIN_V2_REWARD_SCHEDULE_OFF_MESSAGE,
      path,
      "REWARD_SCHEDULE_DISABLED",
    );
  }
  const results = plans.map((plan): AdminV2RewardRowResult => {
    if (plan.kind === "replayed") return plan.result;
    if (plan.kind === "conflict") {
      return {
        key: plan.key,
        user: plan.user,
        outcome: "not_given",
        code: "key_conflict",
        replayed: false,
      };
    }
    return giveRow(plan, now);
  });
  const counts: AdminV2RewardGiveCounts = {
    paid: 0,
    scheduled: 0,
    not_given: 0,
  };
  for (const result of results) counts[result.outcome] += 1;
  const answer: AdminV2RewardGiveResponse = { results, counts };
  return ok(answer);
}

/* ---------- The list ---------- */

function recordRow(record: RewardRecord): AdminV2RewardHistoryRow {
  return {
    given_at: iso(record.given_at),
    user_id: record.user_id,
    username: MEMBERS.get(record.user_id)?.username || null,
    reward_kind: record.reward_kind,
    amount: fromMinorUnits(record.amount_minor),
    currency: record.currency,
    reason: record.reason,
    reference: record.reference,
    given_by: record.given_by,
    source: "wallet_adjustment",
    source_id: record.record_id,
    status: "given",
    ...(record.scheduled_id !== undefined && record.pay_at !== undefined
      ? {
          scheduled_id: record.scheduled_id,
          pay_at: iso(record.pay_at),
          late: record.late === true,
        }
      : {}),
  };
}

/** A later payout not paid; a paid one is listed as its record. */
function payoutRow(
  payout: Payout & { status: Exclude<AdminV2RewardScheduleStatus, "paid"> },
): AdminV2RewardHistoryRow {
  return {
    given_at: null,
    user_id: payout.user_id,
    username: MEMBERS.get(payout.user_id)?.username || null,
    reward_kind: payout.reward_kind,
    amount: fromMinorUnits(payout.amount_minor),
    currency: payout.currency,
    reason: payout.reason,
    reference: payout.reference,
    given_by: payout.given_by,
    source: "scheduled_reward",
    source_id: payout.scheduled_id,
    status: payout.status,
    scheduled_id: payout.scheduled_id,
    pay_at: iso(payout.pay_at),
    ...(payout.not_given_code ? { not_given_code: payout.not_given_code } : {}),
    ...(payout.status === "cancelled" &&
    payout.cancelled_at !== undefined &&
    payout.cancelled_by !== undefined &&
    payout.cancel_reason !== undefined
      ? {
          cancelled_at: iso(payout.cancelled_at),
          cancelled_by: payout.cancelled_by,
          cancel_reason: payout.cancel_reason,
        }
      : {}),
  };
}

function isUnpaid(
  payout: Payout,
): payout is Payout & { status: Exclude<AdminV2RewardScheduleStatus, "paid"> } {
  return payout.status !== "paid";
}

function isHistoryStatus(
  value: string | null,
): value is AdminV2RewardHistoryStatus {
  return ADMIN_V2_REWARD_HISTORY_STATUSES.some((status) => status === value);
}

/** The row's time: `given_at`, else `pay_at`. */
function rowTime(row: AdminV2RewardHistoryRow): number {
  return Date.parse(row.given_at ?? row.pay_at ?? "") || 0;
}

/** GET /admin/rewards, `status` defaulting to `given` as on the API. */
function listHistory(
  searchParams: URLSearchParams,
  state: MockState | null,
  path: string,
): MockApiResult {
  const status = searchParams.get("status") ?? "given";
  if (!isHistoryStatus(status)) {
    return apiError(400, ADMIN_V2_REWARD_STATUS_MESSAGE, path);
  }
  const page = Math.max(1, Number(searchParams.get("page")) || 1);
  const limit = Math.min(
    MAX_LIMIT,
    Math.max(1, Number(searchParams.get("limit")) || DEFAULT_LIMIT),
  );
  settleDuePayouts(Date.now());
  const user = searchParams.get("user")?.toLowerCase();
  const kind = searchParams.get("kind");
  const every: AdminV2RewardHistoryRow[] =
    state === "empty"
      ? []
      : [...records.map(recordRow), ...payouts.filter(isUnpaid).map(payoutRow)];
  const rows = every.filter(
    (row) =>
      (status === "all" || row.status === status) &&
      (!user || row.user_id === user) &&
      (!kind || row.reward_kind === kind),
  );
  const byId = (a: AdminV2RewardHistoryRow, b: AdminV2RewardHistoryRow) =>
    a.source_id < b.source_id ? -1 : a.source_id > b.source_id ? 1 : 0;
  // The next payout first, ties by id ascending; else newest first, ties by
  // id descending, as today's list (`_id: -1`).
  rows.sort((a, b) =>
    status === "scheduled"
      ? rowTime(a) - rowTime(b) || byId(a, b)
      : rowTime(b) - rowTime(a) || byId(b, a),
  );
  const answer: AdminV2RewardHistoryResponse = {
    data: rows.slice((page - 1) * limit, page * limit),
    meta: {
      total: rows.length,
      page,
      limit,
      totalPages: Math.ceil(rows.length / limit),
    },
  };
  return ok(answer);
}

/* ---------- POST /admin/rewards/scheduled/:id/cancel ---------- */

function cancelPayout(
  scheduledId: string,
  body: unknown,
  state: MockState | null,
  path: string,
): MockApiResult {
  const now = Date.now();
  if (state === "refused") {
    return apiError(403, ADMIN_V2_REWARD_HQ_ONLY_MESSAGE, path);
  }
  if (!OBJECT_ID_HEX.test(scheduledId)) {
    return apiError(400, ADMIN_V2_REWARD_BAD_SCHEDULED_ID_MESSAGE, path);
  }
  const extra = isRecord(body)
    ? Object.keys(body).find((name) => name !== "reason")
    : undefined;
  if (extra !== undefined) {
    return apiError(400, `property ${extra} should not exist`, path);
  }
  const raw = isRecord(body) ? body.reason : undefined;
  const reason = typeof raw === "string" ? raw.trim() : "";
  if (!reason || reason.length > ADMIN_V2_REWARD_CANCEL_REASON_MAX_LENGTH) {
    return apiError(400, ADMIN_V2_REWARD_CANCEL_REASON_MESSAGE, path);
  }
  // A payout whose time has come is settled first: a cancel racing the
  // payout ends as exactly one of the two.
  settleDuePayouts(now);
  const payout = payouts.find(
    (item) => item.scheduled_id === scheduledId.toLowerCase(),
  );
  if (!payout) {
    return apiError(404, ADMIN_V2_REWARD_SCHEDULED_NOT_FOUND_MESSAGE, path);
  }
  if (payout.status === "paid") {
    return apiError(
      409,
      ADMIN_V2_REWARD_ALREADY_PAID_MESSAGE,
      path,
      "REWARD_ALREADY_PAID",
    );
  }
  if (payout.status !== "scheduled") {
    return apiError(
      409,
      ADMIN_V2_REWARD_NOT_SCHEDULED_MESSAGE,
      path,
      "REWARD_NOT_SCHEDULED",
    );
  }
  const cancelled = Object.assign(payout, {
    status: "cancelled" as const,
    cancelled_at: now,
    cancelled_by: MOCK_ADMIN,
    cancel_reason: reason,
  });
  return ok(payoutRow(cancelled));
}

/* ---------- Routing ---------- */

/** The mock key of a route this module owns, or null for every other route. */
function routeKey(input: MockApiInput): RouteKey | null {
  const method = input.method.toUpperCase();
  const [root, section, part, id, action] = input.path;
  if (root !== "admin" || section !== "rewards") return null;
  if (method === "POST" && input.path.length === 3 && part === "give") {
    return "reward-give";
  }
  if (
    method === "POST" &&
    input.path.length === 5 &&
    part === "scheduled" &&
    id &&
    action === "cancel"
  ) {
    return "reward-cancel";
  }
  if (method === "GET" && input.path.length === 2) return "rewards-history";
  return null;
}

/**
 * The API's guards, or the words of the 403 they answer. The list is a viewer
 * read. The writes are the single give's `@Roles('superadmin')` with
 * `@MoneyApproval()` (`roles.guard.ts`): with WITHDRAW_APPROVAL_ACCOUNTANT_ONLY
 * unset a Super Admin or the built-in Accountant; with it at `1`
 * (`accountant-only`) only a holder of withdraw:approve, everyone else
 * refused with the money-approval words.
 */
function refusal(
  key: RouteKey,
  role: string,
  state: MockState | null,
): string | null {
  if (key === "rewards-history") {
    return meetsApiRoleFloor(role, "viewer")
      ? null
      : ADMIN_V2_REWARD_FORBIDDEN_MESSAGE;
  }
  if (state === "accountant-only") {
    return roleCan(role, "withdraw:approve")
      ? null
      : ADMIN_V2_REWARD_MONEY_APPROVAL_MESSAGE;
  }
  return meetsApiRoleFloor(role, "superadmin") || role === "accountant"
    ? null
    : ADMIN_V2_REWARD_FORBIDDEN_MESSAGE;
}

/**
 * Answers the routes this module owns, or returns null so the next module
 * (and then today's handlers in mockApiCore) answers. Synchronous, like the
 * other hooks; `handleMockApiRequest` calls it after its own write check.
 */
export function tryMockAdminV2RewardsRequest(
  input: MockApiInput,
): MockApiResult | null {
  const key = routeKey(input);
  if (!key) return null;
  const path = apiPath(input);
  const state = stateFor(key);
  const refused = refusal(key, input.role ?? "viewer", state);
  if (refused !== null) return apiError(403, refused, path);
  if (state === "error") return apiError(500, INTERNAL_MESSAGE, path);
  if (key === "reward-give") return giveList(input.body, state, path);
  if (key === "reward-cancel") {
    return cancelPayout(input.path[3] ?? "", input.body, state, path);
  }
  if (state === "refused") {
    return apiError(403, ADMIN_V2_REWARD_FORBIDDEN_MESSAGE, path);
  }
  return listHistory(input.searchParams, state, path);
}
