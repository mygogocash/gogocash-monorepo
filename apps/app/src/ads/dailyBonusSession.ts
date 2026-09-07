import type { MobileSessionIdentity } from "@mobile/auth/session";

export function isDailyBonusPlayable(
  identity: MobileSessionIdentity | null | undefined,
): identity is MobileSessionIdentity & { accountId: string } {
  return Boolean(identity?.accountId?.trim());
}

export function isDailyBonusIdentityCurrent(
  current: MobileSessionIdentity | null | undefined,
  started: MobileSessionIdentity,
): boolean {
  const currentId = current?.accountId?.trim() ?? "";
  const startedId = started.accountId?.trim() ?? "";
  return Boolean(currentId) && currentId === startedId;
}

export function isDailyBonusWatchable(input: {
  playable: boolean;
  remainingToday: number | null;
  unavailable: boolean;
}): boolean {
  if (!input.playable || input.unavailable) return false;
  if (input.remainingToday === null) return false;
  return input.remainingToday > 0;
}
