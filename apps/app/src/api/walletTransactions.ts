// Maps POST /withdraw/list-check into the wallet transaction feed. The endpoint
// returns the customer's FULL earning history (allConversions, every status)
// plus their withdrawals (withdrawList) — this folds both into one sorted list
// of rows the wallet screen renders. Pure + defensive: unknown/partial docs
// coerce to safe values so a malformed row can never crash the wallet.

export type WalletTxKind = "earn" | "withdraw";
export type WalletTxStatus = "success" | "pending" | "failed";

/** Labeled earn-row identifier (#1019) — title is English for `tc()`, value never translated. */
export type WalletTxIdentifier = {
  title: "Conversion ID" | "Order ID";
  value: string;
};

export type WalletTxRow = {
  id: string;
  ts: number;
  dateLabel: string;
  brand: string;
  /**
   * When true, `brand` is a label we wrote and is safe to pass through `tc()`.
   * When false, it is a merchant's own name — translating it would only miss.
   * Mirrors `infoIsStatusFallback`; render via `formatWalletTxBrand`.
   */
  brandIsLabel: boolean;
  info: string;
  /**
   * When true, `info` is a status fallback string safe to pass through `tc()`.
   * When false, `info` is free text (product title or bare order id) — never
   * translate the value itself (#991).
   */
  infoIsStatusFallback: boolean;
  /** When true, render as `Order ID: ${info}` (label via `tc`, id untranslated). */
  infoIsOrderId: boolean;
  /** Up to two copyable IDs (Conversion ID / Order ID). Empty when none. */
  identifiers: readonly WalletTxIdentifier[];
  kind: WalletTxKind;
  amount: string;
  currency: string;
  status: WalletTxStatus;
  statusLabel: string;
};

export type ListCheckStatusTotal = {
  status?: unknown;
  totalTHB?: unknown;
  totalUSD?: unknown;
  count?: unknown;
};

export type ListCheckResponse = {
  allConversions?: unknown;
  withdrawList?: unknown;
  /** Per conversion_status aggregates with server-side FX → THB/USD. */
  totalsByStatusAndCurrency?: readonly ListCheckStatusTotal[];
  /** Approved withdrawals already converted to THB. */
  withdrawSumThbApproved?: { netAmount?: unknown; count?: unknown };
  withdrawSumThbPending?: { netAmount?: unknown; count?: unknown };
};

/** True when the payload looks like a /withdraw/list-check response. */
export function isListCheckResponse(
  payload: unknown,
): payload is ListCheckResponse {
  if (
    typeof payload !== "object" ||
    payload === null ||
    Array.isArray(payload)
  ) {
    return false;
  }
  const p = payload as Record<string, unknown>;
  return Array.isArray(p.allConversions) || Array.isArray(p.withdrawList);
}

function num(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const parsed = Number(value.replace(/,/g, ""));
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** Stringify Involve ids that arrive as string or number. */
function idStr(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return "";
}

function tsOf(value: unknown): number {
  if (value instanceof Date) return value.getTime();
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const t = Date.parse(value);
    if (Number.isFinite(t)) return t;
  }
  return 0;
}

function formatSigned(amount: number, sign: "+" | "-"): string {
  const abs = Number.isFinite(amount) ? Math.abs(amount) : 0;
  return (
    sign +
    abs.toLocaleString("en-US", {
      maximumFractionDigits: 2,
      minimumFractionDigits: 2,
    })
  );
}

