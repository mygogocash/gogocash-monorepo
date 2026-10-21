/**
 * Presentation of a single withdrawal row in the admin detail grid.
 *
 * Extracted from the `columnWithdraw` cell renderers in
 * `components/withdraw/WithdrawDetail.tsx` because both mappings below were
 * wrong there and unreachable from a test: the column array is a `useMemo`
 * inside the component that closes over its modal state, so nothing short of
 * mounting the whole detail screen could exercise it. Both of these decide
 * what the operator releasing a payout believes about a row, so they get to be
 * plain functions with plain tests.
 */
import { isSettledWithdrawStatus } from "@/lib/withdrawStatusFilter";

/**
 * Which wallet a withdrawal was requested against: MyCashback or GoGoCash.
 *
 * Keyed off `mycashback_id` because it is the canonical discriminator — the
 * MyCashback companion builder is its only writer, and the API selects
 * GoGoCash withdrawals with `mycashback_id: []` (see `DataWithdrawsList` in
 * `types/api.ts`). `conversion_id` is not a substitute: a GoGoCash row may
 * legitimately carry no conversion ids at all.
 *
 * The detail grid had this inverted — non-empty printed "GGC" — so a GGC+MCB
 * pair read as two MyCashback requests to the operator releasing the payout.
 * A missing field is GoGoCash too: legacy API builds predate the field, and
 * without the `?? 0` guard `undefined > 0` is false, which quietly labelled
 * every one of those legacy rows "MCB" as well.
 */
export function withdrawWalletLabel(
  mycashbackId: readonly string[] | null | undefined,
): "MCB" | "GGC" {
  return (mycashbackId?.length ?? 0) > 0 ? "MCB" : "GGC";
}

/**
 * Ink colour for a withdrawal status in the detail grid.
 *
 * #1351: this cell matched `=== "approved"` exactly and sent everything else
 * to red, so `paid` — what `markWithdrawPaid` writes — and the legacy
 * `completed` spelling both rendered as rejections. That grid is what support
 * reads when a customer reports a missing payout, so it confirmed the
 * complaint instead of refuting it.
 *
 * Unrecognised values stay neutral rather than red: an unknown status is not a
 * rejection, and it must not borrow the colour of a settled payout either.
 * Comparisons normalise for the same reason `isSettledWithdrawStatus` does —
 * legacy rows carry padded and mixed-case values.
 *
 * Text-only, with no badge fill, to match the sibling conversion-status column
 * in the same grid. `statusBadgeClass` in `WithdrawTable.tsx` owns the badge
 * palette for these same four states.
 */
export function withdrawStatusTextClass(status: unknown): string {
  if (isSettledWithdrawStatus(status)) return "text-green-600";

  const normalized = String(status ?? "")
    .trim()
    .toLowerCase();
  if (normalized === "pending") return "text-yellow-600";
  if (normalized === "awaiting_payout_details") return "text-orange-600";
  if (normalized === "rejected") return "text-red-600";
  // #3113: the bank sent the transfer back and the money is in the member's
  // balance again. Neither a refusal nor a payout, so its own tone.
  if (normalized === "returned") return "text-brand-700 dark:text-brand-400";
  return "text-gray-500 dark:text-gray-400";
}
