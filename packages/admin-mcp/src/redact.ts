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

export function redactWithdrawRow(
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

export function redactConversionRow(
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
