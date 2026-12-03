import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { useCallback, useSyncExternalStore } from "react";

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

/**
 * The held save's own notice, with its Check, stays up unless the latest
 * failure is itself unclear, whose error line already offers Check. A
 * refused or rate-limited resend leaves the first save just as unknown
 * (#7489 review).
 */
export function heldNoticeShown(error: unknown): boolean {
  return error === null || error === undefined || !mayHaveSaved(error);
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
 * Quests whose last save answered but could not be read afterwards, with the
 * list's read count at that moment. Until a later read of the list comes
 * back, every write on the quest stays off, across steps and remounts
 * (#7484 review): the next save would be built on a copy the page has not
 * seen. Any read that comes back ends it, the page's own read on a revisit
 * included. Kept per query client, so one cache never answers for another.
 */
const unread = new WeakMap<QueryClient, Map<string, number>>();

function listReads(queryClient: QueryClient): number {
  return queryClient.getQueryState(questListQueryKey)?.dataUpdateCount ?? 0;
}

export function noteUnread(queryClient: QueryClient, questId: string): void {
  const quests = unread.get(queryClient) ?? new Map<string, number>();
  unread.set(queryClient, quests);
  quests.set(questId, listReads(queryClient));
  emit();
}

function needsRead(queryClient: QueryClient, questId: string): boolean {
  const noted = unread.get(queryClient)?.get(questId);
  return noted !== undefined && listReads(queryClient) <= noted;
}

export function useNeedsRead(questId: string): boolean {
  const queryClient = useQueryClient();
  const watch = useCallback(
    (listener: () => void) => {
      const off = subscribe(listener);
      const offCache = queryClient.getQueryCache().subscribe(listener);
      return () => {
        off();
        offCache();
      };
    },
    [queryClient],
  );
  return useSyncExternalStore(
    watch,
    () => needsRead(queryClient, questId),
    () => false,
  );
}

/** What a read of the quest list made now returned, or why none came back. */
export type QuestRead =
  { rows: ResponseQuestDate[]; error: null } | { rows: null; error: unknown };

/**
 * Reads the quest list again. A failed read keeps its error, so a refusal
 * can be shown in the server's words; a read the browser held while offline
 * resolves without reading (#7481 review) and counts as none.
 */
export async function readQuests(queryClient: QueryClient): Promise<QuestRead> {
  const before =
    queryClient.getQueryState(questListQueryKey)?.dataUpdateCount ?? 0;
  try {
    await queryClient.invalidateQueries(
      { queryKey: questListQueryKey, exact: true },
      { throwOnError: true },
    );
  } catch (error) {
    return { rows: null, error };
  }
  const after =
    queryClient.getQueryState<ResponseQuestDate[]>(questListQueryKey);
  if (!after?.data || after.dataUpdateCount <= before) {
    return { rows: null, error: null };
  }
  return { rows: after.data, error: null };
}

/** The rows a read made now returned, or null when none came back. */
export async function readQuestsAgain(
  queryClient: QueryClient,
): Promise<ResponseQuestDate[] | null> {
  return (await readQuests(queryClient)).rows;
}
