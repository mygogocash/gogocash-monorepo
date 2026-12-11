import type { StatusTone } from "../ui/statusTones";
import type {
  ClaimAttachRefusal,
  ClaimAttachSummary,
  ClaimRef,
  MoneyAmounts,
  UnclaimedAttachBlock,
  UnclaimedList,
  UnclaimedRow,
} from "@/lib/api/moneyOperationsApi";
import type { Permission } from "@/lib/rbac";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { meetsApiRoleFloor } from "@/lib/rbac/roles";

import { EMPTY_VALUE, formatMoney } from "../format";
import { DEFAULT_PAGE_SIZE, PAGE_SIZE_OPTIONS } from "../ui/Pager";
import { isRefusal } from "../ui/refusal";

/**
 * Unclaimed orders (#3108 slice 3) in the redesign. The words come from the
 * classic panel (`components/money-operations/UnclaimedOrdersPanel.tsx`), so
 * both designs say the same thing about the same order.
 */

/** Show's choice in the address. The server takes 1 to 100 (UnclaimedListQueryDto). */
export const UNCLAIMED_SIZE_KEY = "size";

/** `size` written exactly as one of Show's sizes. Anything else, or none, reads as the kit's default. */
export function unclaimedPageSize(params: URLSearchParams): number {
  const raw = params.get(UNCLAIMED_SIZE_KEY);
  return (
    PAGE_SIZE_OPTIONS.find((size) => String(size) === raw) ?? DEFAULT_PAGE_SIZE
  );
}

/** The `size` to write: none for the default or a size Show does not offer. */
export function unclaimedPageSizeParam(size: number): number | null {
  return size !== DEFAULT_PAGE_SIZE && PAGE_SIZE_OPTIONS.includes(size)
    ? size
    : null;
}

/** The list's own key. The classic panel keys by page under the same root. */
export const UNCLAIMED_LIST_ROOT = ["money-operations", "unclaimed"] as const;

export function unclaimedListKey(page: number, size: number) {
  return [...UNCLAIMED_LIST_ROOT, "redesign", page, size] as const;
}

/** Every attach carries this key, so a panel opened while one runs offers no second attach. */
export const ATTACH_KEY = ["money-operations", "claim-attach"] as const;

/** A member id: 24 hex characters, as the API's ClaimAttachDto checks it. */
const MEMBER_ID = /^[a-f0-9]{24}$/i;

/** The API's reason rule (MoneyOperationConfirmDto): 10 to 500 characters, trimmed. */
export const REASON_MIN = 10;
export const REASON_MAX = 500;

const BLOCK_WORDS: Record<UnclaimedAttachBlock, string> = {
  not_involve: "Not an Involve order",
  partner_rejected: "The partner rejected it",
  partner_status_unknown: "No partner status kept",
  fx_pending: "Waiting for an exchange rate",
  no_order_number: "No order number on the order",
  claims_unreadable: "Claims could not be read",
  claims_conflict: "Two or more members claimed it",
};

/**
 * `cap_currency_hold` is in the API's ClaimAttachRefusal
 * (conversion-ingest.service.ts, #5438 slice 2) but not yet in the shared
 * client type, which the classic panel's exhaustive map also uses.
 */
const REFUSAL_WORDS: Record<ClaimAttachRefusal | "cap_currency_hold", string> =
  {
    reviewer_required: "No reviewer was recorded",
    reason_required: "A reason is required",
    idempotency_key_required: "The confirmation had no request id",
    user_id_invalid: "That is not a member id",
    lifecycle_unavailable: "The order could not be updated just now",
    not_found: "That conversion does not exist",
    not_involve: "Not an Involve order",
    ambiguous_conversion_id:
      "More than one stored order has this conversion id",
    already_attached: "This member is already attached to the order",
    already_attached_other_user:
      "Another member is already attached to the order",
    not_quarantined: "No longer held",
    wrong_flag_reason: "This hold cannot be attached here",
    already_has_member: "The order already has a member",
    already_paid: "The order is already paid",
    fx_pending: "Waiting for an exchange rate",
    other_hold_recorded: "Another check also holds this order",
    original_status_missing: "No original status was kept",
    original_status_not_releasable: "The network rejected it",
    integrity_hold: "Failed the integrity check",
    programme_hold: "Partner does not allow cashback",
    cap_currency_hold:
      "Held because the order's currency is not the one its programme's caps are in",
    user_not_found: "That member does not exist",
    user_disabled: "That member is disabled",
    user_deletion_pending: "That member's account is being deleted",
    preview_stale: "The order changed after the preview. Preview it again.",
    lifecycle_quarantined: "The order is held again",
    lifecycle_rejected:
      "The claim did not go through. If the order is still listed, you can try again.",
    order_compensated: "The member was already compensated for this order",
    no_order_number: "No order number on the order",
    order_number_not_on_order: "That order number is not on this order",
    claims_unreadable: "Claims could not be read",
    claims_conflict: "Two or more members claimed this order",
    claimed_by_other_member: "Another member claimed this order",
  };

