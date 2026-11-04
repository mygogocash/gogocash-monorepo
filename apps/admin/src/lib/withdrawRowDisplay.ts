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
import { formatDate, formatDateTime } from "@/lib/dateFormat";
import {
  bangkokDayKey,
  bangkokDayStartUtcMs,
  type WithdrawRejectionCode,
} from "@gogocash/contracts";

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

/** The rejection code the payout-details expiry job writes (#3473). */
const PAYOUT_DETAILS_EXPIRED_CODE: WithdrawRejectionCode =
  "payout_details_expired";

/**
 * The one line an operator reads on a request the expiry job ended (#3473). No
 * admin refused it, and the full amount is back in the member's balance.
 */
export const PAYOUT_DETAILS_EXPIRED_EXPLANATION =
  "Ended automatically: the member did not update their bank details within 15 days. The full amount is back in their balance.";

/**
 * True when the expiry job, not an admin, ended this request (#3473). Only a
 * rejection carries the code, and the status is normalised as the other
 * predicates in this file normalise it.
 */
export function isPayoutDetailsExpired(
  status: unknown,
  rejectionCode: unknown,
): boolean {
  const normalized = String(status ?? "")
    .trim()
    .toLowerCase();
  return (
    normalized === "rejected" && rejectionCode === PAYOUT_DETAILS_EXPIRED_CODE
  );
}

/**
 * The status word an operator reads for a request. A request the expiry job ended
 * reads "Expired"; every other status keeps its stored word (#3473).
 */
export function withdrawStatusLabel(
  status: unknown,
  rejectionCode?: unknown,
): string {
  if (isPayoutDetailsExpired(status, rejectionCode)) return "Expired";
  return String(status ?? "");
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** A stored date, or null when it is missing or unreadable. */
function readStoredDate(value: unknown): Date | null {
  if (!value) return null;
  const date = new Date(value as string | Date);
  return Number.isNaN(date.getTime()) ? null : date;
}

type PayoutDetailsClock = {
  /** When the member was asked, as the admin prints a time: "13/10/2026 20:10". */
  asked: string | null;
  /** The day the member was asked: "13/10/2026". */
  askedDay: string | null;
  /**
   * The last day the member can update on, and the countdown to it. Null while
   * no deadline is stored: nothing is computed in its place.
   */
  deadline: { lastDay: string; countdown: string } | null;
};

/**
 * The last day a stored deadline leaves the member, and the countdown to it,
 * both on the Bangkok calendar. The job stores the first instant after the last
 * day, so the last day is read 1 ms before it, as the member's notice reads it.
 */
function storedDeadline(
  expiresAt: Date,
  now: Date,
): PayoutDetailsClock["deadline"] {
  const lastInstant = new Date(expiresAt.getTime() - 1);
  const lastDay = bangkokDayKey(lastInstant, { format: "DD/MM/YYYY" });
  const lastDayStart = bangkokDayStartUtcMs(lastInstant);
  const today = bangkokDayStartUtcMs(now);
  if (lastDay === null || lastDayStart === null || today === null) {
    return null;
  }
  const days = Math.round((lastDayStart - today) / DAY_MS);
  const countdown =
    days < 0
      ? "Deadline passed"
      : days === 0
        ? "Expires today"
        : `Expires in ${days} ${days === 1 ? "day" : "days"}`;
  return { lastDay, countdown };
}

/**
 * When the member was asked to update their bank details, and the last day they
 * can do it on (#3473), for the Withdraw list and modal.
 *
 * The last day comes only from the deadline the daily expiry job stored, never
 * from the ask plus 15 days: the job stamps it at its first run after the ask,
 * restarts it when a notice did not go out, and never stamps one for a member it
 * cannot email (founder option B). With no stored deadline there is no date and
 * no countdown.
 *
 * The ask prints in local time, as the admin prints every other time. Callers
 * pick the statuses that show this: a member's fix and an admin's decision leave
 * both dates on the row. Null when the row has neither date.
 */
export function payoutDetailsClock(
  row: {
    payout_correction_requested_at?: string | Date | null;
    payout_correction_expires_at?: string | Date | null;
  },
  now: Date = new Date(),
): PayoutDetailsClock | null {
  const asked = readStoredDate(row.payout_correction_requested_at);
  const expiresAt = readStoredDate(row.payout_correction_expires_at);
  if (!asked && !expiresAt) return null;
  return {
    asked: asked ? formatDateTime(asked, { seconds: false }) : null,
    askedDay: asked ? formatDate(asked) : null,
    deadline: expiresAt ? storedDeadline(expiresAt, now) : null,
  };
}
