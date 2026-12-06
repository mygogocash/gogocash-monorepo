import { useSyncExternalStore } from "react";

import type { RecordCouponRedemptionInput } from "@/lib/api/couponInsightsApi";
import { describeError } from "../ui/errorCases";

/**
 * A redemption whose save got no clear answer (no answer, offline, a 5xx) may
 * have been recorded. Until the list is read again, the page keeps it as it
 * was sent: the fields stay locked, and only that same redemption can be sent
 * again, which the reference keeps from counting twice (#7483 review). It
 * lives outside the page, so leaving and coming back keeps it.
 */
const held = new Map<string, RecordCouponRedemptionInput>();
/**
 * A redemption the server turned away with a rate limit (429). It was not
 * recorded; on this visit the error line resends it on its own. Kept here
 * too, so a revisit still shows it and says it was not recorded, instead of
 * an empty form (#7483 review).
 */
const turnedAway = new Map<string, RecordCouponRedemptionInput>();
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

/** Called with a failed save: an unclear one holds the redemption it sent. */
export function noteRedemptionFailure(
  couponId: string,
  input: RecordCouponRedemptionInput,
  error: unknown,
): void {
  const { kind } = describeError(error, { op: "write" });
  // Each failure replaces what an earlier one of this redemption left.
  const hadTurnedAway = turnedAway.delete(couponId);
  if (kind === "rateLimited") {
    turnedAway.set(couponId, input);
    emit();
    return;
  }
  if (kind !== "noAnswer" && kind !== "offline" && kind !== "server") {
    if (hadTurnedAway) emit();
    return;
  }
  held.set(couponId, input);
  emit();
}

/** Called once the save is confirmed, or the list was read again. */
export function releaseRedemption(couponId: string): void {
  const a = held.delete(couponId);
  const b = turnedAway.delete(couponId);
  if (a || b) emit();
}

/** The admin set the turned-away redemption aside to record another. */
export function dropTurnedAway(couponId: string): void {
  if (turnedAway.delete(couponId)) emit();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useTurnedAwayRedemption(
  couponId: string,
): RecordCouponRedemptionInput | null {
  return useSyncExternalStore(
    subscribe,
    () => turnedAway.get(couponId) ?? null,
    () => null,
  );
}

export function useHeldRedemption(
  couponId: string,
): RecordCouponRedemptionInput | null {
  return useSyncExternalStore(
    subscribe,
    () => held.get(couponId) ?? null,
    () => null,
  );
}