function dateLabel(ts: number): string {
  if (!ts) return "";
  return new Date(ts).toLocaleDateString("en-US", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

// Both conversions and withdrawals use the same status vocabulary.
function isAwaitingPayoutDetailsStatus(raw: string): boolean {
  return raw.trim().toLowerCase() === "awaiting_payout_details";
}

function mapStatus(raw: string): WalletTxStatus {
  // Trim before comparing, mirroring the API canonicaliser: a padded legacy
  // "  PAID  " would otherwise fall through to "pending" and a settled row
  // would render as still-processing.
  const s = raw.trim().toLowerCase();
  // `completed` is the legacy withdrawal spelling of a settled payout — the
  // value apps/api's withdraw schema documented for years (#1351). Without it a
  // withdrawal whose money actually left rendered as a "Pending" pill forever
  // while admin reported it settled. Unknown values still fall through to
  // "pending": never claim a payout arrived on a status we do not understand.
  if (s === "approved" || s === "paid" || s === "completed") return "success";
  if (s === "rejected" || s === "failed" || s === "cancelled") return "failed";
  // #1874 leftover — quarantined cashback cannot become withdrawable. Map to
  // the Failed filter (no fourth status) and label separately below.
  if (s === "quarantined") return "failed";
  return "pending";
}

function isQuarantinedConversionStatus(raw: string): boolean {
  return raw.trim().toLowerCase() === "quarantined";
}

function isRejectedOriginalConversionStatus(raw: string): boolean {
  const s = raw.trim().toLowerCase();
  return (
    s === "rejected" ||
    s === "failed" ||
    s === "cancelled" ||
    s === "declined" ||
    s === "reversed"
  );
}

const STATUS_LABEL: Record<WalletTxStatus, string> = {
  failed: "Failed",
  pending: "Pending",
  success: "Success",
};

function mapConversionStatusLabel(
  conversionStatus: string,
  originalConversionStatus: string,
): string {
  if (isQuarantinedConversionStatus(conversionStatus)) {
    return isRejectedOriginalConversionStatus(originalConversionStatus)
      ? "Failed"
      : "On hold";
  }
  return STATUS_LABEL[mapStatus(conversionStatus)];
}

const EARN_INFO: Record<WalletTxStatus, string> = {
  failed: "Order cancelled",
  pending: "Awaiting store confirmation",
  success: "Cashback confirmed",
};

const ADV_SUB_KEYS = [
  "adv_sub1",
  "adv_sub2",
  "adv_sub3",
  "adv_sub4",
  "adv_sub5",
] as const;

/**
 * Heuristic: merchant/affiliate order codes (e.g. QXK680118, CPTH7021801875).
 * These are not product titles and must render as `Order ID: …` in the wallet.
 */
export function looksLikeOrderId(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed.length < 4 || trimmed.length > 40) return false;
  if (/\s/.test(trimmed)) return false;
  if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) return false;
  if (/^user_id:/i.test(trimmed)) return false;
  if (/^[A-Z]{2}$/i.test(trimmed)) return false;
  if (/^order[_-]?[\w-]+$/i.test(trimmed)) return true;
  // Alphanumeric codes with at least one digit (Klook/Shopee/Lazada style).
  return /^[A-Za-z0-9._/-]+$/.test(trimmed) && /\d/.test(trimmed);
}

/**
 * Heuristic: does this advertiser/affiliate string look like a human product
 * title rather than an order id, ISO date range, country code, or quest meta?
 */
export function looksLikeProductTitle(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed.length < 4) return false;
  if (looksLikeOrderId(trimmed)) return false;
  if (/^\d+$/.test(trimmed)) return false;
  if (/^[A-Z]{2}$/i.test(trimmed)) return false;
  if (/^user_id:/i.test(trimmed)) return false;
  if (/reward quest/i.test(trimmed)) return false;
  if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) return false;
  // Prefer readable titles: spaces, or a reasonably long token.
  return trimmed.includes(" ") || trimmed.length >= 8;
}

/**
 * Best-effort product title from list-check conversion fields (#991).
 * Prefer `affiliate_remarks`, then the first adv_sub that looks like a title.
 */
export function resolveConversionProductTitle(
  conversion: Record<string, unknown>,
): string | null {
  const remarks = str(conversion.affiliate_remarks).trim();
  if (looksLikeProductTitle(remarks)) {
    return remarks;
  }
  for (const key of ADV_SUB_KEYS) {
    const candidate = str(conversion[key]).trim();
    if (looksLikeProductTitle(candidate)) {
      return candidate;
    }
  }
  return null;
}

