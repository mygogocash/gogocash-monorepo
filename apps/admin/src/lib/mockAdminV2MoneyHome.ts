/**
 * Admin redesign v2, Phase 4 mock (#4378), slices 1 and 2: answers the Money
 * list reads and the dashboard insights read typed in
 * `packages/contracts/src/admin-v2-money-home.ts`, so the Money and Home
 * pages build against the mock while the API adds the filters (#4195).
 * Fixture-only; `/api/backend` (real API) never reaches this module.
 *
 * Owned here (success answers come from this file's fixtures):
 *   GET /admin/money-operations/mycashback/stranded  key stranded-accounts
 *   GET /admin/referral-unpaid                       key referral-unpaid
 *   GET /admin/transactions                          key transactions
 *   GET /admin/dashboard/insights                    key dashboard-insights
 *   GET /admin/dashboard/numbers                     key dashboard-numbers
 * The dashboard numbers (#5708, the WebMCP tool `get_dashboard_numbers`)
 * are this file's insights answer for the same range and market, cut down
 * by the contract's `adminV2DashboardNumbers`, as the API's route does; a
 * range that is not exactly a preset is its 400. Its `empty` and
 * `no-bank-details` states come through that insights answer.
 * Transactions also carry the admin's flag note and find a whole User ID
 * (#4195 BE-31b), and say who set each flag (#5305, `flag_source` on a
 * flagged row only; the seed holds no note the flag has moved past, which
 * the API leaves off the row). The payout ledger's state filter (BE-30b) is
 * answered by mockAdminFeatures.ts, which owns that list.
 * Not owned: a transaction's detail, export and flag routes. They still answer
 * from mockAdminFeatures.ts, whose fixture ids differ from the ids here; the
 * flag route's refusal of a system flag (#5305, off by default) is not
 * modelled there. The
 * classic dashboard's mock path `dashboard/insights` (no `admin/`) still
 * answers from mockApiCore.ts.
 *
 * Fixture switch: NEXT_PUBLIC_ADMIN_V2_MOCK, read on every request. A comma
 * list of <key>:<state>, where state is
 *   empty    the success shape with nothing in it (no rows, zero totals; for
 *            dashboard insights, no conversion in the blocks this file
 *            computes);
 *   error    500, the API's envelope with "Internal server error"
 *            (the drawn "Could not load");
 *   refused  403, the API's envelope with the route's own words: head office
 *            only (stranded accounts), outside your markets (unpaid
 *            bonuses, dashboard insights and numbers), no permission
 *            (transactions);
 *   no-share dashboard insights only: the success answer with no
 *            `memberCashback` or `gogocashShare` on any period line even
 *            for `include=share`, as the API answers when it cannot work
 *            GoGoCash's share out (#4366), so the "Not available yet"
 *            state can be seen. Other keys answer success.
 *   no-bank-details  dashboard insights only: the success answer with
 *            `awaitingPayoutDetailsByCurrency: null`, as the API answers
 *            when its read of the requests waiting on member bank details
 *            fails or runs out of time (#4965). Other keys answer success.
 * "*" applies to every key; an exact key wins over "*". Unknown keys and
 * states are ignored. Example:
 *   NEXT_PUBLIC_ADMIN_V2_MOCK="transactions:empty,referral-unpaid:error" npm run dev
 * Unset: every route answers success. Tests set it with vi.stubEnv.
 *
 * Errors use the API's envelope (`SanitisedExceptionFilter`): `statusCode`,
 * one `message` string, `timestamp` and `path` (the request path with each
 * query value redacted), and no `error` key.
 *
 * Roles, as the API: stranded accounts need approver, or a custom role that
 * holds withdraw:approve (the built-in Accountant ranks as viewer and is
 * refused). The other routes are viewer reads that refuse a custom role.
 *
 * Money: stranded THB is exact decimal text, added as integers; unpaid
 * amounts are whole satang divided by 100 once per total (`owedTotal` and
 * each `byReason` share); transaction amounts are stored values, passed
 * through uncut; dashboard money cuts each conversion to whole satang or
 * cents and adds integers, and GoGoCash's share on a period line (#4366,
 * only for `include=share`) is the commission less the member cashback in
 * whole satang or cents, the
 * cashback priced at a 30% fee unless a conversion names what its wallet
 * shows, and 0 for a conversion no member's wallet holds. No other
 * arithmetic touches money.
 *
 * Not modelled: the pipe refuses unknown and repeated query keys; the mock
 * ignores both. The typed client sends neither. The dashboard reads as head
 * office: a country admin's 403 (a market outside its countries) is the
 * refused state.
 */
import {
  ADMIN_V2_DASHBOARD_DEFAULT_RANGE,
  ADMIN_V2_DASHBOARD_INCLUDE_MESSAGE,
  ADMIN_V2_DASHBOARD_INCLUDE_SHARE,
  ADMIN_V2_DASHBOARD_MARKET_MESSAGE,
  ADMIN_V2_DASHBOARD_NUMBERS_RANGE_MESSAGE,
  ADMIN_V2_DASHBOARD_RANGE_PRESETS,
  ADMIN_V2_DASHBOARD_TOP_OFFERS_LIMIT,
  ADMIN_V2_DASHBOARD_UNKNOWN_CURRENCY,
  ADMIN_V2_DASHBOARD_UNSENT_WITHDRAW_STATUSES,
  ADMIN_V2_MONEY_OPERATIONS_HQ_ONLY_MESSAGE,
  ADMIN_V2_OUT_OF_SCOPE_MESSAGE,
  ADMIN_V2_REFERRAL_UNPAID_DEFAULT_LIMIT,
  ADMIN_V2_REFERRAL_UNPAID_MAX_LIMIT,
  ADMIN_V2_REFERRAL_UNPAID_REASON_MESSAGE,
  ADMIN_V2_REFERRAL_UNPAID_REASONS,
  ADMIN_V2_STRANDED_LIST_LIMIT,
  ADMIN_V2_STRANDED_SEARCH_MAX_LENGTH,
  ADMIN_V2_STRANDED_SEARCH_TOO_LONG_MESSAGE,
  ADMIN_V2_TRANSACTION_FLAGGED_MESSAGE,
  ADMIN_V2_TRANSACTION_RANGE_MESSAGE,
  ADMIN_V2_TRANSACTION_RANGES,
  ADMIN_V2_TRANSACTION_TYPE_MESSAGE,
  ADMIN_V2_TRANSACTION_TYPES,
  ADMIN_V2_TRANSACTIONS_DEFAULT_LIMIT,
  ADMIN_V2_TRANSACTIONS_MAX_LIMIT,
  adminV2DashboardNumbers,
  cutMoneyToMinor,
  nextBangkokMidnight,
  parseIso2,
  type AdminV2AwaitingPayoutDetailsMoney,
  type AdminV2DashboardCurrencyMoney,
  type AdminV2DashboardInsightsMoney,
  type AdminV2DashboardNetwork,
  type AdminV2DashboardPeriodMoney,
  type AdminV2DashboardRangePreset,
  type AdminV2DashboardTopOffer,
  type AdminV2MoneyHomeErrorBody,
  type AdminV2ReferralUnpaidMeta,
  type AdminV2ReferralUnpaidReason,
  type AdminV2ReferralUnpaidResponse,
  type AdminV2ReferralUnpaidRow,
  type AdminV2StrandedAccount,
  type AdminV2StrandedAccountsResponse,
  type AdminV2TransactionRange,
  type AdminV2TransactionRow,
  type AdminV2TransactionsResponse,
  type AdminV2TransactionType,
} from "@gogocash/contracts";
import { buildDashboardInsights } from "@/lib/dashboardInsightsBuilder";
import { roleCan } from "@/lib/rbac/roleStore";
import { meetsApiRoleFloor } from "@/lib/rbac/roles";
import type { DashboardInsightsResponse } from "@/types/api";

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

type MockState = "empty" | "error" | "refused" | "no-share" | "no-bank-details";
type RouteKey =
  | "stranded-accounts"
  | "referral-unpaid"
  | "transactions"
  | "dashboard-insights"
  | "dashboard-numbers";

const MOCK_STATES: readonly MockState[] = [
  "empty",
  "error",
  "refused",
  "no-share",
  "no-bank-details",
];
const FORBIDDEN_MESSAGE =
  "You don't have permission for this action. Ask an administrator if you need access.";
