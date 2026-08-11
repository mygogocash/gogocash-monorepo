/**
 * Canonical withdrawal settlement vocabulary, shared by every app.
 *
 * `apps/api/src/withdraw/withdraw-status.ts` remains the API's runtime source of
 * truth — its SWC runtime cannot load the source-consumed contracts package, so
 * the list necessarily lives twice. This file is the copy the other apps consume,
 * and `withdraw-status.contract-parity.spec.ts` turns any drift between the two
 * into a red build. That fence is the whole point of this module existing: before
 * it, `apps/admin` carried an unguarded literal, so a fourth spelling added on the
 * API side would have turned nothing red.
 *
 * Why this list is worth fencing at all — each entry is a settled payout written
 * by a different flow, and every historical bug here moved money or lied about it:
 *
 *   - `approved` is what the bank-transfer flow writes once an operator attaches
 *     payout evidence; `paid` is what `markWithdrawPaid` writes for manual and
 *     on-chain payouts with a verified tx hash. Surfaces that matched
 *     `=== "approved"` alone showed a member who WAS paid a total of 0, and
 *     support was told the payout never left (#1351).
 *   - `completed` is legacy-only. No current writer produces it and it is absent
 *     from the admin-settable set so none can be created, but historical rows
 *     carry it and must still READ as settled. A surface that omits it renders a
 *     settled payout in the rejected colour.
 *
 * Exact string values, never regex: the API side feeds these to Mongo predicates
 * on indexed fields, where a case-insensitive pattern would turn every money read
 * into a collection scan. Tolerance for padded and mixed-case legacy values
 * belongs in JS, at the point of comparison — hence `canonicalWithdrawStatus`.
 */

/** Terminal states meaning the payout actually left GoGoCash. */
export const WITHDRAW_SETTLED_STATUSES = [
  "approved",
  "paid",
  "completed",
] as const;

export type WithdrawSettledStatus = (typeof WITHDRAW_SETTLED_STATUSES)[number];

/**
 * Read-path canonicaliser for a status already stored in Mongo.
 *
 * Trims and lowercases only. It deliberately does NOT default a missing status
 * to `pending`: a read must never invent a status, because defaulting would move
 * status-less legacy rows into the pending bucket and misreport a member's
 * balance. Absent stays absent (`""`) so the caller classifies it as unknown.
 *
 * Trim BEFORE lowercasing, matching the API, so `"  PAID  "` and `"Paid"` resolve
 * identically on both sides of the fence.
 */
export function canonicalWithdrawStatus(value: unknown): string {
  return String(value ?? "")
    .trim()
    .toLowerCase();
}

/** True when the payout actually left GoGoCash (approved | paid | completed). */
export function isSettledWithdrawStatus(value: unknown): boolean {
  return (WITHDRAW_SETTLED_STATUSES as readonly string[]).includes(
    canonicalWithdrawStatus(value),
  );
}
