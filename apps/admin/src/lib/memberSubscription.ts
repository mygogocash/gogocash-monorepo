import type { Subscription } from "@/types/adminModules";

/**
 * The one subscription a member page shows for a member: their active one,
 * else their newest (#5514). The list reads newest first, so the first row
 * can be a cancelled subscription while an older one is still active.
 */
export function memberSubscriptionOf(
  rows: readonly Subscription[] | undefined,
  userId: string,
): Subscription | null {
  const own = (rows ?? []).filter((row) => row.userId === userId);
  return own.find((row) => row.status === "active") ?? own[0] ?? null;
}