const INTERNAL_MESSAGE = "Internal server error";
const DAY_MS = 86_400_000;
/** validator's isNumeric with its default options: what IsNumberString reads. */
const NUMBER_STRING = /^[+-]?([0-9]*[.])?[0-9]+$/;
const OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;
/** Plain decimal text, as the API's exact-decimal helper reads it. */
const DECIMAL_TEXT = /^(-)?(\d+)(?:\.(\d+))?$/;
/** The dashboard's presets (`dashboard-range.ts`): whole Bangkok days, today included. */
const RANGE_DAYS: Record<AdminV2TransactionRange, number> = {
  "7d": 7,
  "30d": 30,
  "90d": 90,
};
/** The words each route refuses with in the `refused` state. */
const REFUSED_MESSAGE: Record<RouteKey, string> = {
  "stranded-accounts": ADMIN_V2_MONEY_OPERATIONS_HQ_ONLY_MESSAGE,
  "referral-unpaid": ADMIN_V2_OUT_OF_SCOPE_MESSAGE,
  transactions: FORBIDDEN_MESSAGE,
  "dashboard-insights": ADMIN_V2_OUT_OF_SCOPE_MESSAGE,
  "dashboard-numbers": ADMIN_V2_OUT_OF_SCOPE_MESSAGE,
};

/* ---------- Fixtures ---------- */

/** A stranded account as stored: the full phone and email stay in here. */
type StrandedSeed = {
  account_id: string;
  buyer_id: string | null;
  phone_number: string;
  email: string;
  /** THB as the API's exact-decimal helper writes it. */
  balance_thb: string;
};

/** By account id, as the API sorts them. Read only. */
const STRANDED: readonly StrandedSeed[] = [
  {
    account_id: "665f0c0ffee0000000000a01",
    buyer_id: "4410023187",
    phone_number: "0812345678",
    email: "somsak.k@example.com",
    balance_thb: "1250.5",
  },
  {
    account_id: "665f0c0ffee0000000000a02",
    buyer_id: "4410023902",
    phone_number: "+66861112222",
    email: "Nok.P@Example.com",
    balance_thb: "89.99",
  },
  {
    account_id: "665f0c0ffee0000000000a03",
    buyer_id: null,
    phone_number: "",
    email: "",
    balance_thb: "3.125",
  },
  {
    account_id: "665f0c0ffee0000000000a04",
    buyer_id: "4410024410",
    phone_number: "0899990000",
    email: "ploy.c@example.co.th",
    balance_thb: "0.375",
  },
  {
    account_id: "665f0c0ffee0000000000a05",
    buyer_id: "4410025512",
    phone_number: "0823456789",
    email: "krit.s@example.com",
    balance_thb: "512",
  },
];

/** An owed bonus as the list reads it, with what the API values it at. */
type UnpaidSeed = Omit<AdminV2ReferralUnpaidRow, "owed"> & {
  /** Whole satang; null when the bonus cannot be valued. */
  owed_satang: number | null;
};

/** In stored order; the answer sorts them as the API does. Read only. */
const UNPAID: readonly UnpaidSeed[] = [
  {
    _id: "665f0c0ffee0000000000b01",
    conversion_id: 700101,
    inviter: { _id: "665f0c0ffee0000000000001", username: "arun.w" },
    friend: { _id: "665f0c0ffee0000000000002", username: "nok.p" },
    friend_cashback: 120.45,
    owed_satang: 1806,
    reason: "gave_up",
  },
  {
    _id: "665f0c0ffee0000000000b02",
    conversion_id: 700102,
    inviter: { _id: "665f0c0ffee0000000000003", username: "krit.s" },
    friend: { _id: "665f0c0ffee0000000000004", username: "mint.t" },
    friend_cashback: 6.6,
    owed_satang: 99,
    reason: "rounded_away",
  },
  {
    _id: "665f0c0ffee0000000000b03",
    conversion_id: 700103,
    inviter: { _id: "665f0c0ffee0000000000001", username: "arun.w" },
    friend: { _id: "665f0c0ffee0000000000005", username: "ploy.c" },
    friend_cashback: 2,
    owed_satang: 30,
    reason: "rounded_away",
  },
  {
    _id: "665f0c0ffee0000000000b04",
    conversion_id: 700104,
    inviter: { _id: "665f0c0ffee0000000000006", username: "beam.j" },
    friend: { _id: "665f0c0ffee0000000000007", username: "fah.s" },
    friend_cashback: 80.1,
    owed_satang: 1201,
    reason: "stuck",
  },
  {
    _id: "665f0c0ffee0000000000b05",
    inviter: { _id: "", username: "" },
    friend: { _id: "665f0c0ffee0000000000008", username: "tor.n" },
    friend_cashback: 0.67,
    owed_satang: 10,
    reason: "rounded_away",
  },
  {
    _id: "665f0c0ffee0000000000b06",
    conversion_id: 700106,
    inviter: { _id: "665f0c0ffee0000000000003", username: "krit.s" },
    friend: { _id: "665f0c0ffee0000000000009", username: "pim.r" },
    friend_cashback: null,
    owed_satang: null,
    reason: "gave_up",
  },
];

/** A transaction as stored, with the text the search reads. */
type TransactionSeed = Omit<AdminV2TransactionRow, "status"> & {
  /** As stored; a conversion's row shows it canonically. */
  stored_status: string;
  /**
   * Never sent: a conversion's shop name and aff_sub1, a withdrawal's account
   * name and bank name.
   */
  search_fields: readonly string[];
};

/** Dated back from now, so each range chip keeps a different count. */
function seedTransactions(): TransactionSeed[] {
  const now = Date.now();
  const at = (days: number) => new Date(now - days * DAY_MS).toISOString();
  return [
    {
      _id: "665f0c0ffee0000000000c01",
      type: "conversion",
      user_id: "665f0c0ffee0000000000001",
      amount: 64.52,
      currency: "THB",
      stored_status: "approved",
      date: at(1),
      offer_name: "Shopee TH",
      flagged: false,
      search_fields: ["Shopee TH", "665f0c0ffee0000000000001"],
    },
    {
      _id: "665f0c0ffee0000000000c02",
      type: "conversion",
      user_id: "665f0c0ffee0000000000002",
      amount: 12.345,
      currency: "THB",
      stored_status: "pending",
      date: at(3),
      offer_name: "Lazada TH",
      flagged: true,
      // #5305: the system holds it (missing_merchant_id); an admin noted it.
      flag_source: "system",
      admin_flag_reason: "Partner says this order was cancelled",
      search_fields: ["Lazada TH", "665f0c0ffee0000000000002"],
    },
    {
      _id: "665f0c0ffee0000000000d01",
      type: "withdrawal",
      user_id: "665f0c0ffee0000000000003",
      amount: 500,
      currency: "THB",
      stored_status: "pending",
      date: at(5),
      flagged: false,
      search_fields: ["Krit Sombat", "Kasikorn Bank"],
    },
    {
      _id: "665f0c0ffee0000000000c03",
      type: "conversion",
      user_id: "665f0c0ffee0000000000004",
      amount: 3.2,
      currency: "USD",
      stored_status: "rejected",
      date: at(12),
      offer_name: "Agoda",
      flagged: false,
      search_fields: ["Agoda", "665f0c0ffee0000000000004"],
    },
    {
      _id: "665f0c0ffee0000000000d02",
      type: "withdrawal",
      user_id: "665f0c0ffee0000000000005",
      amount: 250.75,
      currency: "THB",
      stored_status: "rejected",
      date: at(20),
      flagged: true,
      // #5305: an admin's own flag.
      flag_source: "admin",
      admin_flag_reason: "Bank name does not match the account",
      rejection_code: "payout_details_expired",
      search_fields: ["Ploy Chai", "SCB"],
    },
    {
      _id: "665f0c0ffee0000000000c04",
      type: "conversion",
      user_id: "665f0c0ffee0000000000001",
      amount: 40,
      currency: "THB",
      stored_status: "approved",
      date: at(45),
      offer_name: "Shopee TH",
      flagged: false,
      // A cleared flag keeps the note it was cleared with.
      admin_flag_reason: "Checked with Shopee: genuine",
      search_fields: ["Shopee TH", "665f0c0ffee0000000000001"],
    },
    {
      _id: "665f0c0ffee0000000000d03",
      type: "withdrawal",
      user_id: "665f0c0ffee0000000000006",
      amount: 1000,
      currency: "THB",
      stored_status: "paid",
      date: at(60),
      flagged: false,
      search_fields: ["Beam Jaidee", "Kasikorn Bank"],
    },
    {
      _id: "665f0c0ffee0000000000c05",
      type: "conversion",
      user_id: "665f0c0ffee0000000000007",
      amount: 8.8,
      currency: "THB",
      stored_status: "paid",
      date: at(100),
      offer_name: "Grab",
      flagged: true,
      // #5305: the system holds it, with no admin note.
      flag_source: "system",
      search_fields: ["Grab", "665f0c0ffee0000000000007"],
    },
    {
      _id: "665f0c0ffee0000000000d04",
      type: "withdrawal",
      user_id: "665f0c0ffee0000000000008",
      amount: 30,
      currency: "USD",
      stored_status: "approved",
      date: at(200),
      flagged: false,
      search_fields: ["Tor Nakorn", "Wise"],
    },
  ];
}

// Rebuilt at load and by `__resetMockAdminV2MoneyHomeForTest`, so the dates
// stay relative to now.
let transactions = seedTransactions();

