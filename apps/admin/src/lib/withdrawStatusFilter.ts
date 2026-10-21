/**
 * Status values the withdraw list filter + dashboard deep-links share.
 *
 * `paid` was missing until #1351 even though it is a live terminal payout state
 * written by `PATCH /withdraw/:id/mark-paid`. Ops had no way to list the day's
 * manual payouts, and because the value was unknown to this parser the rows
 * carried the unrecognised-status badge — a correctly settled payout looked to
 * an operator exactly like a rejected one.
 *
 * The legacy `completed` spelling is deliberately NOT offered as a filter: it is
 * a data-quality artefact to be normalised, not a state to browse by.
 */
export const WITHDRAW_STATUS_FILTERS = [
  "pending",
  "awaiting_payout_details",
  "approved",
  "paid",
  "rejected",
  // #3113: a confirmed bank transfer the bank sent back (money back in Available).
  "returned",
] as const;

export type WithdrawStatusFilter = (typeof WITHDRAW_STATUS_FILTERS)[number];

const STATUS_LABEL: Record<WithdrawStatusFilter, string> = {
  pending: "Pending",
  awaiting_payout_details: "Awaiting details",
  approved: "Approved",
  paid: "Paid",
  rejected: "Rejected",
  returned: "Returned",
};

/** Select options for Withdraw Management — kept in sync with the parser. */
export const WITHDRAW_STATUS_FILTER_OPTIONS = [
  { value: "", label: "All statuses" },
  ...WITHDRAW_STATUS_FILTERS.map((value) => ({
    value,
    label: STATUS_LABEL[value],
  })),
] as const;

export function parseWithdrawStatusFilter(
  value: string | null | undefined,
): WithdrawStatusFilter | undefined {
  const normalized = value?.trim().toLowerCase();
  return WITHDRAW_STATUS_FILTERS.includes(normalized as WithdrawStatusFilter)
    ? (normalized as WithdrawStatusFilter)
    : undefined;
}

/**
 * True when a withdrawal's money has been sent.
 *
 * #1351: the "Total Withdrawn" tile matched `status === "approved"` exactly, so
 * a member settled through mark-paid (`paid`) showed 0.00 THB. That is the exact
 * figure support checks when a customer reports a missing payout, so the tile
 * confirmed the complaint instead of refuting it. Trims and lowercases for the
 * same reason the customer app does — legacy rows carry padded/mixed-case values.
 *
 * The vocabulary now comes from `@gogocash/contracts` rather than a literal
 * declared here. That literal was correct but UNFENCED: nothing compared it to
 * `WITHDRAW_SETTLED_STATUSES` in apps/api, so a fourth settled spelling added on
 * the API side would have turned nothing red in admin and this predicate would
 * have quietly under-reported settled payouts all over again.
 * `apps/api/src/withdraw/withdraw-status.contract-parity.spec.ts` now fences the
 * contracts copy against the API's.
 *
 * Deliberately still wider than `WITHDRAW_STATUS_FILTERS`: `completed` must be
 * READ as settled (legacy rows carry it) but must not be offered as a browsable
 * filter.
 */
export { isSettledWithdrawStatus } from "@gogocash/contracts";

/** Dashboard / KPI deep-link into Withdraw Management with an optional status filter. */
export function withdrawListHref(status?: WithdrawStatusFilter): string {
  if (!status) return "/withdraw";
  const params = new URLSearchParams({ status });
  return `/withdraw?${params.toString()}`;
}

/**
 * Write (or clear) the `status` query param while preserving other params.
 * Returns the path to pass to `router.replace`.
 */
export function withdrawPathWithStatus(
  currentSearch: string | URLSearchParams,
  status: WithdrawStatusFilter | undefined,
): string {
  const params =
    typeof currentSearch === "string"
      ? new URLSearchParams(
          currentSearch.startsWith("?")
            ? currentSearch.slice(1)
            : currentSearch,
        )
      : new URLSearchParams(currentSearch);
  if (status) params.set("status", status);
  else params.delete("status");
  const qs = params.toString();
  return qs ? `/withdraw?${qs}` : "/withdraw";
}

/** True when the URL has a `status` value that is not a known filter. */
export function hasInvalidWithdrawStatusParam(
  value: string | null | undefined,
): boolean {
  const raw = value?.trim();
  if (!raw) return false;
  return parseWithdrawStatusFilter(raw) === undefined;
}
