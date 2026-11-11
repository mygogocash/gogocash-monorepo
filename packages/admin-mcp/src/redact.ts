export type AdminReadQueryKind =
  "empty" | "objectid" | "email" | "phone" | "text";

const OBJECT_ID = /^[a-fA-F0-9]{24}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE = /^\+?[0-9][0-9\s-]{6,}$/;

export function classifySearchQuery(
  query: string | undefined,
): AdminReadQueryKind {
  const trimmed = query?.trim() ?? "";
  if (!trimmed) return "empty";
  if (OBJECT_ID.test(trimmed)) return "objectid";
  if (EMAIL.test(trimmed)) return "email";
  if (PHONE.test(trimmed.replace(/\s/g, ""))) return "phone";
  return "text";
}

export function redactUserRow(
  row: Record<string, unknown>,
): Record<string, unknown> {
  return {
    _id: row._id ?? row.id,
    status: row.status,
    market: row.market ?? row.country,
    role: row.role,
  };
}

const WITHDRAW_DROP = new Set([
  "address",
  "account_no",
  "account_number",
  "account_name",
  "bank",
  "bank_name",
  "bank_account",
  "phone",
  "email",
  "promptpay",
  "promptpay_id",
  "tx_hash",
]);

function redactWithdrawRow(
  row: Record<string, unknown>,
): Record<string, unknown> {
  const redacted: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) {
    if (WITHDRAW_DROP.has(key)) continue;
    redacted[key] = value;
  }
  const userId = redacted.user_id;
  // #5706 S16: the API's own amount fields with their currency. A withdraw
  // row has no `amount`; the MyCashback half rides on its parent row.
  const companion = redacted.mycashback_companion;
  return {
    _id: redacted._id ?? redacted.id,
    status: redacted.status,
    market: redacted.market,
    method: redacted.method,
    currency: redacted.currency,
    amount_total: redacted.amount_total,
    amount_net: redacted.amount_net,
    mycashback_amount:
      companion && typeof companion === "object"
        ? finiteNumber((companion as { amount_total?: unknown }).amount_total)
        : undefined,
    createdAt: redacted.createdAt ?? redacted.created_at,
    user_id:
      userId && typeof userId === "object"
        ? ((userId as { _id?: unknown })._id ?? (userId as { id?: unknown }).id)
        : userId,
  };
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}

/**
 * #5706 S16: the conversion list's own fields (`conversion_status`, the
 * amounts with their currency, `payoutNew`, `datetime_conversion`), named as
 * the tool description names them. Member contact never leaves.
 */
function redactConversionRow(
  row: Record<string, unknown>,
): Record<string, unknown> {
  const userId = row.user_id ?? row.user;
  return {
    _id: row._id ?? row.id,
    conversion_id: row.conversion_id,
    status: row.conversion_status ?? row.status,
    market: row.market,
    merchant: row.merchant ?? row.offer_name,
    offer_id: row.offer_id,
    currency: row.currency,
    sale_amount: row.sale_amount,
    payout: row.payout,
    member_cashback: row.payoutNew,
    purchased_at: row.datetime_conversion ?? row.createdAt ?? row.created_at,
    user_id:
      userId && typeof userId === "object"
        ? ((userId as { _id?: unknown })._id ?? (userId as { id?: unknown }).id)
        : userId,
  };
}

export function redactConversionPage(body: unknown): unknown {
  return redactPageRows(body, redactConversionRow);
}

export function redactWithdrawPage(body: unknown): unknown {
  return redactPageRows(body, redactWithdrawRow);
}

/**
 * Missing-order claims, allowlist only. The claim carries the customer's name,
 * email and phone, their free-text remarks, evidence object keys, the merchant
 * order id and admin notes; none of that is needed to triage the queue, and
 * the text fields are written by customers. Counts stand in for the lists.
 */
function redactMissingOrderRow(
  row: Record<string, unknown>,
): Record<string, unknown> {
  return {
    id: row.id ?? row._id,
    userId: row.userId ?? row.user_id,
    merchantId: row.merchantId ?? row.offer_id,
    merchantName: row.merchantName,
    orderAmount: row.orderAmount,
    currency: row.currency,
    purchaseDate: row.purchaseDate,
    submittedDate: row.submittedDate,
    status: row.status,
    resolvedAt: row.resolvedAt ?? null,
    evidenceCount: Array.isArray(row.evidence) ? row.evidence.length : 0,
    noteCount: Array.isArray(row.notes) ? row.notes.length : 0,
  };
}