export function __resetMockAdminV2MoneyHomeForTest(): void {
  transactions = seedTransactions();
}

/* ---------- Answers and errors ---------- */

function ok(body: unknown): MockApiResult {
  return { status: 200, body };
}

/**
 * The one builder for every error: the API's envelope (`SanitisedExceptionFilter`).
 * A list of validation messages is joined with ", " as the filter joins them.
 */
function apiError(
  status: number,
  message: string | string[],
  path: string,
): MockApiResult {
  const body: AdminV2MoneyHomeErrorBody = {
    statusCode: status,
    message: Array.isArray(message) ? message.join(", ") : message,
    timestamp: new Date().toISOString(),
    path,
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

/** `page` then `limit`, as the pipe reads them (IsNumberString). */
function pagingMessages(searchParams: URLSearchParams): string[] {
  const messages: string[] = [];
  for (const name of ["page", "limit"] as const) {
    const value = searchParams.get(name);
    if (value !== null && !NUMBER_STRING.test(value)) {
      messages.push(`${name} must be a number string`);
    }
  }
  return messages;
}

/** `Math.max(1, Number(page) || 1)`, as both services read it. */
function pageOf(searchParams: URLSearchParams): number {
  return Math.max(1, Number(searchParams.get("page")) || 1);
}

/** `Math.min(max, Math.max(1, Number(limit) || fallback))`, as both services read it. */
function limitOf(
  searchParams: URLSearchParams,
  fallback: number,
  max: number,
): number {
  return Math.min(
    max,
    Math.max(1, Number(searchParams.get("limit")) || fallback),
  );
}

/* ---------- BE-29: stranded accounts ---------- */

/** The API's `maskTail`: "***" and the last 4 characters, or "(none)". */
function maskTail(value: string): string {
  const raw = value.trim();
  return raw.length === 0 ? "(none)" : `***${raw.slice(-4)}`;
}

/** The API's `maskEmail`: the first character, "***@" and the domain, or "(none)". */
function maskEmail(email: string): string {
  if (!email.includes("@")) return "(none)";
  const [local, domain] = email.split("@");
  return `${local.slice(0, 1)}***@${domain}`;
}

/** Only the digits, a leading "+66" read as "0": how a search and a stored phone compare. */
function phoneDigits(raw: string): string {
  const text = raw.trim();
  const digits = text.replace(/\D/g, "");
  return text.startsWith("+66") ? `0${digits.slice(2)}` : digits;
}

/** The contract's exact match on id, email, buyer id or phone; never part of one. */
function strandedMatches(account: StrandedSeed, q: string): boolean {
  if (OBJECT_ID_HEX.test(q)) {
    return account.account_id.toLowerCase() === q.toLowerCase();
  }
  if (q.includes("@")) return account.email.toLowerCase() === q.toLowerCase();
  if (account.buyer_id !== null && account.buyer_id === q) return true;
  const digits = phoneDigits(q);
  return digits !== "" && phoneDigits(account.phone_number) === digits;
}

/** An exact sum of decimal texts, written as the API's `sumDecimals` writes it. */
function sumDecimalText(values: readonly string[]): string {
  const parsed = values.map((value) => {
    const match = DECIMAL_TEXT.exec(value);
    if (!match) throw new Error(`Not decimal text: ${value}`);
    const [, sign, units, fraction = ""] = match;
    const scaled = BigInt(`${units}${fraction}`);
    return { scaled: sign ? -scaled : scaled, scale: fraction.length };
  });
  const scale = parsed.reduce((max, value) => Math.max(max, value.scale), 0);
  let total = BigInt(0);
  for (const value of parsed) {
    total += value.scaled * BigInt(10) ** BigInt(scale - value.scale);
  }
  const negative = total < BigInt(0);
  const digits = (negative ? -total : total)
    .toString()
    .padStart(scale + 1, "0");
  const whole = scale === 0 ? digits : digits.slice(0, -scale);
  const decimals = (scale === 0 ? "" : digits.slice(-scale)).replace(/0+$/, "");
  const body = decimals ? `${whole}.${decimals}` : whole;
  return negative && body !== "0" ? `-${body}` : body;
}

function strandedRow(account: StrandedSeed): AdminV2StrandedAccount {
  return {
    account_id: account.account_id,
    buyer_id: account.buyer_id,
    phone: maskTail(account.phone_number),
    email: maskEmail(account.email),
    balance_thb: account.balance_thb,
  };
}

/** GET /admin/money-operations/mycashback/stranded, with the NEW search and its echo. */
function listStranded(
  searchParams: URLSearchParams,
  state: MockState | null,
  path: string,
): MockApiResult {
  const raw = searchParams.get("q");
  // The pipe's MaxLength counts characters before the service trims.
  if (raw !== null && [...raw].length > ADMIN_V2_STRANDED_SEARCH_MAX_LENGTH) {
    return apiError(400, ADMIN_V2_STRANDED_SEARCH_TOO_LONG_MESSAGE, path);
  }
  const q = (raw ?? "").trim();
  const matches: readonly StrandedSeed[] =
    state === "empty"
      ? []
      : STRANDED.filter((account) => !q || strandedMatches(account, q));
  const body: AdminV2StrandedAccountsResponse = {
    rows: matches.slice(0, ADMIN_V2_STRANDED_LIST_LIMIT).map(strandedRow),
    total: matches.length,
    truncated: matches.length > ADMIN_V2_STRANDED_LIST_LIMIT,
    total_thb: sumDecimalText(matches.map((account) => account.balance_thb)),
    q: q || null,
  };
  return ok(body);
}

/* ---------- BE-30: unpaid bonuses ---------- */

function isUnpaidReason(
  value: string | null,
): value is AdminV2ReferralUnpaidReason {
  return ADMIN_V2_REFERRAL_UNPAID_REASONS.some((reason) => reason === value);
}

/** The API's row: `conversion_id` only when the purchase has one. */
function unpaidRow(seed: UnpaidSeed): AdminV2ReferralUnpaidRow {
  return {
    _id: seed._id,
    ...(seed.conversion_id === undefined
      ? {}
      : { conversion_id: seed.conversion_id }),
    inviter: { ...seed.inviter },
    friend: { ...seed.friend },
    friend_cashback: seed.friend_cashback,
    owed: seed.owed_satang === null ? null : seed.owed_satang / 100,
    reason: seed.reason,
  };
}

/** GET /admin/referral-unpaid, with the reason filter. */
function listUnpaid(
  searchParams: URLSearchParams,
  state: MockState | null,
  path: string,
): MockApiResult {
  const messages: string[] = [];
  const reason = searchParams.get("reason");
  if (reason !== null && !isUnpaidReason(reason)) {
    messages.push(ADMIN_V2_REFERRAL_UNPAID_REASON_MESSAGE);
  }
  messages.push(...pagingMessages(searchParams));
  if (messages.length > 0) return apiError(400, messages, path);
  const page = pageOf(searchParams);
  const limit = limitOf(
    searchParams,
    ADMIN_V2_REFERRAL_UNPAID_DEFAULT_LIMIT,
    ADMIN_V2_REFERRAL_UNPAID_MAX_LIMIT,
  );
  // Largest first, an unvalued bonus as 0; the sort is stable, as the API's.
  const owed: UnpaidSeed[] =
    state === "empty"
      ? []
      : [...UNPAID].sort((a, b) => (b.owed_satang ?? 0) - (a.owed_satang ?? 0));
  const listed = isUnpaidReason(reason)
    ? owed.filter((seed) => seed.reason === reason)
    : owed;
  // Every reason, whatever `reason` asks for: whole satang added, then
  // divided by 100 once, as owedTotal does.
  const byReason: AdminV2ReferralUnpaidMeta["byReason"] = {};
  const satangByReason = new Map<
    AdminV2ReferralUnpaidReason,
    { satang: number; count: number }
  >();
  for (const seed of owed) {
    const at = satangByReason.get(seed.reason) ?? { satang: 0, count: 0 };
    at.satang += seed.owed_satang ?? 0;
    at.count += 1;
    satangByReason.set(seed.reason, at);
  }
  for (const [shareReason, at] of satangByReason) {
    byReason[shareReason] = { owed: at.satang / 100, count: at.count };
  }
  const owedSatang = listed.reduce(
    (sum, seed) => sum + (seed.owed_satang ?? 0),
    0,
  );
  const start = (page - 1) * limit;
  const body: AdminV2ReferralUnpaidResponse = {
    data: listed.slice(start, start + limit).map(unpaidRow),
    meta: {
      total: listed.length,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(listed.length / limit)),
      owedTotal: owedSatang / 100,
      byReason,
    },
  };
  return ok(body);
}

/* ---------- BE-31: transactions ---------- */

function isTransactionType(
  value: string | null,
): value is AdminV2TransactionType {
  return ADMIN_V2_TRANSACTION_TYPES.some((type) => type === value);
}

function isTransactionRange(
  value: string | null,
): value is AdminV2TransactionRange {
  return ADMIN_V2_TRANSACTION_RANGES.some((range) => range === value);
}

/** `canonicalConversionStatus`: trimmed, lower case, `paid` read as `approved`. */
function canonicalStatus(value: string): string {
  const text = value.trim().toLowerCase();
  return text === "paid" ? "approved" : text;
}

/** The service's status rule: exact, except that approved or paid finds both on conversions. */
function statusMatches(seed: TransactionSeed, status: string): boolean {
  if (seed.type === "conversion" && canonicalStatus(status) === "approved") {
    return canonicalStatus(seed.stored_status) === "approved";
  }
  return seed.stored_status === status;
}

/**
 * The service's search: part of the text, case ignored, in the fields it
 * reads per type; or (#4195 BE-31b) a whole User ID, trimmed and case
 * ignored, which finds the member's rows of either type exactly.
 */
function searchMatches(seed: TransactionSeed, search: string): boolean {
  const needle = search.toLowerCase();
  const memberId = search.trim().toLowerCase();
  if (OBJECT_ID_HEX.test(memberId) && seed.user_id === memberId) return true;
  return seed.search_fields.some((field) =>
    field.toLowerCase().includes(needle),
  );
}

/** The API's `mapConversion` or `mapWithdrawal` row. */
function transactionRow(seed: TransactionSeed): AdminV2TransactionRow {
  return {
    _id: seed._id,
    type: seed.type,
    user_id: seed.user_id,
    amount: seed.amount,
    currency: seed.currency,
    status:
      seed.type === "conversion"
        ? canonicalStatus(seed.stored_status)
        : seed.stored_status,
    date: seed.date,
    ...(seed.offer_name === undefined ? {} : { offer_name: seed.offer_name }),
    flagged: seed.flagged,
    // #5305: who set the flag, on a flagged row only.
    ...(seed.flagged && seed.flag_source !== undefined
      ? { flag_source: seed.flag_source }
      : {}),
    // #4195 BE-31b: the admin's note, only on a row that has one.
    ...(seed.admin_flag_reason === undefined
      ? {}
      : { admin_flag_reason: seed.admin_flag_reason }),
    ...(seed.rejection_code === undefined
      ? {}
      : { rejection_code: seed.rejection_code }),
  };
}

/** GET /admin/transactions, with the NEW range and flagged filters. */
function listTransactions(
  searchParams: URLSearchParams,
  state: MockState | null,
  path: string,
): MockApiResult {
  const messages = pagingMessages(searchParams);
  const type = searchParams.get("type");
  if (type !== null && !isTransactionType(type)) {
    messages.push(ADMIN_V2_TRANSACTION_TYPE_MESSAGE);
  }
  const range = searchParams.get("range");
  if (range !== null && !isTransactionRange(range)) {
    messages.push(ADMIN_V2_TRANSACTION_RANGE_MESSAGE);
  }
  const flagged = searchParams.get("flagged");
  if (flagged !== null && flagged !== "true") {
    messages.push(ADMIN_V2_TRANSACTION_FLAGGED_MESSAGE);
  }
  if (messages.length > 0) return apiError(400, messages, path);
  const page = pageOf(searchParams);
  const limit = limitOf(
    searchParams,
    ADMIN_V2_TRANSACTIONS_DEFAULT_LIMIT,
    ADMIN_V2_TRANSACTIONS_MAX_LIMIT,
  );
  const status = searchParams.get("status");
  const search = searchParams.get("search");
  const now = Date.now();
  const since = isTransactionRange(range)
    ? presetFrom(RANGE_DAYS[range], now)
    : null;
  const source: readonly TransactionSeed[] =
    state === "empty" ? [] : transactions;
  const rows = source
    .filter((seed) => type === null || seed.type === type)
    .filter((seed) => !status || statusMatches(seed, status))
    .filter((seed) => !search || searchMatches(seed, search))
    .filter((seed) => {
      if (since === null) return true;
      const at = Date.parse(seed.date);
      return at >= since && at <= now;
    })
    .filter((seed) => flagged === null || seed.flagged)
    .map(transactionRow)
    .sort((a, b) => Date.parse(b.date) - Date.parse(a.date));
  const start = (page - 1) * limit;
  const body: AdminV2TransactionsResponse = {
    data: rows.slice(start, start + limit),
    meta: {
      total: rows.length,
      page,
      limit,
      totalPages: Math.ceil(rows.length / limit),
    },
  };
  return ok(body);
}

/* ---------- BE-28 and BE-27: dashboard insights ---------- */

/** `DEFAULT_MARKET`: a conversion stored without a market counts as TH. */
const HOME_MARKET = "TH";
/**
 * `FINANCIAL_INCLUDED_STATUSES`: the statuses whose money counts, `yet to
 * consume` (a travel booking before its stay) included (#5456).
 */
const MONEY_STATUSES: readonly string[] = [
  "approved",
  "pending",
  "paid",
  "yet to consume",
];
/** `DashboardInsightsQueryDto`: two letters, or nothing. */
const MARKET_SHAPE = /^([A-Za-z]{2})?$/;
/** `dashboardRange`'s custom window. */
const CUSTOM_RANGE = /^custom:(\d{4}-\d{2}-\d{2}):(\d{4}-\d{2}-\d{2})$/;
/** The API's `networkName`; any other partner id names itself. */
const NETWORK_NAMES: Partial<Record<string, string>> = {
  involve: "Involve Asia",
  optimise: "Optimise",
  accesstrade: "AccessTrade",
};
/** A catalogue logo by partner and offer id (the API joins the offer). */
const OFFER_LOGOS: Partial<Record<string, string>> = {
  "involve:101": "/images/brand/brand-01.svg",
  "optimise:404": "/images/brand/brand-02.svg",
  "accesstrade:202": "/images/brand/brand-03.svg",
};

/** A conversion as the dashboard reads it: the fields its `$project` keeps. */
type DashboardConversionSeed = {
  _id: string;
  /** Days of 24 hours before now: its `datetime_conversion`. */
  days_ago: number;
  /** As stored (upper case); absent counts as TH. */
  market?: string;
  /** As stored; absent or null is the UNKNOWN line. */
  currency?: string | null;
  /** As stored. */
  conversion_status: string;
  sale_amount: number;
  payout: number;
  offer_id: number;
  offer_name: string;
  merchant_id: number;
  /** The partner as stored; absent reads as involve. */
  source?: string;
  provider_account?: string;
  network_account?: string;
  /** A quest reward written as a conversion: never commercial. */
  quest_synthetic_reward?: true;
  /**
   * BE-27 (#4366): what the member's wallet shows for it (the API's
   * `payoutNew`), when a Max cap, saved terms or a locked cashback set it.
   * Absent: the payout less `MOCK_WALLET_FEE_PERCENT`.
   */
  member_cashback?: number;
  /**
   * BE-27 (#4366): stored with no member (no `user_id`, no `aff_sub1` of
   * `user_id:<id>`), so no wallet holds it and it adds 0 cashback.
   */
  no_member?: true;
};

/**
 * TH, VN and PH conversions dated back from now. In the last 30 days: THB
 * (one padded " thb ", one legacy "PAID", one rejected, one quarantined),
 * USD from VN and PH (one held to a Max cap), and a guest's with no
 * currency, market or member; amounts with more than 2 decimals; two quest
 * rewards that never count. Read only.
 */
const DASHBOARD_CONVERSIONS: readonly DashboardConversionSeed[] = [
  {
    _id: "665f0c0ffee0000000000e01",
    days_ago: 1,
    market: "TH",
    currency: "THB",
    conversion_status: "approved",
    sale_amount: 1000,
    payout: 50.009,
    offer_id: 101,
    offer_name: "Shopee Thailand",
    merchant_id: 9101,
    source: "involve",
  },
  {
    _id: "665f0c0ffee0000000000e02",
    days_ago: 3,
    currency: " thb ",
    conversion_status: "pending",
    sale_amount: 250.559,
    payout: 12.346,
    offer_id: 101,
    offer_name: "Shopee TH",
    merchant_id: 9101,
    source: "Involve",
  },
  {
    _id: "665f0c0ffee0000000000e03",
    days_ago: 5,
    market: "TH",
    currency: "THB",
    conversion_status: "PAID",
    sale_amount: 0.1,
    payout: 0.1,
    offer_id: 202,
    offer_name: "Lazada TH",
    merchant_id: 9202,
    source: "AccessTrade",
    provider_account: "acc-th",
  },
  {
    _id: "665f0c0ffee0000000000e04",
    days_ago: 6,
    market: "TH",
    currency: "THB",
    conversion_status: "approved",
    sale_amount: 0.2,
    payout: 0.2,
    offer_id: 202,
    offer_name: "Lazada TH",
    merchant_id: 9202,
    source: "AccessTrade",
    provider_account: "acc-th",
  },
  {
    _id: "665f0c0ffee0000000000e05",
    days_ago: 8,
    market: "TH",
    currency: "THB",
    conversion_status: "rejected",
    sale_amount: 500,
    payout: 25,
    offer_id: 101,
    offer_name: "Shopee TH",
    merchant_id: 9101,
    source: "involve",
  },
  {
    _id: "665f0c0ffee0000000000e06",
    days_ago: 9,
    market: "TH",
    currency: "THB",
    conversion_status: "quarantined",
    sale_amount: 300,
    payout: 15,
    offer_id: 303,
    offer_name: "Grab",
    merchant_id: 9303,
  },
  {
    _id: "665f0c0ffee0000000000e07",
    days_ago: 2,
    market: "VN",
    currency: "USD",
    conversion_status: "approved",
    sale_amount: 40.019,
    payout: 2.019,
    offer_id: 404,
    offer_name: "Agoda",
    merchant_id: 9404,
    source: "optimise",
    provider_account: "opt-vn",
    // Held to Agoda's Max cap of 1.00 USD.
    member_cashback: 1,
  },
  {
    _id: "665f0c0ffee0000000000e08",
    days_ago: 4,
    market: "VN",
    currency: "USD",
    conversion_status: "pending",
    sale_amount: 10.5,
    payout: 0.019,
    offer_id: 404,
    offer_name: "Agoda",
    merchant_id: 9404,
    source: "optimise",
    provider_account: "opt-vn",
  },
  {
    _id: "665f0c0ffee0000000000e09",
    days_ago: 10,
    market: "VN",
    currency: "USD",
    conversion_status: "approved",
    sale_amount: 10.5,
    payout: 0.019,
    offer_id: 404,
    offer_name: "Agoda",
    merchant_id: 9404,
    source: "optimise",
    provider_account: "opt-vn",
  },
  {
    _id: "665f0c0ffee0000000000e10",
    days_ago: 11,
    market: "PH",
    currency: "USD",
    conversion_status: "approved",
    sale_amount: 20,
    payout: 1,
    offer_id: 505,
    offer_name: "Klook",
    merchant_id: 9505,
    network_account: "net-ph",
  },
  {
    _id: "665f0c0ffee0000000000e11",
    days_ago: 12,
    conversion_status: "approved",
    sale_amount: 75,
    payout: 3.5,
    offer_id: 101,
    offer_name: "Shopee TH",
    merchant_id: 9101,
    source: "involve",
    // A guest's order: all 3.50 is GoGoCash's.
    no_member: true,
  },
  {
    _id: "665f0c0ffee0000000000e12",
    days_ago: 12,
    market: "TH",
    currency: "THB",
    conversion_status: "rejected",
    sale_amount: 120,
    payout: 6,
    offer_id: 101,
    offer_name: "Shopee TH",
    merchant_id: 9101,
    source: "involve",
  },
  {
    _id: "665f0c0ffee0000000000e13",
    days_ago: 2,
    market: "TH",
    currency: "THB",
    conversion_status: "approved",
    sale_amount: 0,
    payout: 100,
    offer_id: 0,
    offer_name: "Quest bonus",
    merchant_id: 0,
    quest_synthetic_reward: true,
  },
  {
    _id: "665f0c0ffee0000000000e14",
    days_ago: 40,
    market: "TH",
    currency: "THB",
    conversion_status: "approved",
    sale_amount: 800,
    payout: 40,
    offer_id: 101,
    offer_name: "Shopee TH",
    merchant_id: 9101,
    source: "involve",
  },
  {
    _id: "665f0c0ffee0000000000e15",
    days_ago: 45,
    market: "VN",
    currency: "USD",
    conversion_status: "approved",
    sale_amount: 30,
    payout: 1.5,
    offer_id: 404,
    offer_name: "Agoda",
    merchant_id: 9404,
    source: "optimise",
    provider_account: "opt-vn",
  },
  {
    _id: "665f0c0ffee0000000000e16",
    days_ago: 50,
    market: "TH",
    currency: "THB",
    conversion_status: "rejected",
    sale_amount: 100,
    payout: 5,
    offer_id: 202,
    offer_name: "Lazada TH",
    merchant_id: 9202,
    source: "AccessTrade",
    provider_account: "acc-th",
  },
  {
    _id: "665f0c0ffee0000000000e17",
    days_ago: 75,
    market: "TH",
    currency: "THB",
    conversion_status: "approved",
    sale_amount: 600,
    payout: 30,
    offer_id: 606,
    offer_name: "Booking.com",
    merchant_id: 9606,
    source: "involve",
  },
  {
    _id: "665f0c0ffee0000000000e18",
    days_ago: 120,
    market: "TH",
    currency: "THB",
    conversion_status: "approved",
    sale_amount: 90,
    payout: 4.5,
    offer_id: 707,
    offer_name: "Traveloka",
    merchant_id: 9707,
    source: "involve",
  },
  {
    _id: "665f0c0ffee0000000000e19",
    days_ago: 130,
    market: "TH",
    currency: "THB",
    conversion_status: "approved",
    sale_amount: 70,
    payout: 3.5,
    offer_id: 808,
    offer_name: "Trip.com",
    merchant_id: 9808,
    source: "involve",
  },
  {
    _id: "665f0c0ffee0000000000e20",
    days_ago: 140,
    market: "TH",
    currency: "THB",
    conversion_status: "approved",
    sale_amount: 50,
    payout: 2.5,
    offer_id: 909,
    offer_name: "Watsons",
    merchant_id: 9909,
    source: "involve",
  },
  {
    _id: "665f0c0ffee0000000000e21",
    days_ago: 200,
    market: "VN",
    currency: "USD",
    conversion_status: "approved",
    sale_amount: 12,
    payout: 0.6,
    offer_id: 404,
    offer_name: "Agoda",
    merchant_id: 9404,
    source: "optimise",
    provider_account: "opt-vn",
  },
  {
    _id: "665f0c0ffee0000000000e22",
    days_ago: 2,
    market: "TH",
    currency: "THB",
    conversion_status: "approved",
    sale_amount: 0,
    payout: 200,
    offer_id: 0,
    offer_name: "reward_conversion_quest",
    merchant_id: 0,
    source: "involve",
  },
  {
    _id: "665f0c0ffee0000000000f10",
    days_ago: 7,
    market: "TH",
    currency: "THB",
    conversion_status: "approved",
    sale_amount: 25,
    payout: 1.5,
    offer_id: 710,
    offer_name: "Boundary Shop",
    merchant_id: 9710,
    source: "involve",
  },
  // #5540: in 30d's gap. At noon on 30/10 it is 18:00 on 30/09: after the
  // period before ends (noon on 30/09, the same minute 30 days back) and
  // before 30d starts (00:00 on 01/10), so it is in neither window. At 00:00
  // on 30/10 it is 06:00 on 30/09, in the gap as well.
  {
    _id: "665f0c0ffee0000000000f11",
    days_ago: 29.75,
    market: "TH",
    currency: "THB",
    conversion_status: "approved",
    sale_amount: 40,
    payout: 2.4,
    offer_id: 720,
    offer_name: "Gap Shop",
    merchant_id: 9720,
    source: "optimise",
    provider_account: "opt-th",
  },
  {
    _id: "665f0c0ffee0000000000f01",
    days_ago: 80,
    market: "TH",
    currency: "THB",
    conversion_status: "approved",
    sale_amount: 100,
    payout: 4.5,
    offer_id: 610,
    offer_name: "Involve Shop",
    merchant_id: 9610,
  },
  {
    _id: "665f0c0ffee0000000000f02",
    days_ago: 80,
    market: "TH",
    currency: "THB",
    conversion_status: "approved",
    sale_amount: 50,
    payout: 2.5,
    offer_id: 620,
    offer_name: "Blank Partner Shop",
    merchant_id: 9620,
    source: "",
  },
  {
    _id: "665f0c0ffee0000000000f03",
    days_ago: 80,
    market: "TH",
    currency: "THB",
    conversion_status: "approved",
    sale_amount: 20,
    payout: 1.25,
    offer_id: 630,
    offer_name: "Two Accounts Shop",
    merchant_id: 9630,
    source: "involve",
    provider_account: "prov-acc",
    network_account: "net-acc",
  },
  {
    _id: "665f0c0ffee0000000000f04",
    days_ago: 80,
    market: "TH",
    currency: "THB",
    conversion_status: "approved",
    sale_amount: 10,
    payout: 0.5,
    offer_id: 640,
    offer_name: "Smaller Id Name",
    merchant_id: 9640,
    source: "involve",
  },
  {
    _id: "665f0c0ffee0000000000f05",
    days_ago: 80,
    market: "TH",
    currency: "THB",
    conversion_status: "approved",
    sale_amount: 10,
    payout: 0.5,
    offer_id: 640,
    offer_name: "Larger Id Name",
    merchant_id: 9640,
    source: "involve",
  },
  {
    _id: "665f0c0ffee0000000000f06",
    days_ago: 80,
    market: "TH",
    currency: "THB",
    conversion_status: "approved",
    sale_amount: 5,
    payout: 0.25,
    offer_id: 650,
    offer_name: "Account One Shop",
    merchant_id: 9650,
    source: "involve",
    provider_account: "acct-1",
  },
  {
    _id: "665f0c0ffee0000000000f07",
    days_ago: 80,
    market: "TH",
    currency: "THB",
    conversion_status: "approved",
    sale_amount: 5,
    payout: 0.25,
    offer_id: 650,
    offer_name: "Account Two Shop",
    merchant_id: 9650,
    source: "involve",
    provider_account: "acct-2",
  },
  {
    _id: "665f0c0ffee0000000000f08",
    days_ago: 80,
    market: "TH",
    currency: "THB",
    conversion_status: "approved",
    sale_amount: 30,
    payout: 1.5,
    offer_id: 660,
    offer_name: "Zeta Shop",
    merchant_id: 9660,
    source: "zeta",
    provider_account: "aaa",
  },
  {
    _id: "665f0c0ffee0000000000f09",
    days_ago: 80,
    market: "TH",
    currency: "US  D",
    conversion_status: "approved",
    sale_amount: 40,
    payout: 2,
    offer_id: 670,
    offer_name: "Odd Currency Shop",
    merchant_id: 9670,
    source: "accesstrade",
    provider_account: "bbb",
  },
];

/** Major units from whole satang or cents, added as integers: never a binary float sum. */
function fromMinor(minors: readonly number[]): number {
  return minors.reduce((sum, minor) => sum + minor, 0) / 100;
}

/**
 * A group's conversions, and the cut money (whole satang or cents) of those
 * whose money counts: the sale, the commission and (#4366) what the
 * members' wallets show for them.
 */
type MoneyTally = {
  conversions: number;
  gmv: number[];
  payout: number[];
  cashback: number[];
};

function emptyTally(): MoneyTally {
  return { conversions: 0, gmv: [], payout: [], cashback: [] };
}

/** The Fee Structure fee the mock prices a member's cashback with. */
const MOCK_WALLET_FEE_PERCENT = 30;

/**
 * BE-27 (#4366): what one conversion pays its member, as the API's
 * `walletCashbackMinor` reads the wallet's `payoutNew`: above 0, cut to
 * whole satang or cents; anything else is 0, and so is a conversion no
 * member's wallet holds.
 */
function walletCashbackMinor(seed: DashboardConversionSeed): number {
  if (seed.no_member) return 0;
  const paid =
    seed.member_cashback ??
    seed.payout - (seed.payout * MOCK_WALLET_FEE_PERCENT) / 100;
  return paid > 0 ? cutMoneyToMinor(paid) : 0;
}

/** `conversionCurrencyKey`: the stored code, trimmed, upper case ("" when absent). */
function currencyCode(seed: DashboardConversionSeed): string {
  return (seed.currency ?? "").trim().toUpperCase();
}

/** `normalizeBreakdownLabel(code, 'UNKNOWN')`: the `currency` a line shows. */
function currencyLabel(code: string): string {
  return code.replace(/\s+/g, " ") || ADMIN_V2_DASHBOARD_UNKNOWN_CURRENCY;
}

/**
 * Counts one conversion. Its money counts when its status is approved,
 * pending, paid or yet to consume and, for a THB-only figure, when it is in THB; each amount
 * is cut to whole satang or cents first (`moneyLine`).
 */
function tally(
  total: MoneyTally,
  seed: DashboardConversionSeed,
  thbOnly: boolean,
): void {
  total.conversions += 1;
  const status = seed.conversion_status.trim().toLowerCase();
  if (!MONEY_STATUSES.includes(status)) return;
  if (thbOnly && currencyCode(seed) !== "THB") return;
  total.gmv.push(cutMoneyToMinor(seed.sale_amount));
  total.payout.push(cutMoneyToMinor(seed.payout));
  total.cashback.push(walletCashbackMinor(seed));
}

/** A binary text order, as MongoDB's `$sort` and the API's comparator use. */
function byText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * One line per currency. The period's lines sort as the facets' `$sort`
 * (most conversions, then the stored code, so a missing code comes first);
 * a row's lines sort as `byConversionsThenCurrency` (most conversions, then
 * the label).
 */