/** Merchant order id from adv_sub fields (Involve often stamps it on adv_sub1). */
export function resolveConversionOrderId(
  conversion: Record<string, unknown>,
): string | null {
  for (const key of ADV_SUB_KEYS) {
    const candidate = str(conversion[key]).trim();
    if (looksLikeOrderId(candidate)) {
      return candidate;
    }
  }
  const remarks = str(conversion.affiliate_remarks).trim();
  if (looksLikeOrderId(remarks)) {
    return remarks;
  }
  return null;
}

/**
 * Structured Conversion ID + Order ID for earn rows (#1019).
 * Skips a duplicate Order ID when it equals the conversion id string.
 */
export function resolveConversionIdentifiers(
  conversion: Record<string, unknown>,
): WalletTxIdentifier[] {
  const identifiers: WalletTxIdentifier[] = [];
  const conversionId = idStr(conversion.conversion_id);
  if (conversionId) {
    identifiers.push({ title: "Conversion ID", value: conversionId });
  }
  const orderId = resolveConversionOrderId(conversion);
  if (orderId && orderId !== conversionId) {
    identifiers.push({ title: "Order ID", value: orderId });
  }
  return identifiers;
}

export function resolveEarnInfo(
  conversion: Record<string, unknown>,
  status: WalletTxStatus,
): {
  info: string;
  infoIsOrderId: boolean;
  infoIsStatusFallback: boolean;
} {
  const productTitle = resolveConversionProductTitle(conversion);
  if (productTitle) {
    return {
      info: productTitle,
      infoIsOrderId: false,
      infoIsStatusFallback: false,
    };
  }
  // When structured identifiers are present, leave `info` empty — the wallet
  // renders labeled copyable ID slots instead of stuffing IDs into prose (#1019).
  const identifiers = resolveConversionIdentifiers(conversion);
  if (identifiers.length > 0) {
    return { info: "", infoIsOrderId: false, infoIsStatusFallback: false };
  }
  if (isQuarantinedConversionStatus(str(conversion.conversion_status))) {
    return {
      info: isRejectedOriginalConversionStatus(
        str(conversion.original_conversion_status),
      )
        ? "Order cancelled"
        : "Cashback under review",
      infoIsOrderId: false,
      infoIsStatusFallback: true,
    };
  }
  return {
    info: EARN_INFO[status],
    infoIsOrderId: false,
    infoIsStatusFallback: true,
  };
}

/** Render helper for the wallet info line — keeps Order ID label i18n-safe. */
export function formatWalletTxInfo(
  row: Pick<WalletTxRow, "info" | "infoIsOrderId" | "infoIsStatusFallback">,
  tc: (english: string) => string,
): string {
  if (!row.info) return "";
  if (row.infoIsOrderId) {
    return `${tc("Order ID")}: ${row.info}`;
  }
  return row.infoIsStatusFallback ? tc(row.info) : row.info;
}

/**
 * Reserved `offer_name`s for the two payouts we mint ourselves — a quest prize
 * and a referral bonus. They are real approved conversions so the wallet pays
 * them, but they belong to no shop: `merchant_id` is 0 and no offer joins, so
 * `offer_name_display` is always empty and the raw sentinel would otherwise
 * reach the screen. Kept in step with
 * `apps/api/src/withdraw/synthetic-payout-conversion.ts`.
 */
const PAYOUT_BRAND_BY_OFFER_NAME: Readonly<Record<string, string>> = {
  referral_bonus_conversion: "Referral bonus",
  reward_conversion_quest: "GoGoQuest prize",
};

/** The label a minted payout should carry, or "" when this is real shopping. */
function payoutBrand(c: Record<string, unknown>): string {
  const reserved = PAYOUT_BRAND_BY_OFFER_NAME[str(c.offer_name).trim()];
  if (reserved) return reserved;
  // Quest rewards written before the reserved name existed carry only this
  // marker, so honour it on its own.
  return c.quest_synthetic_reward === true ? "GoGoQuest prize" : "";
}

