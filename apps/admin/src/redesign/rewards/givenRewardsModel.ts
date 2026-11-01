/**
 * Given rewards list filters (#4178).
 * Server: `GET /admin/rewards` (`kind`, `given_by`, `from`, `to`, `q`).
 */

import type { RewardHistoryKind } from "@/lib/api/adminModulesApi";

export type GivenRewardsKindFilter = "" | RewardHistoryKind;
export type GivenRewardsDateFilter = "" | "7d" | "30d" | "month";

export const GIVEN_REWARDS_KIND_OPTIONS: readonly {
  value: GivenRewardsKindFilter;
  label: string;
}[] = [
  { value: "", label: "All types" },
  { value: "prize", label: "Prizes" },
  { value: "giveaway", label: "Giveaways" },
  { value: "compensation", label: "Compensation" },
] as const;

export const GIVEN_REWARDS_DATE_OPTIONS: readonly {
  value: GivenRewardsDateFilter;
  label: string;
}[] = [
  { value: "", label: "All time" },
  { value: "7d", label: "Last 7 days" },
  { value: "30d", label: "Last 30 days" },
  { value: "month", label: "This month" },
] as const;

export const GIVEN_REWARDS_PAGE_SIZE = 20;
const GIVEN_REWARDS_SEARCH_MAX = 100;

const KIND_LABEL: Record<RewardHistoryKind, string> = {
  prize: "Prize",
  giveaway: "Giveaway",
  compensation: "Compensation",
};

export function rewardKindLabel(
  kind: RewardHistoryKind | null | undefined,
): string {
  if (!kind) return "—";
  return KIND_LABEL[kind];
}

/** ISO date (yyyy-mm-dd) for the API's inclusive `from` / `to`. */
function isoDate(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/**
 * Map the Date select to inclusive `from` / `to` (local calendar days).
 * Empty → no date params.
 */
export function dateFilterBounds(
  filter: GivenRewardsDateFilter,
  now: Date = new Date(),
): { from?: string; to?: string } {
  if (!filter) return {};
  const to = isoDate(now);
  if (filter === "7d") {
    const from = new Date(now);
    from.setDate(from.getDate() - 6);
    return { from: isoDate(from), to };
  }
  if (filter === "30d") {
    const from = new Date(now);
    from.setDate(from.getDate() - 29);
    return { from: isoDate(from), to };
  }
  // This month (local).
  const from = new Date(now.getFullYear(), now.getMonth(), 1);
  return { from: isoDate(from), to };
}

/** Trim and cap `q` to the server's 100-character limit. */
export function normalizeRewardSearch(raw: string): string | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  return trimmed.slice(0, GIVEN_REWARDS_SEARCH_MAX);
}