function moneyLines(
  seeds: readonly DashboardConversionSeed[],
  order: "code" | "label",
): AdminV2DashboardCurrencyMoney[] {
  return currencyTallies(seeds, order).map(([code, total]) => ({
    currency: currencyLabel(code),
    conversions: total.conversions,
    gmv: fromMinor(total.gmv),
    payout: fromMinor(total.payout),
  }));
}

/** Each stored code's tally, in the order `moneyLines` describes. */
function currencyTallies(
  seeds: readonly DashboardConversionSeed[],
  order: "code" | "label",
): [string, MoneyTally][] {
  const byCode = new Map<string, MoneyTally>();
  for (const seed of seeds) {
    const code = currencyCode(seed);
    const total = byCode.get(code) ?? emptyTally();
    tally(total, seed, false);
    byCode.set(code, total);
  }
  const sortText = (code: string) =>
    order === "code" ? code : currencyLabel(code);
  return [...byCode.entries()].sort(
    ([codeA, a], [codeB, b]) =>
      b.conversions - a.conversions || byText(sortText(codeA), sortText(codeB)),
  );
}

/**
 * BE-27 (#4366): the period's lines, each with its member cashback and
 * GoGoCash's share (the commission less that cashback), both added as whole
 * satang or cents, so `payout` = `memberCashback` + `gogocashShare` to the
 * satang. Without `shareOn` (no `include=share`, or the `no-share` state)
 * the lines carry neither, as the API's lines then.
 */