const STATUS_WORDS: Record<string, string> = {
  approved: "Approved (withdrawable at once)",
  pending: "Pending",
};

/** Why a row offers no Attach, or the code itself for one this screen does not name. */
export function blockWords(block: string): string {
  return (BLOCK_WORDS as Record<string, string>)[block] ?? block;
}

/** A claim-attach refusal in words, or the code itself for one this screen does not name. */
export function attachRefusalWords(refusal: unknown): string {
  const code = typeof refusal === "string" && refusal ? refusal : "refused";
  return (REFUSAL_WORDS as Record<string, string>)[code] ?? code;
}

/** The status Attach sets, in words. */
export function restoredStatusWords(status: string): string {
  return STATUS_WORDS[status] ?? status;
}

/** What the partner reports, as the classic column says it. */
export function partnerWords(status: string | null): string {
  if (status === "approved") return "Approved";
  if (status === "pending") return "Pending";
  return status ?? EMPTY_VALUE;
}

/** The pill's colour for the partner's status: approved green, pending amber. */
export function partnerTone(status: string | null): StatusTone {
  if (status === "approved") return "positive";
  if (status === "pending") return "warning";
  return "neutral";
}

export function shopName(row: UnclaimedRow): string {
  return (
    row.offer_name ??
    (row.offer_id !== null ? String(row.offer_id) : EMPTY_VALUE)
  );
}

/**
 * An exact decimal string from the server with its own currency, cut to 2
 * decimals (never rounded). A blank currency prints no code, never THB.
 */
export function moneyText(
  amount: string | null | undefined,
  currency: string | null | undefined,
): string {
  if (amount === null || amount === undefined || amount === "") {
    return EMPTY_VALUE;
  }
  const text = formatMoney(amount, currency ?? "");
  return text === EMPTY_VALUE ? EMPTY_VALUE : text.trim();
}

/** The server's key for amounts that came with no currency (sumDecimalsByCurrency). */
const NO_CURRENCY = "unknown";

/**
 * The payout on this page, one line per currency, never added across
 * currencies. Empty when the page has none. Amounts that came with no
 * currency print with no code, never as THB or as "unknown".
 */
export function payoutByCurrency(totals: MoneyAmounts): string[] {
  return Object.keys(totals)
    .sort()
    .map((currency) =>
      moneyText(totals[currency], currency === NO_CURRENCY ? "" : currency),
    );
}

/** "12 unclaimed orders", the count across every page. */
export function countLine(total: number): string {
  return `${total} unclaimed ${total === 1 ? "order" : "orders"}`;
}

/** A claim from a different programme: both programme ids known and not equal. */
export function isAnotherProgramme(ref: ClaimRef, row: UnclaimedRow): boolean {
  return (
    ref.provider_offer_id !== null &&
    row.offer_id !== null &&
    ref.provider_offer_id !== row.offer_id
  );
}

/** The claims column in one line: who claimed it, or that nobody did. */
export function claimsLine(row: UnclaimedRow): string {
  if (row.claims.length === 0) return "No claim";
  if (row.claims.length === 1) return "1 claim";
  return `${row.claims.length} claims`;
}

/** Where a claim opens: Missing conversions with that claim. */
export function claimHref(ref: ClaimRef): string {
  return `/missing-orders?claim=${encodeURIComponent(ref.claim_id)}`;
}

