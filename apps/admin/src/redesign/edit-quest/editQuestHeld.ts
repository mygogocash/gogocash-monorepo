import type { QueryClient } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";

import { questListQueryKey } from "@/lib/query/questQueries";
import type { ResponseQuestDate } from "@/types/quest";

import { describeError } from "../ui/errorCases";

/**
 * A quest save that got no clear answer (no answer, offline, a 5xx) may have
 * been stored. Until a read made after it settles the outcome, the page keeps
 * that save as it was sent: every write on the quest stays off, the fields
 * show exactly what was sent, and only that same save can go again, under
 * the same request key (#7484 review). It lives outside the page, so leaving
 * and coming back keeps it.
 */
export type HeldWrite<Draft = unknown> = {
  /** Which step sent it. */
  step: "general" | "tasks" | "rewards";
  /** The quest the save was built on: its revisions went with it. */
  base: ResponseQuestDate;
  /** The step's draft, as sent. */
  draft: Draft;
};

const held = new Map<string, HeldWrite>();
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

/** True for a failure that may still have saved: hold the write. */
function mayHaveSaved(error: unknown): boolean {
  const { kind } = describeError(error, { op: "write" });
  return kind === "noAnswer" || kind === "offline" || kind === "server";
}

/** Called with a failed save: an unclear one holds the write it sent. */
export function noteWriteFailure(
  questId: string,
  write: HeldWrite,
  error: unknown,
): void {
  if (!mayHaveSaved(error)) return;
  // A fresh copy each time: a check that began before this failure holds
  // the older copy, so it cannot release this one.
  held.set(questId, { ...write });
  emit();
}

/**
 * Releases the hold, but only the one the caller settled: a read that began
 * before a newer unclear save must not release that newer one.
 */
export function releaseWrite(questId: string, write: HeldWrite): void {
  if (held.get(questId) === write && held.delete(questId)) emit();
}

/** A save that answered settles whatever was held for the quest. */
export function settleWrites(questId: string): void {
  if (held.delete(questId)) emit();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useHeldWrite(questId: string): HeldWrite | null {
  return useSyncExternalStore(
    subscribe,
    () => held.get(questId) ?? null,
    () => null,
  );
}

/**
 * Reads the quest list again and hands back what a read made now returned,
 * or null when none came back: a failed read, or one the browser held while
 * offline (a held refetch resolves without reading, #7481 review).
 */
export async function readQuestsAgain(
  queryClient: QueryClient,
): Promise<ResponseQuestDate[] | null> {
  const before =
    queryClient.getQueryState(questListQueryKey)?.dataUpdateCount ?? 0;
  try {
    await queryClient.invalidateQueries(
      { queryKey: questListQueryKey, exact: true },
      { throwOnError: true },
    );
  } catch {
    return null;
  }
  const after =
    queryClient.getQueryState<ResponseQuestDate[]>(questListQueryKey);
  return after && after.dataUpdateCount > before ? (after.data ?? null) : null;
}