function periodLines(
  seeds: readonly DashboardConversionSeed[],
  shareOn: boolean,
): AdminV2DashboardPeriodMoney[] {
  const added = (minors: readonly number[]) =>
    minors.reduce((sum, minor) => sum + minor, 0);
  return currencyTallies(seeds, "code").map(([code, total]) => {
    const line: AdminV2DashboardPeriodMoney = {
      currency: currencyLabel(code),
      conversions: total.conversions,
      gmv: fromMinor(total.gmv),
      payout: fromMinor(total.payout),
    };
    if (!shareOn) return line;
    return {
      ...line,
      memberCashback: fromMinor(total.cashback),
      gogocashShare: (added(total.payout) - added(total.cashback)) / 100,
    };
  });
}

/** `totalsGroup`: every conversion counted, THB-only money (the KPI totals). */
function kpiTotals(seeds: readonly DashboardConversionSeed[]) {
  const total = emptyTally();
  for (const seed of seeds) tally(total, seed, true);
  return {
    conversionCount: total.conversions,
    conversionTotalPayout: fromMinor(total.payout),
    conversionTotalSaleAmount: fromMinor(total.gmv),
  };
}

/** `networkGroupId`: the partner, lower case, involve when absent. */
function networkIdOf(seed: DashboardConversionSeed): string {
  return (seed.source ?? "involve").toLowerCase();
}

