import {
  PAYOUT_ACCOUNT_RETURNED_CODE,
  PAYOUT_ACCOUNT_RETURNED_USER_COPY,
} from "@mobile/analytics/withdrawTelemetry";

export const AWAITING_PAYOUT_DETAILS_STATUS = "awaiting_payout_details";

/**
 * #3113: a confirmed bank transfer the bank sent back. The server has already
 * put the full amount, fee included, back in Available; the member is asked to
 * fix the payout details before withdrawing to that account again.
 */
export const RETURNED_WITHDRAW_STATUS = "returned";

/**
 * #3113: the API refuses a correction it cannot pin to one account (transfers
 * to several accounts came back and nothing names one) with
 * `409 PAYOUT_CORRECTION_ACCOUNT_AMBIGUOUS`. Retrying the same panel cannot
 * succeed, so the member is sent to Payout Methods (each saved account is
 * fixed on its own) or support. Matched on the code, never the message body.
 */
export const PAYOUT_CORRECTION_ACCOUNT_AMBIGUOUS_CODE =
  "PAYOUT_CORRECTION_ACCOUNT_AMBIGUOUS";
export const PAYOUT_CORRECTION_ACCOUNT_AMBIGUOUS_USER_COPY =
  "Transfers to more than one of your bank accounts came back. Fix each account in Payout Methods, or contact support.";

/**
 * #3113: the corrected account is already saved as another payout method
 * (`409 WITHDRAW_METHOD_DUPLICATE`). Same copy the payout-method screen shows.
 */
const WITHDRAW_METHOD_DUPLICATE_CODE = "WITHDRAW_METHOD_DUPLICATE";
export const PAYOUT_CORRECTION_METHOD_DUPLICATE_USER_COPY =
  "This withdrawal method is already saved. Edit the existing method or use a different account.";

/**
 * Refusals a retry of the same panel cannot fix, by code.
 * `PAYOUT_ACCOUNT_RETURNED`: the corrected account has its own unfixed
 * returned transfer.
 */
const CORRECTION_REFUSAL_COPY: ReadonlyMap<string, string> = new Map([
  [
    PAYOUT_CORRECTION_ACCOUNT_AMBIGUOUS_CODE,
    PAYOUT_CORRECTION_ACCOUNT_AMBIGUOUS_USER_COPY,
  ],
  [PAYOUT_ACCOUNT_RETURNED_CODE, PAYOUT_ACCOUNT_RETURNED_USER_COPY],
  [
    WITHDRAW_METHOD_DUPLICATE_CODE,
    PAYOUT_CORRECTION_METHOD_DUPLICATE_USER_COPY,
  ],
]);

/** Closed English copy for a known correction refusal, else null. */
export function payoutCorrectionErrorCopy(error: unknown): string | null {
  if (!(error instanceof Error)) return null;
  const code = (error as { code?: unknown }).code;
  return typeof code === "string"
    ? (CORRECTION_REFUSAL_COPY.get(code) ?? null)
    : null;
}

export type AwaitingPayoutCorrection = {
  id: string;
  amountNet: number;
  currency: string;
  accountNumber: string;
  accountName: string;
  bankName: string;
  fields: string[];
  note: string;
  /**
   * True for a returned transfer (money already back in the balance), false
   * or absent for an identifier hold (money still reserved).
   */
  returned?: boolean;
};

export function isAwaitingPayoutDetailsStatus(value: unknown): boolean {
  return (
    String(value ?? "")
      .trim()
      .toLowerCase() === AWAITING_PAYOUT_DETAILS_STATUS
  );
}

export function isReturnedWithdrawStatus(value: unknown): boolean {
  return (
    String(value ?? "")
      .trim()
      .toLowerCase() === RETURNED_WITHDRAW_STATUS
  );
}

/** A returned transfer still waiting for the member's fix (#3113). */
function isUnfixedReturn(row: Record<string, unknown>): boolean {
  if (!isReturnedWithdrawStatus(row.status)) return false;
  const fixedAt = row.return_fixed_at;
  return fixedAt == null || fixedAt === "";
}

export function selectAwaitingPayoutCorrections(
  payload: unknown,
): AwaitingPayoutCorrection[] {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return [];
  }
  const list = (payload as { withdrawList?: unknown }).withdrawList;
  if (!Array.isArray(list)) return [];
  const rows: AwaitingPayoutCorrection[] = [];
  for (const raw of list) {
    if (!raw || typeof raw !== "object") continue;
    const row = raw as Record<string, unknown>;
    const returned = isUnfixedReturn(row);
    if (!returned && !isAwaitingPayoutDetailsStatus(row.status)) continue;
    if (String(row.method ?? "").toLowerCase() !== "bank_transfer") continue;
    rows.push({
      id: String(row._id ?? ""),
      amountNet: Number(row.amount_net) || 0,
      currency: String(row.currency ?? "THB"),
      accountNumber: String(row.account_number ?? ""),
      accountName: String(row.account_name ?? ""),
      bankName: String(row.bank_name ?? ""),
      fields: Array.isArray(row.payout_correction_fields)
        ? row.payout_correction_fields.map(String)
        : [],
      note: String(row.payout_correction_note ?? "").trim(),
      returned,
    });
  }
  return rows;
}