/**
 * Admin activity events, allowlist only. `actor_label` names the admin,
 * `summary` is prose that can name the customer, and `metadata` is free-form,
 * so all three stay out; what happened, to which record and when remains.
 */
function redactActivityRow(
  row: Record<string, unknown>,
): Record<string, unknown> {
  return {
    _id: row._id ?? row.id,
    occurred_at: row.occurred_at,
    actor_type: row.actor_type,
    action: row.action,
    entity_type: row.entity_type,
    entity_id: row.entity_id,
    access_kind: row.access_kind,
  };
}

/**
 * Redacts every row of a `{ data: [...] }` page (or a bare array). Any other
 * shape is replaced by an empty page rather than passed through, so a changed
 * API response cannot carry unredacted records to the model.
 */
function redactPageRows(
  body: unknown,
  redactRow: (row: Record<string, unknown>) => Record<string, unknown>,
): unknown {
  const redactRows = (rows: unknown[]) =>
    rows
      .filter((row): row is Record<string, unknown> =>
        Boolean(row && typeof row === "object"),
      )
      .map((row) => redactRow(row));
  if (Array.isArray(body)) return redactRows(body);
  if (!body || typeof body !== "object") return { data: [] };
  const page = body as { data?: unknown };
  if (!Array.isArray(page.data)) return { data: [] };
  return { ...page, data: redactRows(page.data) };
}

export function redactMissingOrderPage(body: unknown): unknown {
  return redactPageRows(body, redactMissingOrderRow);
}

export function redactActivityPage(body: unknown): unknown {
  return redactPageRows(body, redactActivityRow);
}

type Fields = Record<string, unknown>;