/** `topOfferGroupId`'s publisher account. */
function providerAccountOf(seed: DashboardConversionSeed): string {
  return seed.provider_account ?? seed.network_account ?? "default";
}

/** `$top` by `datetime_conversion`, then `_id`, newest first. */
function isNewer(
  seed: DashboardConversionSeed,
  than: DashboardConversionSeed,
): boolean {
  return (
    seed.days_ago < than.days_ago ||
    (seed.days_ago === than.days_ago && seed._id > than._id)
  );
}

type OfferGroup = {
  networkId: string;
  providerAccount: string;
  offerId: number;
  newest: DashboardConversionSeed;
  seeds: DashboardConversionSeed[];
  money: MoneyTally;
};

/** Top brands: most conversions, then partner, account and offer id; the first eight. */
function topOffers(
  seeds: readonly DashboardConversionSeed[],
): AdminV2DashboardTopOffer[] {
  const groups = new Map<string, OfferGroup>();
  for (const seed of seeds) {
    const networkId = networkIdOf(seed);
    const providerAccount = providerAccountOf(seed);
    const key = JSON.stringify([networkId, providerAccount, seed.offer_id]);
    const group = groups.get(key) ?? {
      networkId,
      providerAccount,
      offerId: seed.offer_id,
      newest: seed,
      seeds: [],
      money: emptyTally(),
    };
    if (isNewer(seed, group.newest)) group.newest = seed;
    group.seeds.push(seed);
    tally(group.money, seed, true);
    groups.set(key, group);
  }
  return [...groups.values()]
    .sort(
      (a, b) =>
        b.money.conversions - a.money.conversions ||
        byText(a.networkId, b.networkId) ||
        byText(a.providerAccount, b.providerAccount) ||
        a.offerId - b.offerId,
    )
    .slice(0, ADMIN_V2_DASHBOARD_TOP_OFFERS_LIMIT)
    .map((group): AdminV2DashboardTopOffer => ({
      offerId: group.offerId,
      offerName: group.newest.offer_name,
      merchantId: group.newest.merchant_id,
      networkId: group.networkId,
      providerAccount: group.providerAccount,
      logoUrl: OFFER_LOGOS[`${group.networkId}:${group.offerId}`] ?? null,
      conversions: group.money.conversions,
      gmv: fromMinor(group.money.gmv),
      payout: fromMinor(group.money.payout),
      currency: "THB",
      moneyByCurrency: moneyLines(group.seeds, "label"),
    }));
}