/**
 * Attach member is for head office at the API's approver floor with
 * conversion:manage (AdminMoneyOperationsController, claim-attach).
 */
export function canAttach(
  isHq: boolean,
  apiRole: unknown,
  can: (permission: Permission) => boolean,
): boolean {
  return (
    isHq &&
    meetsApiRoleFloor(apiRole, "approver", () => can("conversion:manage"))
  );
}

/**
 * No missing-order claim names the order. The API then lets only a Super
 * Admin attach it (#5862 R-L2, CLAIM_ATTACH_NO_CLAIM_SUPER_ADMIN in
 * admin-money-operations.service.ts).
 */
export function noClaim(row: UnclaimedRow): boolean {
  return row.claimant_ids.length === 0;
}

/** The API's own sentence for that refusal, without "Nothing was attached". */
export const NO_CLAIM_NEEDS_SUPER_ADMIN =
  "No missing-order claim names this order, so only a Super Admin can attach a member to it.";

/**
 * Attach is offered on a row: no block, the admin may, the claims were read,
 * and an order no claim names only to a Super Admin.
 */
export function attachOffered(
  row: UnclaimedRow,
  list: UnclaimedList,
  mayAttach: boolean,
  superAdmin: boolean,
): boolean {
  return (
    mayAttach &&
    list.claims_complete === true &&
    row.attach_block === null &&
    (superAdmin || !noClaim(row))
  );
}

export function isMemberId(value: string): boolean {
  return MEMBER_ID.test(value.trim());
}

/** The member the form starts with: the only claimant, or nobody. */
export function startingMember(row: UnclaimedRow): string {
  return row.claimant_ids.length === 1 ? row.claimant_ids[0] : "";
}

/** The order number the form starts with: the one the claimant named, or the first. */
export function startingOrderNumber(row: UnclaimedRow): string {
  const member = startingMember(row);
  const claimed = member
    ? row.claims.find((ref) => ref.user_id === member)
    : undefined;
  return claimed?.order_number ?? row.order_numbers[0] ?? "";
}

/** The member field is fixed when exactly one member claimed the order. */
export function memberFixed(row: UnclaimedRow): boolean {
  return row.claimant_ids.length === 1;
}

/** What the evidence for an attach is. */
export function evidenceWords(kind: "member_claim" | "no_claim"): string {
  return kind === "member_claim"
    ? "The member's missing-order claim"
    : "No claim: click-log match only";
}

/** The one sentence beside the tick: exactly what Attach does. */
export function attachEffect(
  summary: Extract<ClaimAttachSummary, { attachable: true }>,
): string {
  return `Credits order ${summary.conversion_id} to member ${summary.user_id} and sets it to ${restoredStatusWords(summary.restored_status)}. The member sees it in their wallet, and the usual withdrawal rules apply. This can't be undone here.`;
}

export function attachDoneWords(
  conversionId: string,
  memberId: string,
): string {
  return `Order ${conversionId} is attached to member ${memberId}. The change is in Platform activity.`;
}

/** No clear answer to an attach: the same request can go again, never applied twice. */
export const ATTACH_UNKNOWN =
  "We could not confirm the result, so the member may have been attached. Tick the box and press Attach member again: it repeats the same request, which is never applied twice.";

/** The same, once the panel that sent it has closed. */
export const ATTACH_UNKNOWN_CLOSED =
  "We could not confirm the result, so the member may have been attached. Open the order again and press Attach member: it repeats the same request, which is never applied twice. If the order is no longer listed, check Platform activity for who attached it.";

/** A 200 that says completed, refused, or nothing clear. */
export function attachOutcome(result: unknown): "done" | "refused" | "unknown" {
  if (!result || typeof result !== "object") return "unknown";
  const status = (result as { operation_status?: unknown }).operation_status;
  if (status === "completed") return "done";
  if (status === "refused") return "refused";
  return "unknown";
}

/** The refusal code a refused apply carries. */
export function appliedRefusal(result: unknown): unknown {
  if (!result || typeof result !== "object") return undefined;
  const r = result as { reason?: unknown; refusal?: unknown };
  return r.reason ?? r.refusal;
}

