/**
 * Admin redesign v2, Phase 4 mock (#4378), slice 1: answers the Money list
 * reads typed in `packages/contracts/src/admin-v2-money-home.ts`, so the
 * Money pages build against the mock while the API adds the filters (#4195).
 * Fixture-only; `/api/backend` (real API) never reaches this module.
 *
 * Owned here (success answers come from this file's fixtures):
 *   GET /admin/money-operations/mycashback/stranded  key stranded-accounts
 *   GET /admin/referral-unpaid                       key referral-unpaid
 *   GET /admin/transactions                          key transactions
 * Not owned: a transaction's detail, export and flag routes. They still answer
 * from mockAdminFeatures.ts, whose fixture ids differ from the ids here.
 *
 * Fixture switch: NEXT_PUBLIC_ADMIN_V2_MOCK, read on every request. A comma
 * list of <key>:<state>, where state is
 *   empty    the success shape with nothing in it (no rows, zero totals);
 *   error    500, the API's envelope with "Internal server error"
 *            (the drawn "Could not load");
 *   refused  403, the API's envelope with the route's own words: head office
 *            only (stranded accounts), outside your markets (unpaid
 *            bonuses), no permission (transactions).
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
 * refused). The other two routes are viewer reads that refuse a custom role.
 *
 * Money: stranded THB is exact decimal text, added as integers; unpaid
 * amounts are whole satang divided by 100, and each reason's figure adds
 * those quotients in floating point, in the API's order; transaction amounts
 * are stored values, passed through uncut. No other arithmetic touches money.
 *
 * Not modelled: the pipe refuses unknown and repeated query keys; the mock
 * ignores both. The typed client sends neither.
 */
import {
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

type MockState = "empty" | "error" | "refused";
type RouteKey = "stranded-accounts" | "referral-unpaid" | "transactions";

const MOCK_STATES: readonly MockState[] = ["empty", "error", "refused"];
const FORBIDDEN_MESSAGE =
  "You don't have permission for this action. Ask an administrator if you need access.";
const INTERNAL_MESSAGE = "Internal server error";
const DAY_MS = 86_400_000;
/** validator's isNumeric with its default options: what IsNumberString reads. */
const NUMBER_STRING = /^[+-]?([0-9]*[.])?[0-9]+$/;
const OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;
/** Plain decimal text, as the API's exact-decimal helper reads it. */
const DECIMAL_TEXT = /^(-)?(\d+)(?:\.(\d+))?$/;
/** The dashboard's presets (`dashboard-range.ts`): days of 24 hours back from now. */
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

/** GET /admin/referral-unpaid, with the NEW reason filter. */
function listUnpaid(
  searchParams: URLSearchParams,
  state: MockState | null,
  path: string,
): MockApiResult {
  const messages = pagingMessages(searchParams);
  const reason = searchParams.get("reason");
  if (reason !== null && !isUnpaidReason(reason)) {
    messages.push(ADMIN_V2_REFERRAL_UNPAID_REASON_MESSAGE);
  }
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
  // Every reason, whatever `reason` asks for, added as the API adds it: each
  // bonus's satang / 100 in floating point, in list order.
  const byReason: AdminV2ReferralUnpaidMeta["byReason"] = {};
  for (const seed of owed) {
    const share = (byReason[seed.reason] ??= { owed: 0, count: 0 });
    share.owed += (seed.owed_satang ?? 0) / 100;
    share.count += 1;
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

/** The service's search: part of the text, case ignored, in the fields it reads per type. */
function searchMatches(seed: TransactionSeed, search: string): boolean {
  const needle = search.toLowerCase();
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
    ? now - RANGE_DAYS[range] * DAY_MS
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
  return listTransactions(input.searchParams, state, path);
}
