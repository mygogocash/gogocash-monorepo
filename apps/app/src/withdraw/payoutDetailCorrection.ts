export const AWAITING_PAYOUT_DETAILS_STATUS = "awaiting_payout_details";

/**
 * #3113: a confirmed bank transfer the bank sent back. The server has already
 * put the full amount, fee included, back in Available; the member is asked to
 * fix the payout details before withdrawing to that account again.
 */
export const RETURNED_WITHDRAW_STATUS = "returned";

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