type NetworkGroup = {
  networkId: string;
  offers: Set<string>;
  seeds: DashboardConversionSeed[];
  money: MoneyTally;
};

/** By partner: every partner, most conversions first, then by id. */
function networkBreakdown(
  seeds: readonly DashboardConversionSeed[],
): AdminV2DashboardNetwork[] {
  const groups = new Map<string, NetworkGroup>();
  for (const seed of seeds) {
    const networkId = networkIdOf(seed);
    const group = groups.get(networkId) ?? {
      networkId,
      offers: new Set<string>(),
      seeds: [],
      money: emptyTally(),
    };
    group.offers.add(JSON.stringify([seed.offer_id, providerAccountOf(seed)]));
    group.seeds.push(seed);
    tally(group.money, seed, true);
    groups.set(networkId, group);
  }
  return [...groups.values()]
    .sort(
      (a, b) =>
        b.money.conversions - a.money.conversions ||
        byText(a.networkId, b.networkId),
    )
    .map((group): AdminV2DashboardNetwork => ({
      networkId: group.networkId,
      networkName:
        NETWORK_NAMES[group.networkId] ?? (group.networkId || "Unknown"),
      offersCount: group.offers.size,
      conversions: group.money.conversions,
      gmv: fromMinor(group.money.gmv),
      payout: fromMinor(group.money.payout),
      currency: "THB",
      moneyByCurrency: moneyLines(group.seeds, "label"),
    }));
}

type TimeWindow = { from: number; to: number };
type DashboardWindow = {
  range: string;
  current: TimeWindow;
  prior: TimeWindow | null;
};

function isRangePreset(value: string): value is AdminV2DashboardRangePreset {
  return ADMIN_V2_DASHBOARD_RANGE_PRESETS.some((preset) => preset === value);
}

/**
 * `dashboardRange`'s preset start (#5540): 00:00 Bangkok on the first of the
 * `days` Bangkok days that end with today.
 */
function presetFrom(days: number, now: number): number {
  // `now` is the clock, so it always has a next Bangkok midnight.
  return (nextBangkokMidnight(now) ?? now) - days * DAY_MS;
}

/** `parseBangkokDate`: a real calendar day, as its first millisecond in Bangkok; else null. */
function bangkokDayStart(day: string): number | null {
  const [year, month, date] = day.split("-").map(Number);
  const check = new Date(Date.UTC(year, month - 1, date));
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== date
  ) {
    return null;
  }
  return Date.parse(`${day}T00:00:00.000+07:00`);
}

/** `dashboardRange`: the window a `range` reads, in epoch milliseconds. */
function dashboardWindow(raw: string | null, now: number): DashboardWindow {
  const requested = raw?.trim() || ADMIN_V2_DASHBOARD_DEFAULT_RANGE;
  const custom = CUSTOM_RANGE.exec(requested);
  if (custom) {
    const from = bangkokDayStart(custom[1]);
    const toStart = bangkokDayStart(custom[2]);
    if (from !== null && toStart !== null && from <= toStart) {
      const to = toStart + DAY_MS - 1;
      const priorTo = from - 1;
      return {
        range: requested,
        current: { from, to },
        prior: { from: priorTo - (to - from + 1) + 1, to: priorTo },
      };
    }
  }
  const range = isRangePreset(requested)
    ? requested
    : ADMIN_V2_DASHBOARD_DEFAULT_RANGE;
  if (range === "all") {
    return { range, current: { from: 0, to: now }, prior: null };
  }
  // Like for like: the period before is the same dates one period earlier,
  // up to the same minute.
  const span = RANGE_DAYS[range] * DAY_MS;
  const from = presetFrom(RANGE_DAYS[range], now);
  return {
    range,
    current: { from, to: now },
    prior: { from: from - span, to: now - span },
  };
}

/** `marketScopeFilter` for one market: TH also holds the rows stored without one. */
function inMarket(
  seed: { market?: string },
  market: string | undefined,
): boolean {
  if (market === undefined) return true;
  return (
    seed.market === market ||
    (market === HOME_MARKET && seed.market === undefined)
  );
}

/** `dashboardCommercialConversionScope`: a quest reward written as a conversion never counts. */
function isCommercial(seed: DashboardConversionSeed): boolean {
  return (
    seed.quest_synthetic_reward !== true &&
    seed.offer_name !== "reward_conversion_quest"
  );
}

/**
 * #4965: withdrawals waiting on member bank details, as `withdraws` rows. A
 * MyCashback companion names its request in `parent`; `voided` is a set
 * `mycashback_voided_at`. Status is `awaiting_payout_details` unless named.
 */
type AwaitingWithdrawalSeed = {
  _id: string;
  parent?: string;
  /** As stored (upper case); absent counts as TH. */
  market?: string;
  /** As stored; absent is the UNKNOWN line. */
  currency?: string;
  amount_total: number;
  voided?: true;
  status?: string;
};

const AWAITING_PAYOUT_DETAILS = "awaiting_payout_details";
/**
 * A half's money is still to be sent: its status, trimmed and lower case, is
 * one of the contract's unsent statuses, the list the API's look-up reads.
 */
function isUnsent(seed: AwaitingWithdrawalSeed): boolean {
  const status = (seed.status ?? AWAITING_PAYOUT_DETAILS).trim().toLowerCase();
  return (
    ADMIN_V2_DASHBOARD_UNSENT_WITHDRAW_STATUSES as readonly string[]
  ).includes(status);
}

const DASHBOARD_AWAITING_WITHDRAWALS: readonly AwaitingWithdrawalSeed[] = [
  // A Thai request of 1,000.559 THB (cut 1,000.55) with its 200 THB half.
  { _id: "aw01", market: "TH", currency: "THB", amount_total: 1000.559 },
  {
    _id: "aw02",
    parent: "aw01",
    market: "TH",
    currency: "THB",
    amount_total: 200,
  },
  // A legacy Thai request: no market, a padded lower-case code, 450.12.
  { _id: "aw03", currency: " thb ", amount_total: 450.129 },
  // Its half, approved on its own: the money already left, so it adds nothing.
  {
    _id: "aw13",
    parent: "aw03",
    currency: "THB",
    amount_total: 25,
    status: "approved",
  },
  // A Vietnamese request of 12.349 USD whose MyCashback half was voided.
  { _id: "aw04", market: "VN", currency: "USD", amount_total: 12.349 },
  {
    _id: "aw05",
    parent: "aw04",
    market: "VN",
    currency: "USD",
    amount_total: 5,
    voided: true,
  },
  { _id: "aw06", market: "PH", currency: "USD", amount_total: 8.5 },
  // Its half: written before #1890 (no market), its status padded, so it
  // never moved with the request. It still adds 1.50.
  {
    _id: "aw10",
    parent: "aw06",
    currency: "USD",
    amount_total: 1.509,
    status: "pending ",
  },
  // Halves whose money is back in the member's balance add nothing: one
  // rejected under the Thai request, one returned (padded) under the
  // Vietnamese one.
  {
    _id: "aw11",
    parent: "aw01",
    market: "TH",
    currency: "THB",
    amount_total: 60,
    status: "rejected",
  },
  {
    _id: "aw12",
    parent: "aw04",
    market: "VN",
    currency: "USD",
    amount_total: 3,
    status: "Returned ",
  },
  // A request whose own void is set: no money, no request.
  {
    _id: "aw07",
    market: "TH",
    currency: "THB",
    amount_total: 77,
    voided: true,
  },
  // A half still waiting while its request moved on: no request here.
  {
    _id: "aw08",
    market: "TH",
    currency: "THB",
    amount_total: 300,
    status: "pending",
  },
  {
    _id: "aw09",
    parent: "aw08",
    market: "TH",
    currency: "THB",
    amount_total: 99,
  },
];

/**
 * `awaitingPayoutDetailsPipeline`: the requests waiting on member bank
 * details in the market, one line per stored code, most requests first,
 * then by the code. A request is its own row; its money adds every live
 * MyCashback half whose money is still to be sent (`isUnsent`), whatever the half's
 * market; a voided row adds nothing; each row is cut to whole satang or
 * cents before the sum.
 */
