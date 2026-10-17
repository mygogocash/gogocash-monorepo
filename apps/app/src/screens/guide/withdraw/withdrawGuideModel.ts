import type { PayoutMethod } from "@mobile/withdraw/payoutMethodModel";

/** The quick amounts under the box (owner approved, canvas "ถอนเงิน" B1). */
export const WITHDRAW_QUICK_AMOUNTS = [100, 500, 1000] as const;

/**
 * #3106 twin of `@gogocash/money` cutMoney2 (the app does not depend on that
 * package): cut to 2 decimals, never round. The scaled toFixed absorbs float
 * noise (6.37 × 100).
 */
function cutMoney2(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.trunc(Number((value * 100).toFixed(6))) / 100;
}

/** "3,180.24": money as the page shows it, cut to 2 decimals (owner rule, 2026-10-02). */
export function cutThb(value: number): string {
  return cutMoney2(value).toLocaleString("en-US", { maximumFractionDigits: 2, minimumFractionDigits: 2 });
}

/** What a quick amount or "All" writes into the box: "1000.00", no commas, never above the balance. */
export function withdrawAmountInput(value: number): string {
  return cutMoney2(value).toFixed(2);
}

/** The withdrawal's id from the bank-transfer answer, bare or in the service envelope. */
export function withdrawConfirmationId(confirmation: unknown): string | null {
  if (!confirmation || typeof confirmation !== "object") return null;
  const record = confirmation as Record<string, unknown>;
  const inner = record.data && typeof record.data === "object" ? (record.data as Record<string, unknown>) : record;
  return typeof inner._id === "string" && inner._id.trim() ? inner._id.trim() : null;
}

/**
 * The saved methods the page offers. A crypto wallet lives only in the
 * session and is never a THB bank transfer, so it is left out.
 */
export function withdrawGuideMethods(methods: readonly PayoutMethod[]): PayoutMethod[] {
  return methods.filter((method) => method.type !== "crypto");
}

/** What the "request sent" page shows, taken at the moment the server confirmed. */
export type WithdrawGuideReceipt = {
  /** The server's withdrawal id; null on a fixtures build. */
  id: string | null;
  amount: number;
  fee: number;
  myCashback: number;
  receive: number | null;
  method: PayoutMethod;
  at: number;
};