function isFields(value: unknown): value is Fields {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A number, a word or null as sent; anything else (an object, a list) is left out. */
function scalar(value: unknown): unknown {
  if (value === null || typeof value === "string") return value;
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}

/** Only `keys` of `value`, each a scalar; undefined when `value` is not one object. */
function scalars(value: unknown, keys: readonly string[]): Fields | undefined {
  if (!isFields(value)) return undefined;
  const picked: Fields = {};
  for (const key of keys) picked[key] = scalar(value[key]);
  return picked;
}

/** Each row's `keys`, or null when `value` is not a list (null stays null, never []). */
function scalarRows(value: unknown, keys: readonly string[]): Fields[] | null {
  if (!Array.isArray(value)) return null;
  return value.flatMap((row) => {
    const picked = scalars(row, keys);
    return picked ? [picked] : [];
  });
}

const DASHBOARD_MONEY_LINE = [
  "currency",
  "conversions",
  "sale_amount",
  "payout",
] as const;

/**
 * #5708 S18 slice 1: the dashboard numbers, allowlist only, every level.
 * The API already sends only these fields; this keeps a field it adds later
 * (a partner name, GoGoCash's share, a block with no market) from reaching
 * the model before someone reviews it. A value where the description names
 * a number or a word is passed only as one. A body that is not one object
 * becomes null, never passed through.
 */
export function redactDashboardNumbers(body: unknown): unknown {
  if (!isFields(body)) return null;
  const conversions = isFields(body.conversions) ? body.conversions : {};
  const withdrawals = isFields(body.withdrawals) ? body.withdrawals : {};
  return {
    range: scalar(body.range),
    period: scalars(body.period, ["from", "to"]),
    market: scalar(body.market),
    members: scalars(body.members, [
      "total",
      "joined_in_period",
      "joined_in_prior_period",
    ]),
    conversions: {
      count: scalar(conversions.count),
      prior_count: scalar(conversions.prior_count),
      by_currency: scalarRows(conversions.by_currency, DASHBOARD_MONEY_LINE),
      prior_by_currency: scalarRows(
        conversions.prior_by_currency,
        DASHBOARD_MONEY_LINE,
      ),
    },
    withdrawals: {
      currency: scalar(withdrawals.currency),
      pending: scalars(withdrawals.pending, ["count", "total", "oldest_at"]),
      approved: scalars(withdrawals.approved, ["count", "total"]),
      rejected: scalars(withdrawals.rejected, ["count"]),
      pending_over_48h: scalar(withdrawals.pending_over_48h),
      awaiting_bank_details: scalarRows(withdrawals.awaiting_bank_details, [
        "currency",
        "count",
        "total",
      ]),
    },
    last_updated: scalar(body.last_updated),
  };
}

/**
 * Same lists as `packages/contracts/src/admin-v2-withdrawal-detail.ts`.
 * This redactor does not call that projector: the API answer is already
 * projected, and this pass only keeps the named fields. A digit payout
 * string is not a status, a method, or a rejection code.
 */
const WITHDRAWAL_DETAIL_STATUSES = new Set([
  "pending",
  "awaiting_payout_details",
  "approved",
  "paid",
  "completed",
  "rejected",
  "returned",
]);
const WITHDRAWAL_DETAIL_METHODS = new Set([
  "bank_transfer",
  "minipay_manual",
  "on_chain",
  "on_chain_signature",
  "bank",
  "crypto",
  "metamask",
  "coinbase",
  "minipay",
  "minipay_auto",
]);
/** `packages/contracts/src/withdraw-rejection-code.ts` `WITHDRAW_REJECTION_CODES`. */
const WITHDRAWAL_DETAIL_REJECTION_CODES = new Set(["payout_details_expired"]);
const WITHDRAWAL_DETAIL_DAY = /^\d{4}-\d{2}-\d{2}$/;
const WITHDRAWAL_DETAIL_TIME =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
const WITHDRAWAL_DETAIL_ID = /^[a-f0-9]{24}$/;
const WITHDRAWAL_DETAIL_FIELDS = new Set([
  "account_number",
  "account_name",
  "bank_name",
]);

function detailKnown(
  value: unknown,
  allowed: ReadonlySet<string>,
  fallback: string,
): string {
  return typeof value === "string" && allowed.has(value) ? value : fallback;
}

function detailId(value: unknown): string | null {
  if (typeof value === "string" && WITHDRAWAL_DETAIL_ID.test(value))
    return value;
  if (!value || typeof value !== "object") return null;
  const record = value as { _id?: unknown; id?: unknown };
  const nested = record._id ?? record.id;
  return nested && nested !== value ? detailId(nested) : null;
}

function detailDay(value: unknown): string | null {
  return typeof value === "string" && WITHDRAWAL_DETAIL_DAY.test(value)
    ? value
    : null;
}

function detailTime(value: unknown): string | null {
  return typeof value === "string" && WITHDRAWAL_DETAIL_TIME.test(value)
    ? value
    : null;
}

/** The API cuts money to 2 decimals; anything finer is dropped, not shown. */
function detailMoney(value: unknown): number | null {
  return typeof value === "number" &&
    Number.isFinite(value) &&
    Math.round(value * 100) / 100 === value
    ? value
    : null;
}

/**
 * #5708 S18 slice 2: one withdrawal, allowlist only. The API already drops
 * the account, name, phone, email, national id, address, slip and token;
 * this keeps a field it adds later from reaching the model. A value that is
 * not the shape the description names is left out, never passed through.
 * A body that is not one object becomes null.
 */
export function redactWithdrawalDetail(body: unknown): unknown {
  if (!isFields(body)) return null;
  const id = detailId(body.id);
  const userId = detailId(body.user_id);
  const createdAt = detailTime(body.created_at);
  const updatedAt = detailTime(body.updated_at);
  const createdDay = detailDay(body.created_day);
  const updatedDay = detailDay(body.updated_day);
  const amountTotal = detailMoney(body.amount_total);
  const amountNet = detailMoney(body.amount_net);
  const fee = detailMoney(body.fee);
  if (
    !id ||
    !userId ||
    !createdAt ||
    !updatedAt ||
    !createdDay ||
    !updatedDay ||
    amountTotal === null ||
    amountNet === null ||
    fee === null
  ) {
    return null;
  }
  const correction = isFields(body.payout_correction)
    ? body.payout_correction
    : null;
  const fields = Array.isArray(correction?.fields)
    ? correction.fields.flatMap((field) =>
        typeof field === "string" && WITHDRAWAL_DETAIL_FIELDS.has(field)
          ? [field]
          : [],
      )
    : [];
  return {
    id,
    status: detailKnown(body.status, WITHDRAWAL_DETAIL_STATUSES, "unknown"),
    market:
      body.market === null
        ? null
        : typeof body.market === "string" && /^[A-Z]{2}$/.test(body.market)
          ? body.market
          : null,
    method: detailKnown(body.method, WITHDRAWAL_DETAIL_METHODS, "unknown"),
    currency:
      typeof body.currency === "string" && /^[A-Z0-9]{2,8}$/.test(body.currency)
        ? body.currency
        : "unknown",
    amount_total: amountTotal,
    amount_net: amountNet,
    fee,
    mycashback_amount: detailMoney(body.mycashback_amount),
    user_id: userId,
    created_at: createdAt,
    updated_at: updatedAt,
    created_day: createdDay,
    updated_day: updatedDay,
    flagged: body.flagged === true,
    rejection_code:
      typeof body.rejection_code === "string" &&
      WITHDRAWAL_DETAIL_REJECTION_CODES.has(body.rejection_code)
        ? body.rejection_code
        : null,
    withdraw_mode: body.withdraw_mode === "manual" ? "manual" : "auto",
    payout_correction:
      fields.length > 0
        ? { fields, expires_day: detailDay(correction?.expires_day) }
        : null,
  };
}

const MEMBER_SUMMARY_STATUSES = new Set([
  "active",
  "disabled",
  "merged",
  "anonymized",
]);
const MEMBER_SUMMARY_MEMBERSHIPS = new Set([
  "none",
  "gogopass",
  "gogopass-pro",
]);
/**
 * The same closed set the contracts projector names. Case is not folded
 * here: the API already sends upper case, and a label or an account
 * fragment becomes `unknown` without being echoed.
 */
const MEMBER_SUMMARY_CURRENCIES = new Set([
  "THB",
  "USD",
  "VND",
  "LAK",
  "PHP",
  "MYR",
  "IDR",
  "SGD",
  "KHR",
  "MMK",
  "USDC",
  "USDT",
  "CUSD",
  "ETH",
  "BTC",
]);

/** A whole count. A fraction or a negative withholds the answer. */
function wholeCount(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 0
    ? value
    : null;
}

/**
 * #5708 S18 slice 3: one member, allowlist only. The API already drops the
 * name, email, phone, national id, address, bank, account, wallet and
 * token; this keeps a field it adds later from reaching the model. It does
 * not call `adminV2MemberSummary`. A body that is not one object, or whose
 * money or counts are not already cut, becomes null.
 */
export function redactMemberSummary(body: unknown): unknown {
  if (!isFields(body)) return null;
  const id = detailId(body.id);
  const day = detailDay(body.member_since_day);
  if (!id || !day) return null;
  const counts = isFields(body.counts) ? body.counts : null;
  const conversions = wholeCount(counts?.conversions);
  const withdrawals = wholeCount(counts?.withdrawals);
  if (conversions === null || withdrawals === null) return null;
  const moneyIn = Array.isArray(body.money) ? body.money : [];
  const money = [];
  for (const line of moneyIn) {
    if (!isFields(line)) return null;
    const cash = detailMoney(line.cashback_total);
    const withdrawn = detailMoney(line.withdrawn_total);
    if (cash === null || withdrawn === null) return null;
    money.push({
      currency:
        typeof line.currency === "string" &&
        MEMBER_SUMMARY_CURRENCIES.has(line.currency)
          ? line.currency
          : "unknown",
      cashback_total: cash,
      withdrawn_total: withdrawn,
    });
  }
  const flags = isFields(body.flags) ? body.flags : {};
  return {
    id,
    market:
      body.market === null
        ? null
        : typeof body.market === "string" && /^[A-Z]{2}$/.test(body.market)
          ? body.market
          : null,
    member_since_day: day,
    status: detailKnown(body.status, MEMBER_SUMMARY_STATUSES, "unknown"),
    membership: detailKnown(
      body.membership,
      MEMBER_SUMMARY_MEMBERSHIPS,
      "none",
    ),
    counts: { conversions, withdrawals },
    money,
    flags: {
      wallet_frozen: flags.wallet_frozen === true,
      deletion_scheduled: flags.deletion_scheduled === true,
      email_verified: flags.email_verified === true,
      phone_verified: flags.phone_verified === true,
      linked_mycashback: flags.linked_mycashback === true,
    },
  };
}
