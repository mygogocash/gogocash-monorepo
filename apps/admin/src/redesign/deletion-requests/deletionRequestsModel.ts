import type { AccountDeletionRequest } from "@/lib/api/accountDeletionRequestsApi";

import type { StatusTone } from "../ui/statusTones";

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The page that reviews one request: the member's deletion. The classic member
 * page reads `tab=deleteData` (its Delete user data tab); the redesigned one
 * reads `section=delete`. `from` names this list as the member's origin: the
 * delete section's back link opens the member hub, and the hub's back link
 * comes here. The classic page does not know this origin, so it shows its
 * usual breadcrumb (review r1 on #8892, L3).
 */
export function reviewHref(memberId: string): string {
  const query = new URLSearchParams({
    from: "deletion-requests",
    section: "delete",
    tab: "deleteData",
  });
  return `/withdraw/${encodeURIComponent(memberId)}?${query.toString()}`;
}

/** The words that name a member: their username, else their email, else their ID. */
export function memberName(row: AccountDeletionRequest): string {
  const username = row.username?.trim();
  if (username) return username;
  const email = row.email?.trim();
  if (email) return email;
  return `Member ${row._id}`;
}

export type TimeLeft = { label: string; tone: StatusTone };

/**
 * How long until the nightly purge deletes the account, in whole days rounded
 * up: "Due now" once the date has passed, as the next nightly run deletes it.
 * Seven days or fewer reads as a warning. Null when there is no readable date.
 */
export function timeLeft(
  scheduledFor: string | null | undefined,
  now: number,
): TimeLeft | null {
  const due = scheduledFor ? Date.parse(scheduledFor) : Number.NaN;
  if (!Number.isFinite(due)) return null;
  if (due <= now) return { label: "Due now", tone: "danger" };
  const days = Math.ceil((due - now) / DAY_MS);
  return {
    label: days === 1 ? "1 day left" : `${days} days left`,
    tone: days <= 7 ? "warning" : "neutral",
  };
}

/** The header's count: "1 request", "12 requests", "500+ requests" when cut. */
export function requestCount(total: number, truncated: boolean): string {
  if (truncated) return `${total}+ requests`;
  return total === 1 ? "1 request" : `${total} requests`;
}
