export function dailyBonusFilledSlotCount(input: {
  remainingToday: number;
  dailyCap: number;
}): number {
  const cap = input.dailyCap;
  const remaining = input.remainingToday;
  if (!Number.isFinite(cap) || cap <= 0) return 0;
  if (!Number.isFinite(remaining)) return 0;
  return Math.min(cap, Math.max(0, remaining));
}
