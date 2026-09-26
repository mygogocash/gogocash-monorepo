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
  return {
    _id: redacted._id ?? redacted.id,
    status: redacted.status,
    amount: redacted.amount,
    market: redacted.market,
    method: redacted.method,
    createdAt: redacted.createdAt ?? redacted.created_at,
    user_id:
      userId && typeof userId === "object"
        ? ((userId as { _id?: unknown })._id ?? (userId as { id?: unknown }).id)
        : userId,
  };
}

function redactConversionRow(
  row: Record<string, unknown>,
): Record<string, unknown> {
  const userId = row.user_id ?? row.user;
  return {
    _id: row._id ?? row.id,
    status: row.status,
    amount: row.amount ?? row.commission,
    market: row.market,
    merchant: row.merchant ?? row.offer_name,
    offer_id: row.offer_id,
    createdAt: row.createdAt ?? row.created_at,
    user_id:
      userId && typeof userId === "object"
        ? ((userId as { _id?: unknown })._id ?? (userId as { id?: unknown }).id)
        : userId,
  };
}

export function redactConversionPage(body: unknown): unknown {
  if (!body || typeof body !== "object") return body;
  const page = body as { data?: unknown };
  if (!Array.isArray(page.data)) return body;
  return {
    ...page,
    data: page.data.map((row) =>
      row && typeof row === "object"
        ? redactConversionRow(row as Record<string, unknown>)
        : row,
    ),
  };
}

export function redactWithdrawPage(body: unknown): unknown {
  if (!body || typeof body !== "object") return body;
  const page = body as { data?: unknown; pagination?: unknown };
  if (!Array.isArray(page.data)) return body;
  return {
    ...page,
    data: page.data.map((row) =>
      row && typeof row === "object"
        ? redactWithdrawRow(row as Record<string, unknown>)
        : row,
    ),
  };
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
