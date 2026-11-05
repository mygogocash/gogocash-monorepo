/**
 * The shape check the Platform dashboard runs on `GET /admin/dashboard/insights`
 * before it shows anything. The typed client (#4378) hands the body over as
 * it came; the classic client's decoder refused a bad one. This keeps that
 * rule for the blocks this page reads, so a missing block or a figure that
 * is not a number shows the page's error state, never "NaN%" or a broken
 * page. Blocks the page does not read are not checked.
 */
import type { AdminV2DashboardInsightsAnswer } from "@/lib/api/adminV2MoneyHomeApi";

export const DASHBOARD_ANSWER_INCOMPLETE =
  "The platform numbers came back incomplete, so none are shown.";

type Fields = Record<string, unknown>;

function isRecord(value: unknown): value is Fields {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function numbers(value: Fields, keys: readonly string[]): boolean {
  return keys.every((key) => isNumber(value[key]));
}

function isList(value: unknown, each: (item: unknown) => boolean): boolean {
  return Array.isArray(value) && value.every(each);
}

/** Absent on a server from before #4416, else a list. */
function isOptionalList(
  value: unknown,
  each: (item: unknown) => boolean,
): boolean {
  return value === undefined || isList(value, each);
}

/** One currency's money: its code, and a sale and a payout that are numbers. */
function isMoneyLine(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value.currency === "string" &&
    numbers(value, ["gmv", "payout"])
  );
}

function isKpiSnapshot(value: unknown): boolean {
  return (
    isRecord(value) &&
    numbers(value, [
      "conversionCount",
      "conversionTotalSaleAmount",
      "conversionTotalPayout",
    ])
  );
}

function isKpis(value: unknown): boolean {
  return (
    isRecord(value) &&
    isKpiSnapshot(value.current) &&
    (value.prior === null || isKpiSnapshot(value.prior)) &&
    isNumber(value.newUsersInPeriod) &&
    (value.priorNewUsersInPeriod === undefined ||
      value.priorNewUsersInPeriod === null ||
      isNumber(value.priorNewUsersInPeriod))
  );
}

function isPeriod(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value.from === "string" &&
    typeof value.to === "string"
  );
}

/** The day chart: absent, or dates with a list of numbers per series. */
function isStatistics(value: unknown): boolean {
  if (value === undefined || value === null) return true;
  if (!isRecord(value)) return false;
  const { day } = value;
  return (
    day === undefined ||
    (isRecord(day) &&
      Array.isArray(day.categories) &&
      isList(
        day.series,
        (series) =>
          isRecord(series) &&
          typeof series.name === "string" &&
          Array.isArray(series.data),
      ))
  );
}

function isTopOffer(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value.offerName === "string" &&
    typeof value.networkId === "string" &&
    numbers(value, ["conversions", "payout"]) &&
    isOptionalList(value.moneyByCurrency, isMoneyLine)
  );
}

function isNetwork(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value.networkName === "string" &&
    typeof value.networkId === "string" &&
    numbers(value, ["conversions", "payout"]) &&
    isOptionalList(value.moneyByCurrency, isMoneyLine)
  );
}

/** One currency's requests waiting on member bank details (#4965). */
function isAwaitingLine(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value.currency === "string" &&
    numbers(value, ["count", "total"])
  );
}

/**
 * What "Needs you today" reads: the waiting withdrawals and (#4965) the
 * requests waiting on member bank details, null when the server could not
 * total them and absent on a server from before #4965.
 */
function isWithdrawals(value: Fields): boolean {
  const {
    withdrawByStatus,
    withdrawMetrics,
    withdrawQueue,
    awaitingPayoutDetailsByCurrency,
  } = value;
  return (
    isRecord(withdrawByStatus) &&
    isRecord(withdrawByStatus.pending) &&
    numbers(withdrawByStatus.pending, ["count", "total"]) &&
    isRecord(withdrawMetrics) &&
    isNumber(withdrawMetrics.pendingOver48hCount) &&
    (withdrawQueue === undefined ||
      withdrawQueue === null ||
      isRecord(withdrawQueue)) &&
    (awaitingPayoutDetailsByCurrency === null ||
      isOptionalList(awaitingPayoutDetailsByCurrency, isAwaitingLine))
  );
}

/** The answer as it came, or the error the page shows in its place. */
export function readDashboardAnswer(
  value: unknown,
): AdminV2DashboardInsightsAnswer {
  const valid =
    isRecord(value) &&
    (value.lastUpdated === undefined ||
      typeof value.lastUpdated === "string") &&
    isPeriod(value.period) &&
    isKpis(value.kpis) &&
    isOptionalList(value.currencyBreakdown, isMoneyLine) &&
    (value.priorCurrencyBreakdown === null ||
      isOptionalList(value.priorCurrencyBreakdown, isMoneyLine)) &&
    isList(value.topOffers, isTopOffer) &&
    isList(value.networkBreakdown, isNetwork) &&
    isStatistics(value.statistics) &&
    isWithdrawals(value);
  if (!valid) throw new Error(DASHBOARD_ANSWER_INCOMPLETE);
  return value as unknown as AdminV2DashboardInsightsAnswer;
}
