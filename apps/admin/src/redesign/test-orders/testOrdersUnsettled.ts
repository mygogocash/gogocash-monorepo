import { useSyncExternalStore } from "react";

import { describeError } from "../ui/errorCases";

/**
 * A write that got no clear answer (no answer, offline, a 5xx) may have been
 * saved, and the record POST has no idempotency key, so a second press could
 * add the order twice. Writes stay off until the log is read again (#7481
 * review). The flag lives outside the page, so leaving and coming back does
 * not turn writes back on.
 */
let unsettled = false;
/** Which write had no clear answer, so the recovery words name what to check. */
export type UnsettledWrite = "record" | "result" | "either";
let unsettledWrite: UnsettledWrite = "either";
const listeners = new Set<() => void>();

function emit(next: boolean): void {
  if (unsettled === next) return;
  unsettled = next;
  for (const listener of listeners) listener();
}

/** True when the write may have been saved: the server never said it did nothing. */
function isUnclearOutcome(error: unknown): boolean {
  const { kind } = describeError(error, { op: "write" });
  return kind === "noAnswer" || kind === "offline" || kind === "server";
}

/** Called with a write's failure: an unclear one keeps writes off. */
export function noteWriteFailure(
  error: unknown,
  write: "record" | "result",
): void {
  if (!isUnclearOutcome(error)) return;
  // Two unclear writes of different kinds: check for either.
  unsettledWrite = unsettled && unsettledWrite !== write ? "either" : write;
  emit(true);
}

/** The write that had no clear answer, or "either" when there were two kinds. */
export function unsettledWriteKind(): UnsettledWrite {
  return unsettledWrite;
}

/** Called after the log was read again successfully. */
export function settleWrites(): void {
  unsettledWrite = "either";
  emit(false);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useUnsettledWrites(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => unsettled,
    () => false,
  );
}