/**
 * True when the API itself answered: a 4xx only. A 5xx, an edge 502 or 504,
 * or a network failure is no answer: the attach may have been saved.
 */
function replyCode(reply: { status?: unknown }): unknown {
  const data = (reply as { data?: unknown }).data;
  return data && typeof data === "object"
    ? (data as { code?: unknown }).code
    : undefined;
}

function replyOf(error: unknown): { status?: unknown } | null {
  if (!error || typeof error !== "object") return null;
  return (
    typeof (error as { status?: unknown }).status === "number"
      ? error
      : (error as { response?: unknown }).response
  ) as { status?: unknown } | null;
}

function operationInProgress(reply: { status?: unknown }): boolean {
  return reply.status === 409 && replyCode(reply) === "OPERATION_IN_PROGRESS";
}

/**
 * A 409 OPERATION_IN_PROGRESS because another run holds this order's lock:
 * the server found no run for this request id and wrote nothing for it
 * (runApply, "Another admin is already running this ... Nothing was
 * written."). The same code for this request id's own run says "still
 * running" instead, with no "Nothing was written". If the server's words
 * change, this reads as no answer, which keeps the request: the safe side.
 */
export function lockedByAnother(error: unknown): boolean {
  const reply = replyOf(error);
  return (
    reply !== null &&
    operationInProgress(reply) &&
    /nothing was written/i.test(getApiErrorMessage(error, ""))
  );
}

/**
 * A 409 for an expired preview: the server found no run for this request id,
 * then refused it because its preview has expired (requirePreview). The API
 * throws it as PREVIEW_REQUIRED, but the SanitisedExceptionFilter drops any
 * code not in FEATURE_ERROR_CODES, so the real reply is a 409 with no code and
 * the service's words (recorded fixture
 * admin-money-operations/116-preview-at-the-end-of-its-15-minutes-is-refused).
 * The code is still read in case the API lets it through one day. If the
 * words change, this reads as a plain refusal; the admin tests read fixture
 * 116 itself (not a copy), so they go red when the recorded words change.
 */
export function previewRequired(error: unknown): boolean {
  const reply = replyOf(error);
  if (reply?.status !== 409) return false;
  const code = replyCode(reply);
  if (code === "PREVIEW_REQUIRED") return true;
  return (
    code === undefined &&
    /^Preview this change again\b/.test(getApiErrorMessage(error, ""))
  );
}

/** The status of a failed request, or null when none came back. */
export function errorStatus(error: unknown): number | null {
  const status = replyOf(error)?.status;
  return typeof status === "number" ? status : null;
}

/**
 * A 409 OPERATION_FAILED_EARLIER: the server stopped this request with no
 * recorded outcome, or recorded a failure. Resending repeats that answer, so
 * the request is dropped, but the outcome is still not known.
 */
export function failedEarlier(error: unknown): boolean {
  const reply = replyOf(error);
  return (
    reply?.status === 409 && replyCode(reply) === "OPERATION_FAILED_EARLIER"
  );
}

/**
 * A 401 (session expired), a 408 or 429 (an edge or rate limit turned the
 * request away), or a refusal with no operation code: something in front of
 * the service answered, so there may be words, but it never read this
 * request's stored run, and the first send may still have landed.
 */
export function refusedBeforeRead(error: unknown): boolean {
  const reply = replyOf(error);
  if (typeof reply?.status !== "number") return false;
  if (reply.status === 401 || reply.status === 408 || reply.status === 429) {
    return true;
  }
  return isRefusal(error) && replyCode(reply) === undefined;
}

export function hasServerAnswer(error: unknown): boolean {
  const reply = replyOf(error);
  if (typeof reply?.status !== "number") return false;
  // A 409 OPERATION_IN_PROGRESS means the server still holds this request id:
  // the attach may yet land, so it is no answer and the same request is sent
  // again (admin-money-operations.service.ts, the replay path).
  // Another admin's lock is an answer for this request id: nothing written.
  if (operationInProgress(reply) && !lockedByAnother(error)) return false;
  // Keep the request when the guard answered before the run was read (#7459
  // review 3).
  if (refusedBeforeRead(error)) return false;
  return reply.status >= 400 && reply.status < 500;
}
