// Maps POST /withdraw/list-check into the wallet transaction feed. The endpoint
// returns the customer's FULL earning history (allConversions, every status)
// plus their withdrawals (withdrawList) — this folds both into one sorted list
// of rows the wallet screen renders. Pure + defensive: unknown/partial docs
// coerce to safe values so a malformed row can never crash the wallet.
// #3107 D3-B: it also folds in the member's partner take-back and restore
// lines (`partnerReversalLines`), each its own row.

import {
  cutMoney2,
  isConversionRejectionReasonType,
  type ConversionRejectionReasonType,
} from "@gogocash/contracts";

/** "adjustment": a partner take-back or restore line (#3107 D3-B), neither an earning nor a withdrawal. */
export type WalletTxKind = "earn" | "withdraw" | "adjustment";
export type WalletTxStatus = "success" | "pending" | "failed";

/** Labeled earn-row identifier (#1019) — title is English for `tc()`, value never translated. */
export type WalletTxIdentifier = {
  title: "Conversion ID" | "Order ID" | "Friend's Conversion ID";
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
  /**
   * Placeholder values for `info` when it is a template. Filled AFTER the
   * translation lookup, so a translator decides where the numbers land.
   */
  infoValues?: Readonly<Record<string, string | number>>;
  /**
   * Failed earn rows only: why the store did not pay, in English for `tc()`.
   * From the server's `rejection_reason_type` (#3131), or on an older API
   * from the partner's note on the conversion, never the note itself
   * (#3052). The design-guide Wallet list shows its short form in place of
   * `info` and its detail sheet the full reason; the legacy list, which has no
   * sheet, gives the full reason its own line. `info` keeps naming the product
   * either way.
   */
  failureReason?: string;
  /**
   * #3107 D3-B: a partner take-back or restore line only (kind "adjustment").
   * `brand` is the shop's own name, never translated; `reason` is English
   * for `tc()`. `formatWalletTxInfo` words the line "<Brand> notice: <reason>".
   */
  partnerNotice?: { brand: string; reason: string };
  /** Up to two copyable IDs (Conversion ID / Order ID). Empty when none. */
  identifiers: readonly WalletTxIdentifier[];
  /**
   * Withdrawals only: the name on the destination account. The member's own
   * name on their own payout — never translated, and never set on an earn row.
   */
  accountName?: string;
  kind: WalletTxKind;
  /**
   * Earn rows from a shop: the brand's card logo as the API resolved it
   * (`offer_logo`: a URL, path or legacy media id; owner, 2026-10-23). The
   * screen turns it into an image URL. Absent for a minted payout, a
   * withdrawal, or a shop with no logo; the row then keeps its kind icon.
   * Raw on purpose: this mapper stays free of app-only imports, because the
   * API's member-withdraw contract test runs it too.
   */
  logoRef?: string;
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
  /**
   * The rest of the withdrawable balance, THB, so the wallet adds up: Total
   * earned − withdrawn − these fees − in progress + adjustments = netAmountTHB.
   * Absent from an older API; readers treat a missing figure as 0.
   *
   * Fees taken on settled GoGoCash withdrawals (`amount_total − amount_net`).
   */
  withdrawFeeSumThbApproved?: { feeAmount?: unknown; count?: unknown };
  /** GoGoCash withdrawals requested and not yet sent, at their gross amount. */
  withdrawSumThbInProgress?: { grossAmount?: unknown; count?: unknown };
  /** Admin wallet credits minus debits; negative when debits are larger. */
  walletAdjustmentSumThb?: { netAmount?: unknown; count?: unknown };
  /**
   * #3107 D3-B: the partner take-back (debit) and restore (credit) lines, each
   * already inside `walletAdjustmentSumThb`. Absent from an older API and for
   * a member with none.
   */
  partnerReversalLines?: unknown;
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

/** #3106: a line is shown cut to 2 decimals, never rounded up. */
function formatSigned(amount: number, sign: "+" | "-"): string {
  const abs = Number.isFinite(amount) ? cutMoney2(Math.abs(amount)) : 0;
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

/**
 * #3113: a confirmed bank transfer the bank sent back. The full amount, fee
 * included, is in the balance again, so the row ended without the money
 * arriving, like a rejection.
 */
function isReturnedWithdrawStatus(raw: unknown): boolean {
  return (
    String(raw ?? "")
      .trim()
      .toLowerCase() === "returned"
  );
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
  // UX-12-AC03 — a network reversal claws the cashback back: it must read as
  // a ended state ("Order cancelled"), never as "Awaiting store confirmation".
  if (
    s === "rejected" ||
    s === "failed" ||
    s === "cancelled" ||
    s === "reversed"
  )
    return "failed";
  // #1874 leftover — a bare quarantined status is never withdrawable. A
  // conversion row goes through mapConversionStatus, which reads the original
  // status first (owner rule D1: Pending unless the shop rejected it).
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

/**
 * Owner rule D1 (12 Nov 2026): a member sees Pending, Success or Failed, never
 * "On hold". A held (`quarantined`) order is Failed only when the shop itself
 * rejected it; any other hold is still in process, so Pending.
 */
function mapConversionStatus(
  conversionStatus: string,
  originalConversionStatus: string,
): WalletTxStatus {
  if (isQuarantinedConversionStatus(conversionStatus)) {
    return isRejectedOriginalConversionStatus(originalConversionStatus)
      ? "failed"
      : "pending";
  }
  return mapStatus(conversionStatus);
}

const EARN_INFO: Record<WalletTxStatus, string> = {
  failed: "Order cancelled",
  pending: "Awaiting store confirmation",
  success: "Cashback confirmed",
};

/**
 * What a partner's note on a rejected conversion means, in words a member can
 * act on. Keyed by the note lower-cased with its spacing and trailing full stop
 * normalised, since the network does not keep its own casing steady. A note not
 * listed here still gets the plain fallback: the raw note is English jargon,
 * and on a conversion an admin added it is an internal remark (#3052).
 */
const FAILED_ORDER_REASON_BY_NOTE: Readonly<Record<string, string>> = {
  "not match with advertiser report":
    "The store did not confirm this order in its sales report (e.g. cancelled/returned, or another link was clicked before payment)",
};

/** The whole reason when the note is unknown; the short form lists show. */
const FAILED_ORDER_REASON_FALLBACK = "The store did not confirm this order";

/**
 * What the server's reason type on a rejected order means (#3131). The API
 * decides the type from the partner's note, so the note itself never has to
 * be read here. `shop_cant_find` is the type of the Involve note #3052 was
 * written for, so it keeps that reviewed reason; `other` is the fallback.
 */
const FAILED_ORDER_REASON_BY_TYPE: Readonly<
  Record<ConversionRejectionReasonType, string>
> = {
  cancelled_or_returned: "Order was cancelled or returned",
  another_link: "Bought through another link or not tracked to us",
  item_no_earn: "This item does not earn cashback",
  shop_cant_find:
    FAILED_ORDER_REASON_BY_NOTE["not match with advertiser report"] ??
    FAILED_ORDER_REASON_FALLBACK,
  repeat: "Repeat order",
  // #5455 (owner wording B, 12 Nov 2026): the shop's own check, never named.
  shop_decided: "The store decided this order is outside its cashback terms",
  other: FAILED_ORDER_REASON_FALLBACK,
};

/**
 * #3107 D3-B (founder decision D3, "B as recommended in #3783"): a partner
 * reversal after Confirmed is its own line, "<Brand> notice: <reason>". The
 * reasons are the ones the API stores on the take-back line
 * (`TAKE_BACK_REASON_BY_TYPE`, apps/api/src/withdraw/partner-reversal-line.ts):
 * the failed-order reasons, with the short form for `shop_cant_find`.
 */
const PARTNER_NOTICE_LINE = "{brand} notice: {reason}";

const PARTNER_TAKE_BACK_REASON_BY_TYPE: Readonly<
  Record<ConversionRejectionReasonType, string>
> = {
  ...FAILED_ORDER_REASON_BY_TYPE,
  shop_cant_find: FAILED_ORDER_REASON_FALLBACK,
};

/** A restore: the partner confirmed the order again, so the amount is back. */
const PARTNER_RESTORE_REASON = "Confirmed again";
/** 18B (#4812): the inviter's referral bonus taken back, or given back. */
const REFERRAL_BONUS_TAKEN_BACK = "Referral bonus taken back";
const REFERRAL_BONUS_GIVEN_BACK = "Referral bonus given back";

/** A partner note in the form FAILED_ORDER_REASON_BY_NOTE is keyed by. */
function partnerNoteKey(note: string): string {
  return note.trim().toLowerCase().replace(/\s+/g, " ").replace(/\.+$/, "");
}

/**
 * A purchase the store turned down: ended, and not merely held. A hold is our
 * own review (a quarantine whose network status was not a rejection), so its
 * remark is still whatever the network sent while the order was open.
 */
function isEndedPurchase(conversion: Record<string, unknown>): boolean {
  const status = str(conversion.conversion_status);
  if (mapStatus(status) !== "failed") return false;
  return (
    !isQuarantinedConversionStatus(status) ||
    isRejectedOriginalConversionStatus(
      str(conversion.original_conversion_status),
    )
  );
}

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
 * On an ended purchase the remark is the partner's note on why, not the
 * product, so only adv_sub can name it there; and a note we know is a partner
 * note is never a product, whatever the status (#3052).
 */
export function resolveConversionProductTitle(
  conversion: Record<string, unknown>,
): string | null {
  const remarks = str(conversion.affiliate_remarks).trim();
  const isNote =
    isEndedPurchase(conversion) ||
    partnerNoteKey(remarks) in FAILED_ORDER_REASON_BY_NOTE;
  if (!isNote && looksLikeProductTitle(remarks)) {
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
  // A payout we minted carries a NEGATIVE conversion id — a deterministic hash
  // (`legacySyntheticConversionId` returns `-(value || 1)`) that keeps the row
  // idempotent across retries. It is an internal key: it matches nothing a
  // member or an agent can look up, so showing it beside their money — with a
  // copy button — offers a reference that leads nowhere.
  //
  // A referral bonus does have one useful reference though: the friend's
  // purchase that earned it, which is a real positive conversion support can
  // trace. It is a TRANSACTION id, not a person — no user id, no name.
  const minted = payoutBrand(conversion);
  if (minted) {
    const source = referralBonusSourceConversionId(conversion);
    return source ? [{ title: "Friend's Conversion ID", value: source }] : [];
  }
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

/** English ordinal suffix. 11-13 are the ones naive `% 10` gets wrong. */
function ordinalSuffix(n: number): string {
  const tens = n % 100;
  if (tens >= 11 && tens <= 13) return "th";
  switch (n % 10) {
    case 1:
      return "st";
    case 2:
      return "nd";
    case 3:
      return "rd";
    default:
      return "th";
  }
}

/**
 * The quest round and the place a prize was won.
 *
 * The row already carries both: adv_sub1 holds the window as
 * "YYYY-MM-DD - YYYY-MM-DD" and adv_sub5 the rank. Without them the line reads
 * only "GoGoQuest reward", which does not say WHICH month's board paid — and a
 * member can place on several.
 *
 * The month is taken from the window's START, so a quest closing on the 1st of
 * the next month is still that month's board, and rendered in English like
 * every other date on this screen.
 */
function questPrizeInfo(
  conversion: Record<string, unknown>,
): { text: string; values: Record<string, string | number> } | null {
  const rank = Number(str(conversion.adv_sub5).trim());
  if (!Number.isInteger(rank) || rank < 1) return null;
  const start = /^(\d{4})-(\d{2})-\d{2}/.exec(str(conversion.adv_sub1).trim());
  if (!start) return null;
  const month = new Date(
    Number(start[1]),
    Number(start[2]) - 1,
    1,
  ).toLocaleDateString("en-US", { month: "long", year: "numeric" });
  return {
    text: "{month} · {rank}{suffix} place",
    values: { month, rank, suffix: ordinalSuffix(rank) },
  };
}

/** What a minted payout says where a shop's row shows the product. */
const PAYOUT_INFO_BY_BRAND: Readonly<Record<string, string>> = {
  "Referral bonus": "From a friend's purchase",
  "GoGoQuest prize": "GoGoQuest reward",
};

export function resolveEarnInfo(
  conversion: Record<string, unknown>,
  status: WalletTxStatus,
): {
  info: string;
  infoIsOrderId: boolean;
  infoIsStatusFallback: boolean;
  infoValues?: Record<string, string | number>;
} {
  // A minted payout has no product and no order, so it would otherwise fall all
  // the way through to the generic status word — "Cashback" printed under
  // "Referral bonus", which tells a member nothing and reads like a defect.
  const mintedBrand = payoutBrand(conversion);
  const minted = PAYOUT_INFO_BY_BRAND[mintedBrand];
  if (minted) {
    // A quest prize can say which board it came from and where the member
    // placed; anything missing falls back to the plain label.
    const prize =
      mintedBrand === "GoGoQuest prize" ? questPrizeInfo(conversion) : null;
    return {
      info: prize ? prize.text : minted,
      ...(prize ? { infoValues: prize.values } : {}),
      infoIsOrderId: false,
      infoIsStatusFallback: true,
    };
  }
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

/**
 * Why the store turned a purchase down, in plain English for `tc()`, or null
 * when there is nothing to say.
 *
 * Only an ended purchase gets one. A hold is our own review, not the store's
 * answer, and a minted payout was never the store's to refuse.
 *
 * The server's reason type wins (#3131); a type this build does not know (one
 * added later) gets the plain fallback. Without a type (an API from before
 * #3131) the partner's note is mapped as in #3052: a known note gets its
 * reason, any other note the fallback, and an order code in the remark is data
 * (it already shows as the Order ID), not a note.
 */
export function resolveFailedOrderReason(
  conversion: Record<string, unknown>,
): string | null {
  if (payoutBrand(conversion) || !isEndedPurchase(conversion)) return null;
  const serverType = str(conversion.rejection_reason_type).trim();
  if (serverType) {
    return isConversionRejectionReasonType(serverType)
      ? FAILED_ORDER_REASON_BY_TYPE[serverType]
      : FAILED_ORDER_REASON_FALLBACK;
  }
  const note = str(conversion.affiliate_remarks).trim();
  if (!note || looksLikeOrderId(note)) return null;
  return (
    FAILED_ORDER_REASON_BY_NOTE[partnerNoteKey(note)] ??
    FAILED_ORDER_REASON_FALLBACK
  );
}

/** Render helper for the wallet info line — keeps Order ID label i18n-safe. */
export function formatWalletTxInfo(
  row: Pick<
    WalletTxRow,
    | "info"
    | "infoIsOrderId"
    | "infoIsStatusFallback"
    | "infoValues"
    | "partnerNotice"
  >,
  tc: (
    english: string,
    values?: Readonly<Record<string, string | number>>,
  ) => string,
): string {
  // A partner line: the reason is translated first, the brand stays as is.
  if (row.partnerNotice) {
    return tc(PARTNER_NOTICE_LINE, {
      brand: row.partnerNotice.brand,
      reason: tc(row.partnerNotice.reason),
    });
  }
  if (!row.info) return "";
  if (row.infoIsOrderId) {
    return `${tc("Order ID")}: ${row.info}`;
  }
  // Values are filled after the lookup, so a translator controls where the
  // month and the rank land in their own word order.
  return row.infoIsStatusFallback ? tc(row.info, row.infoValues) : row.info;
}

/** The full reason a failed order was not paid, translated; "" when none. */
export function formatWalletTxFailureReason(
  row: Pick<WalletTxRow, "failureReason">,
  tc: (english: string) => string,
): string {
  return row.failureReason ? tc(row.failureReason) : "";
}

/**
 * The line under a row in a compact list (#3052). A failed order says why
 * before what: the shop and the amount are already on the row, and the reason
 * is what tells the member what happened. It is the short form, so the line
 * keeps room for the time; the detail sheet carries the full reason.
 */
export function formatWalletTxListInfo(
  row: Pick<
    WalletTxRow,
    | "failureReason"
    | "info"
    | "infoIsOrderId"
    | "infoIsStatusFallback"
    | "infoValues"
    | "partnerNotice"
  >,
  tc: (
    english: string,
    values?: Readonly<Record<string, string | number>>,
  ) => string,
): string {
  return row.failureReason
    ? tc(FAILED_ORDER_REASON_FALLBACK)
    : formatWalletTxInfo(row, tc);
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

/**
 * The friend's purchase behind a referral bonus.
 *
 * Written explicitly as `referral_bonus_source_conversion_id`. Rows minted
 * before that field existed carry it only inside adv_sub1, as
 * `referral_bonus:source_conversion:<id>`, so read that as a fallback rather
 * than leaving those rows without their one useful reference.
 */
function referralBonusSourceConversionId(
  conversion: Record<string, unknown>,
): string {
  const explicit = idStr(conversion.referral_bonus_source_conversion_id);
  if (explicit) return explicit;
  const legacy = str(conversion.adv_sub1).trim();
  const match = /^referral_bonus:source_conversion:(\d+)$/.exec(legacy);
  return match ? match[1] : "";
}

/** Render helper for the wallet brand column — keeps merchant names literal. */
export function formatWalletTxBrand(
  row: Pick<WalletTxRow, "brand" | "brandIsLabel">,
  tc: (english: string) => string,
): string {
  return row.brandIsLabel ? tc(row.brand) : row.brand;
}

function mapConversion(raw: unknown, i: number): WalletTxRow {
  const c = (raw ?? {}) as Record<string, unknown>;
  const status = mapConversionStatus(
    str(c.conversion_status),
    str(c.original_conversion_status),
  );
  const ts = tsOf(c.datetime_conversion ?? c.createdAt);
  const amount = num(c.payoutNew ?? c.payout ?? c.base_payout);
  const earnInfo = resolveEarnInfo(c, status);
  const failureReason = resolveFailedOrderReason(c);
  // A payout we minted is ours to name; it joins no offer, so the raw
  // `offer_name` sentinel would otherwise land in the brand column.
  // Otherwise: admin catalog display name beats the Involve network name.
  const minted = payoutBrand(c);
  // The API resolves the offer's card logo (`offer_logo`); a minted payout has
  // no shop, so it never takes one.
  const logoRef = minted ? "" : str(c.offer_logo).trim();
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
    ...(failureReason ? { failureReason } : {}),
    id: `conv-${c.conversion_id ?? c._id ?? i}`,
    identifiers: resolveConversionIdentifiers(c),
    info: earnInfo.info,
    ...(earnInfo.infoValues ? { infoValues: earnInfo.infoValues } : {}),
    infoIsOrderId: earnInfo.infoIsOrderId,
    infoIsStatusFallback: earnInfo.infoIsStatusFallback,
    kind: "earn",
    ...(logoRef ? { logoRef } : {}),
    status,
    statusLabel: STATUS_LABEL[status],
    ts,
  };
}

/**
 * Where the money went, for the line under a withdrawal's date.
 *
 * The destination used to sit in the headline ("Withdraw to SCB ***1234") with
 * a redundant "Bank transfer" beneath it. It reads better as its own line, and
 * it frees the headline to be a single translatable word.
 *
 * Returns "" when neither a bank nor a method is known, so the caller keeps the
 * old translatable fallback rather than rendering an empty line.
 */
function withdrawDestination(w: Record<string, unknown>): string {
  const label = str(w.bank_name).trim() || str(w.method).trim();
  if (!label) return "";
  const digits = str(w.account_number).replace(/\D/g, "");
  return digits ? `${label} · ***${digits.slice(-4)}` : label;
}

function mapWithdraw(raw: unknown, i: number): WalletTxRow {
  const w = (raw ?? {}) as Record<string, unknown>;
  // #3113: the bank sent the transfer back and the full amount is in the
  // balance again. Withdraw-only, so the shared earn/withdraw mapStatus is left
  // alone: it ended without the money arriving, like a rejection.
  const returned = isReturnedWithdrawStatus(w.status);
  const status = returned ? "failed" : mapStatus(str(w.status));
  const ts = tsOf(w.createdAt ?? w.updatedAt);
  const amount = num(w.amount_net ?? w.amount_total);
  const isBank = /bank/i.test(str(w.method)) || !!str(w.bank_name);
  const destination = withdrawDestination(w);
  const accountName = str(w.account_name).trim();
  return {
    amount: formatSigned(amount, "-"),
    // One word now — the destination moved to its own line below, so this can
    // finally be translated instead of carrying an embedded bank name.
    brand: "Withdraw",
    brandIsLabel: true,
    ...(accountName ? { accountName } : {}),
    currency: str(w.currency) || "THB",
    dateLabel: dateLabel(ts),
    id: `wd-${w._id ?? i}`,
    identifiers: [],
    // A bank name and an account number are data, not copy. Only the fallback,
    // used when we know neither, is translatable.
    info: destination || (isBank ? "Bank transfer" : "Crypto wallet"),
    infoIsOrderId: false,
    infoIsStatusFallback: !destination,
    kind: "withdraw",
    status,
    statusLabel: returned
      ? "Returned"
      : isAwaitingPayoutDetailsStatus(str(w.status))
        ? "Update bank details"
        : STATUS_LABEL[status],
    ts,
  };
}

/**
 * One partner take-back or restore line (#3107 D3-B) as its own row, or null
 * when it is not one: an unknown kind or an amount that is not above 0. Status
 * "success": the line is already applied to the balance.
 */
function mapPartnerReversalLine(raw: unknown, i: number): WalletTxRow | null {
  if (raw == null || typeof raw !== "object" || Array.isArray(raw)) return null;
  const line = raw as Record<string, unknown>;
  const kind = str(line.kind);
  if (kind !== "take_back" && kind !== "restore") return null;
  const amount = num(line.amount);
  if (!(amount > 0)) return null;
  const brand = str(line.brand).trim() || "Partner";
  const reasonType = str(line.reason_type).trim();
  const reason =
    kind === "restore"
      ? PARTNER_RESTORE_REASON
      : isConversionRejectionReasonType(reasonType)
        ? PARTNER_TAKE_BACK_REASON_BY_TYPE[reasonType]
        : FAILED_ORDER_REASON_FALLBACK;
  const ts = tsOf(line.createdAt);
  const conversionId = idStr(line.conversion_id);
  // 18B (#4812): the inviter's referral bonus taken back or given back is worded
  // as the bonus, like its own earn row: no shop and no partner notice, and the
  // reference is the friend's purchase. An API without `subject` keeps the
  // partner wording below.
  if (str(line.subject) === "referral_bonus") {
    return {
      amount: formatSigned(amount, kind === "take_back" ? "-" : "+"),
      brand: "Referral bonus",
      brandIsLabel: true,
      currency: str(line.currency).trim().toUpperCase() || "THB",
      dateLabel: dateLabel(ts),
      id: `adj-${idStr(line._id) || i}`,
      identifiers: conversionId
        ? [{ title: "Friend's Conversion ID", value: conversionId }]
        : [],
      info:
        kind === "take_back"
          ? REFERRAL_BONUS_TAKEN_BACK
          : REFERRAL_BONUS_GIVEN_BACK,
      infoIsOrderId: false,
      infoIsStatusFallback: true,
      kind: "adjustment",
      status: "success",
      statusLabel: STATUS_LABEL.success,
      ts,
    };
  }
  return {
    amount: formatSigned(amount, kind === "take_back" ? "-" : "+"),
    brand,
    brandIsLabel: false,
    currency: str(line.currency).trim().toUpperCase() || "THB",
    dateLabel: dateLabel(ts),
    id: `adj-${idStr(line._id) || i}`,
    identifiers: conversionId
      ? [{ title: "Conversion ID", value: conversionId }]
      : [],
    // English, for search only: the screens word the row from partnerNotice.
    info: `${brand} notice: ${reason}`,
    infoIsOrderId: false,
    // Not a purchase: no "Product" line in the guide's detail sheet.
    infoIsStatusFallback: true,
    kind: "adjustment",
    partnerNotice: { brand, reason },
    status: "success",
    statusLabel: STATUS_LABEL.success,
    ts,
  };
}

/**
 * Fold earnings, withdrawals and partner take-back / restore lines into one
 * date-descending transaction list. An empty or malformed payload yields []
 * (a valid zero-transaction wallet), never an error.
 */
export function mapListCheckToWalletTxRows(payload: unknown): WalletTxRow[] {
  if (!isListCheckResponse(payload)) return [];
  const conversions = Array.isArray(payload.allConversions)
    ? payload.allConversions
    : [];
  const withdrawals = Array.isArray(payload.withdrawList)
    ? payload.withdrawList
    : [];
  const lines = Array.isArray(payload.partnerReversalLines)
    ? payload.partnerReversalLines
    : [];
  const rows = [
    ...conversions.map((c, i) => mapConversion(c, i)),
    ...withdrawals.map((w, i) => mapWithdraw(w, i)),
    ...lines.flatMap((line, i) => {
      const row = mapPartnerReversalLine(line, i);
      return row ? [row] : [];
    }),
  ];
  return rows.sort((a, b) => b.ts - a.ts);
}