function awaitingPayoutDetails(
  market: string | undefined,
): AdminV2AwaitingPayoutDetailsMoney[] {
  const requests = DASHBOARD_AWAITING_WITHDRAWALS.filter(
    (seed) =>
      seed.parent === undefined &&
      (seed.status ?? AWAITING_PAYOUT_DETAILS) === AWAITING_PAYOUT_DETAILS &&
      seed.voided !== true &&
      inMarket(seed, market),
  );
  const byCode = new Map<string, { count: number; minors: number[] }>();
  for (const request of requests) {
    const code = (request.currency ?? "").trim().toUpperCase();
    const line = byCode.get(code) ?? { count: 0, minors: [] };
    line.count += 1;
    line.minors.push(cutMoneyToMinor(request.amount_total));
    for (const half of DASHBOARD_AWAITING_WITHDRAWALS) {
      if (
        half.parent === request._id &&
        half.voided !== true &&
        isUnsent(half)
      ) {
        line.minors.push(cutMoneyToMinor(half.amount_total));
      }
    }
    byCode.set(code, line);
  }
  return [...byCode.entries()]
    .sort(([codeA, a], [codeB, b]) => b.count - a.count || byText(codeA, codeB))
    .map(([code, line]) => ({
      currency: currencyLabel(code),
      count: line.count,
      total: fromMinor(line.minors),
    }));
}

/** The whole answer: the contract's money blocks over the admin's classic types. */
type DashboardInsightsAnswer = Omit<
  DashboardInsightsResponse,
  keyof AdminV2DashboardInsightsMoney
> &
  AdminV2DashboardInsightsMoney;

/**
 * GET /admin/dashboard/insights. This file's conversions give the money
 * blocks by the API's rules (the lines per currency, Top brands, By partner,
 * the KPI conversion totals and `payoutRatio`), and `range` and `period`
 * name the API's window. Every other block is `buildDashboardInsights`'s for
 * the same range, from the classic fixtures: it ignores `market`, and its
 * counts do not add up with the money blocks.
 */
function dashboardInsights(
  searchParams: URLSearchParams,
  state: MockState | null,
  path: string,
): MockApiResult {
  const rawMarket = searchParams.get("market");
  if (rawMarket !== null && !MARKET_SHAPE.test(rawMarket)) {
    return apiError(400, ADMIN_V2_DASHBOARD_MARKET_MESSAGE, path);
  }
  // BE-27 (#4366): `include=share` asks for GoGoCash's share; anything else
  // (another word or case, empty, sent twice) is the DTO's 400.
  const include = searchParams.getAll("include");
  if (
    include.length > 1 ||
    (include.length === 1 && include[0] !== ADMIN_V2_DASHBOARD_INCLUDE_SHARE)
  ) {
    return apiError(400, ADMIN_V2_DASHBOARD_INCLUDE_MESSAGE, path);
  }
  const market = parseIso2(rawMarket);
  const now = Date.now();
  const selected = dashboardWindow(searchParams.get("range"), now);
  const scoped: readonly DashboardConversionSeed[] =
    state === "empty"
      ? []
      : DASHBOARD_CONVERSIONS.filter(
          (seed) => isCommercial(seed) && inMarket(seed, market),
        );
  const within = ({ from, to }: TimeWindow) =>
    scoped.filter((seed) => {
      const at = now - seed.days_ago * DAY_MS;
      return at >= from && at <= to;
    });
  const current = within(selected.current);
  const prior = selected.prior === null ? null : within(selected.prior);
  // BE-27 (#4366): the share only when asked for, as on the API; `no-share`
  // answers the lines the API answers when it cannot work the share out.
  const shareOn = include.length === 1 && state !== "no-share";
  const base = buildDashboardInsights(
    new URLSearchParams({ range: selected.range }),
  );
  const totals = kpiTotals(current);
  const body: DashboardInsightsAnswer = {
    ...base,
    range: selected.range,
    currency: "THB",
    period: {
      from: new Date(selected.current.from).toISOString(),
      to: new Date(selected.current.to).toISOString(),
    },
    kpis: {
      ...base.kpis,
      current: { ...base.kpis.current, ...totals },
      // The builder reads the same range, so it has a period before exactly
      // when this window does.
      prior:
        prior !== null && base.kpis.prior
          ? { ...base.kpis.prior, ...kpiTotals(prior) }
          : null,
    },
    payoutRatio:
      totals.conversionTotalSaleAmount > 0
        ? Math.round(
            (totals.conversionTotalPayout / totals.conversionTotalSaleAmount) *
              100_000,
          ) / 100_000
        : null,
    currencyBreakdown: periodLines(current, shareOn),
    priorCurrencyBreakdown: prior === null ? null : periodLines(prior, shareOn),
    topOffers: topOffers(current),
    networkBreakdown: networkBreakdown(current),
    // #4965: every range reads the requests waiting now.
    awaitingPayoutDetailsByCurrency:
      state === "no-bank-details"
        ? null
        : state === "empty"
          ? []
          : awaitingPayoutDetails(market),
  };
  return ok(body);
}

/**
 * #5708 S18 slice 1: GET /admin/dashboard/numbers, the read behind the
 * WebMCP tool `get_dashboard_numbers`. This file's insights answer for the
 * same range and market (never with the share), cut down by the contract's
 * `adminV2DashboardNumbers`, which the API's route calls too. A range that
 * is not exactly a preset, or is sent twice, is the DTO's 400; a market that
 * is not two letters is its 400.
 */
function dashboardNumbers(
  searchParams: URLSearchParams,
  state: MockState | null,
  path: string,
): MockApiResult {
  const ranges = searchParams.getAll("range");
  const preset = ADMIN_V2_DASHBOARD_RANGE_PRESETS.find(
    (value) => ranges.length === 1 && value === ranges[0],
  );
  if (ranges.length > 0 && !preset) {
    return apiError(400, ADMIN_V2_DASHBOARD_NUMBERS_RANGE_MESSAGE, path);
  }
  const rawMarket = searchParams.get("market");
  if (rawMarket !== null && !MARKET_SHAPE.test(rawMarket)) {
    return apiError(400, ADMIN_V2_DASHBOARD_MARKET_MESSAGE, path);
  }
  const range = preset ?? ADMIN_V2_DASHBOARD_DEFAULT_RANGE;
  const market = rawMarket ? rawMarket.toUpperCase() : null;
  const insights = dashboardInsights(
    new URLSearchParams(market ? { range, market } : { range }),
    state,
    path,
  );
  if (insights.status !== 200) return insights;
  return ok(
    adminV2DashboardNumbers(
      insights.body as DashboardInsightsAnswer,
      range,
      market,
    ),
  );
}

/* ---------- Routing ---------- */

/** The mock key of a route this module owns, or null for every other route. */
function routeKey(method: string, path: string[]): RouteKey | null {
  if (method !== "GET") return null;
  const joined = path.join("/");
  if (joined === "admin/money-operations/mycashback/stranded") {
    return "stranded-accounts";
  }
  if (joined === "admin/referral-unpaid") return "referral-unpaid";
  if (joined === "admin/transactions") return "transactions";
  if (joined === "admin/dashboard/insights") return "dashboard-insights";
  if (joined === "admin/dashboard/numbers") return "dashboard-numbers";
  return null;
}

/** The API's guard per route: `@Roles`, plus `@RequirePermission` on stranded. */
function allowed(key: RouteKey, role: string): boolean {
  if (key === "stranded-accounts") {
    return meetsApiRoleFloor(role, "approver", () =>
      roleCan(role, "withdraw:approve"),
    );
  }
  // Viewer reads with no @RequirePermission: every built-in role, no custom one.
  return meetsApiRoleFloor(role, "viewer");
}

/**
 * Answers the routes this module owns, or returns null so the next module
 * (and then today's handlers in mockApiCore) answers. Synchronous, like the
 * other hooks; `handleMockApiRequest` calls it after its own write check.
 */
export function tryMockAdminV2MoneyHomeRequest(
  input: MockApiInput,
): MockApiResult | null {
  const key = routeKey(input.method.toUpperCase(), input.path);
  if (!key) return null;
  const path = apiPath(input);
  if (!allowed(key, input.role ?? "viewer")) {
    return apiError(403, FORBIDDEN_MESSAGE, path);
  }
  const state = stateFor(key);
  if (state === "error") return apiError(500, INTERNAL_MESSAGE, path);
  if (state === "refused") return apiError(403, REFUSED_MESSAGE[key], path);
  if (key === "stranded-accounts") {
    return listStranded(input.searchParams, state, path);
  }
  if (key === "referral-unpaid") {
    return listUnpaid(input.searchParams, state, path);
  }
  if (key === "dashboard-insights") {
    return dashboardInsights(input.searchParams, state, path);
  }
  if (key === "dashboard-numbers") {
    return dashboardNumbers(input.searchParams, state, path);
  }
  return listTransactions(input.searchParams, state, path);
}
