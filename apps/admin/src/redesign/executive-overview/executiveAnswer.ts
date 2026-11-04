/**
 * The Executive overview's shape check on `GET /admin/dashboard/insights`.
 * Page 7's `readDashboardAnswer` checks the blocks the Platform dashboard
 * reads; this page also reads the month bundle, the registrations and the
 * risks, so a broken one of those shows "Could not load" (board 1D), never
 * a page that throws while it draws. Blocks the page does not read are not
 * checked.
 */
import type { AdminV2DashboardInsightsAnswer } from "@/lib/api/adminV2MoneyHomeApi";

import {
  DASHBOARD_ANSWER_INCOMPLETE,
  readDashboardAnswer,
} from "../dashboard/dashboardAnswer";

type Fields = Record<string, unknown>;

function isRecord(value: unknown): value is Fields {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isAbsent(value: unknown): boolean {
  return value === undefined || value === null;
}

function isList(value: unknown, each: (item: unknown) => boolean): boolean {
  return Array.isArray(value) && value.every(each);
}

/** The month chart: absent, or months with a list of numbers per series. */
function isMonthBundle(statistics: unknown): boolean {
  if (!isRecord(statistics)) return true;
  const { month } = statistics;
  return (
    isAbsent(month) ||
    (isRecord(month) &&
      Array.isArray(month.categories) &&
      isList(
        month.series,
        (series) =>
          isRecord(series) &&
          typeof series.name === "string" &&
          Array.isArray(series.data),
      ))
  );
}

/** New members: absent, or a list of days. */
function isGrowth(value: unknown): boolean {
  return (
    isAbsent(value) ||
    (isRecord(value) && isList(value.registrations, isRecord))
  );
}

/** Risks: absent, or each with the words the page draws. */
function isAlerts(value: unknown): boolean {
  return (
    value === undefined ||
    isList(
      value,
      (alert) =>
        isRecord(alert) &&
        typeof alert.id === "string" &&
        typeof alert.title === "string" &&
        typeof alert.body === "string",
    )
  );
}

/** The answer as it came, or the error the page shows in its place. */
export function readExecutiveAnswer(
  value: unknown,
): AdminV2DashboardInsightsAnswer {
  const answer = readDashboardAnswer(value);
  const fields = answer as unknown as Fields;
  if (
    !isMonthBundle(fields.statistics) ||
    !isGrowth(fields.growth) ||
    !isAlerts(fields.alerts)
  ) {
    throw new Error(DASHBOARD_ANSWER_INCOMPLETE);
  }
  return answer;
}