/** Render helper for the wallet brand column — keeps merchant names literal. */
export function formatWalletTxBrand(
  row: Pick<WalletTxRow, "brand" | "brandIsLabel">,
  tc: (english: string) => string,
): string {
  return row.brandIsLabel ? tc(row.brand) : row.brand;
}

function last4(value: string): string {
  const digits = value.replace(/\D/g, "");
  return digits ? ` ***${digits.slice(-4)}` : "";
}

function mapConversion(raw: unknown, i: number): WalletTxRow {
  const c = (raw ?? {}) as Record<string, unknown>;
  const status = mapStatus(str(c.conversion_status));
  const ts = tsOf(c.datetime_conversion ?? c.createdAt);
  const amount = num(c.payoutNew ?? c.payout ?? c.base_payout);
  const earnInfo = resolveEarnInfo(c, status);
  // A payout we minted is ours to name; it joins no offer, so the raw
  // `offer_name` sentinel would otherwise land in the brand column.
  // Otherwise: admin catalog display name beats the Involve network name.
  const minted = payoutBrand(c);
  const brand =
    minted ||
    str(c.offer_name_display).trim() ||
    str(c.offer_name).trim() ||
    "Cashback";
  return {
    amount: formatSigned(amount, "+"),
    brand,
    brandIsLabel: Boolean(minted) || brand === "Cashback",
    currency: str(c.currency) || "THB",
    dateLabel: dateLabel(ts),
    id: `conv-${c.conversion_id ?? c._id ?? i}`,
    identifiers: resolveConversionIdentifiers(c),
    info: earnInfo.info,
    infoIsOrderId: earnInfo.infoIsOrderId,
    infoIsStatusFallback: earnInfo.infoIsStatusFallback,
    kind: "earn",
    status,
    statusLabel: mapConversionStatusLabel(
      str(c.conversion_status),
      str(c.original_conversion_status),
    ),
    ts,
  };
}

function withdrawBrand(w: Record<string, unknown>): string {
  const bank = str(w.bank_name);
  if (bank) return `Withdraw to ${bank}${last4(str(w.account_number))}`;
  const method = str(w.method);
  return method ? `Withdraw to ${method}` : "Withdraw";
}

function mapWithdraw(raw: unknown, i: number): WalletTxRow {
  const w = (raw ?? {}) as Record<string, unknown>;
  const status = mapStatus(str(w.status));
  const ts = tsOf(w.createdAt ?? w.updatedAt);
  const amount = num(w.amount_net ?? w.amount_total);
  const isBank = /bank/i.test(str(w.method)) || !!str(w.bank_name);
  return {
    amount: formatSigned(amount, "-"),
    brand: withdrawBrand(w),
    // Carries an embedded bank name, so it stays literal as it always has.
    brandIsLabel: false,
    currency: str(w.currency) || "THB",
    dateLabel: dateLabel(ts),
    id: `wd-${w._id ?? i}`,
    identifiers: [],
    info: isBank ? "Bank transfer" : "Crypto wallet",
    infoIsOrderId: false,
    infoIsStatusFallback: true,
    kind: "withdraw",
    status,
    statusLabel: isAwaitingPayoutDetailsStatus(str(w.status))
      ? "Update bank details"
      : STATUS_LABEL[status],
    ts,
  };
}

/**
 * Fold earnings + withdrawals into one date-descending transaction list. An
 * empty or malformed payload yields [] (a valid zero-transaction wallet), never
 * an error.
 */
export function mapListCheckToWalletTxRows(payload: unknown): WalletTxRow[] {
  if (!isListCheckResponse(payload)) return [];
  const conversions = Array.isArray(payload.allConversions)
    ? payload.allConversions
    : [];
  const withdrawals = Array.isArray(payload.withdrawList)
    ? payload.withdrawList
    : [];
  const rows = [
    ...conversions.map((c, i) => mapConversion(c, i)),
    ...withdrawals.map((w, i) => mapWithdraw(w, i)),
  ];
  return rows.sort((a, b) => b.ts - a.ts);
}
