/**
 * Untagged orders redesign helpers (tab 18, #4203). Weekly report shapes from
 * `getUntaggedOrdersWeekly` — counts and shop names only; never order numbers
 * or member IDs.
 */
import type {
  UntaggedOrdersReport,
  UntaggedShopWeek,
  UntaggedWeek,
} from "@/lib/api/untaggedOrdersApi";

export type WeekOption = {
  week: string;
  label: string;
  startsOn: string;
  endsOn: string;
  total: number;
  inProgress: boolean;
};

/** Board wording for the trend against the previous week. */
export function againstWeekBefore(row: UntaggedShopWeek): string {
  if (row.previousCount === 0) return "None the week before";
  const diff = row.count - row.previousCount;
  if (diff > 0) return `Up ${diff} on the week before`;
  if (diff < 0) return `Down ${-diff} on the week before`;
  return "Same as the week before";
}

/** Amber fact when the shop is at or over the alert level. */
export function overAlertWords(
  count: number,
  threshold: number | null,
): string | null {
  if (threshold === null || count < threshold) return null;
  return "Over the alert level";
}

/** Alert level + email as read-only facts (decision 1 / #4201 later). */
export function alertFactsLine(report: UntaggedOrdersReport): string {
  const level = report.threshold
    ? `Alert level: ${report.threshold} untagged orders per shop in one week.`
    : "Alert level: not reported.";
  return `${level} Alert email: ${report.alertEnabled ? "on" : "off"}.`;
}

/** Week picker options, newest first (API order). */
export function weekOptions(weeks: readonly UntaggedWeek[]): WeekOption[] {
  return weeks.map((week) => ({
    week: week.week,
    startsOn: week.startsOn,
    endsOn: week.endsOn,
    total: week.total,
    inProgress: week.inProgress,
    label: week.inProgress ? `This week so far (${week.week})` : week.week,
  }));
}

export function findWeek(
  weeks: readonly UntaggedWeek[],
  weekId: string,
): UntaggedWeek | null {
  return weeks.find((week) => week.week === weekId) ?? null;
}

/** Shops for one week, highest count first. */
export function shopsForWeek(
  rows: readonly UntaggedShopWeek[],
  weekId: string,
): UntaggedShopWeek[] {
  return rows
    .filter((row) => row.week === weekId)
    .slice()
    .sort((a, b) => b.count - a.count || a.shop.localeCompare(b.shop));
}

export function shopsOverAlert(
  rows: readonly UntaggedShopWeek[],
  weekId: string,
  threshold: number | null,
): number {
  if (threshold === null) return 0;
  return shopsForWeek(rows, weekId).filter((row) => row.count >= threshold)
    .length;
}

/** The in-progress week, else the newest. */
export function defaultWeekId(weeks: readonly UntaggedWeek[]): string {
  const current = weeks.find((week) => week.inProgress);
  return current?.week ?? weeks[0]?.week ?? "";
}

/** Previous calendar week in the report (for the "last week" frame). */
export function previousWeek(
  weeks: readonly UntaggedWeek[],
  selected: UntaggedWeek | null,
): UntaggedWeek | null {
  if (!selected || weeks.length === 0) return null;
  const index = weeks.findIndex((week) => week.week === selected.week);
  if (index < 0 || index + 1 >= weeks.length) return null;
  return weeks[index + 1] ?? null;
}
