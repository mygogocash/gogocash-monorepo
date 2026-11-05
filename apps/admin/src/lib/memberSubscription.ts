import type { Subscription } from "@/types/adminModules";

/**
 * The one subscription a member page shows for a member (#5514): their
 * active one, else their paused one (so Resume stays in reach on the
 * Benefits page), else their newest. The list reads newest first, so the
 * first row can be a cancelled subscription while an older one is still
 * live.
 */
export function memberSubscriptionOf(
  rows: readonly Subscription[] | undefined,
  userId: string,
): Subscription | null {
  const own = (rows ?? []).filter((row) => row.userId === userId);
  return (
    own.find((row) => row.status === "active") ??
    own.find((row) => row.status === "paused") ??
    own[0] ??
    null
  );
}
