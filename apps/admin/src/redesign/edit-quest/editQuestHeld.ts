import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { useCallback, useSyncExternalStore } from "react";

import { questListQueryKey } from "@/lib/query/questQueries";
import type { ResponseQuestDate } from "@/types/quest";

import { describeError, errorFacts } from "../ui/errorCases";
import { isRefusal } from "../ui/refusal";
import { questMoved } from "./editQuestModel";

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

/**
 * True for a 409 that says the save was built on an older copy
 * (QUEST_CONFIG_REVISION_CONFLICT). Other 409s, such as settings frozen once
 * the quest started, refuse the change itself: removing it is enough, and no
 * read is needed (#7485 review).
 */
export function isRevisionConflict(error: unknown): boolean {
  return (
    describeError(error, { op: "write" }).kind === "conflict" &&
    errorFacts(error).code === "QUEST_CONFIG_REVISION_CONFLICT"
  );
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

/**
 * Held saves whose resend the server refused (403, or a 409 revision
 * conflict). Kept with the hold, not
 * the page, so leaving and coming back never offers the refused send again;
 * Check stays (#7485 review).
 */
const refusedResends = new WeakSet<HeldWrite>();

/** True when sending this held save again was refused by the server. */
export function resendRefused(write: HeldWrite | null): boolean {
  return write !== null && refusedResends.has(write);
}

/** Called with a failed save: an unclear one holds the write it sent. */
export function noteWriteFailure(
  questId: string,
  write: HeldWrite,
  error: unknown,
): void {
  const holding = held.get(questId);
  // A resend refused (403) or refused as built on an older copy (409
  // revision conflict) cannot go through by sending it again: remember it
  // with the held save, so Send again goes and Check stays (#7489 review).
  if (holding && (isRefusal(error) || isRevisionConflict(error))) {
    refusedResends.add(holding);
    emit();
    return;
  }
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

/**
 * Saves a Check could not settle: General's picture landed, but the page
 * cannot tell whose; or Rewards found newer, different terms. The change and
 * the doubt stay until the admin starts again from the latest, across
 * remounts (#7484 review; #7489 security review); no read can settle it.
 * Kept per step, so one step's doubt never shows on another.
 */
const unsure = new Map<string, HeldWrite>();

function unsureKey(questId: string, step: HeldWrite["step"]): string {
  return `${questId}:${step}`;
}

export function noteUnsure(questId: string, write: HeldWrite): void {
  unsure.set(unsureKey(questId, write.step), write);
  emit();
}

export function clearUnsure(
  questId: string,
  step: HeldWrite["step"] = "general",
): void {
  if (unsure.delete(unsureKey(questId, step))) emit();
}

export function useUnsureWrite(
  questId: string,
  step: HeldWrite["step"] = "general",
): HeldWrite | null {
  return useSyncExternalStore(
    subscribe,
    () => unsure.get(unsureKey(questId, step)) ?? null,
    () => null,
  );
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
const unread = new WeakMap<QueryClient, Map<string, UnreadMark>>();

/**
 * The list query when the read was lost, how many reads it had made, and the
 * save's own answer when there was one: then only a read that holds the quest
 * at least as new as that answer ends the mark, so a second stale read keeps
 * every write off too (#7485 review).
 */
type UnreadMark = {
  query: unknown;
  reads: number;
  saved: ResponseQuestDate | null;
};

function listQuery(queryClient: QueryClient) {
  return queryClient
    .getQueryCache()
    .find({ queryKey: questListQueryKey, exact: true });
}

export function noteUnread(
  queryClient: QueryClient,
  questId: string,
  saved: ResponseQuestDate | null = null,
): void {
  const quests = unread.get(queryClient) ?? new Map<string, UnreadMark>();
  unread.set(queryClient, quests);
  const query = listQuery(queryClient);
  quests.set(questId, {
    query,
    reads: query?.state.dataUpdateCount ?? 0,
    saved,
  });
  emit();
}

function needsRead(queryClient: QueryClient, questId: string): boolean {
  const noted = unread.get(queryClient)?.get(questId);
  if (noted === undefined) return false;
  const query = listQuery(queryClient);
  if (noted.saved !== null) {
    const rows = query?.state.data as ResponseQuestDate[] | undefined;
    const row = rows?.find((item) => item._id === questId);
    return row === undefined || questMoved(row, noted.saved);
  }
  const reads = query?.state.dataUpdateCount ?? 0;
  // The list query can be dropped and made again, its count back at 0: a
  // new query that has read once has read after the loss (#7484 review).
  return query === noted.query ? reads <= noted.reads : reads === 0;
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

/**
 * The save's own answer while the quest is still unread, or null. When the
 * read after a save leaves the quest out of the list, the page keeps
 * drawing this confirmed copy, with every write off, until a read has it
 * (#7485 review).
 */
export function useUnreadSaved(questId: string): ResponseQuestDate | null {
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
    () =>
      needsRead(queryClient, questId)
        ? (unread.get(queryClient)?.get(questId)?.saved ?? null)
        : null,
    () => null,
  );
}

/** Why the page shows a save's own answer, and what to do before the next change. */
export function unreadWords(listCameBack: boolean): string {
  return listCameBack
    ? "The quest just read does not show this save yet, so the page shows what the save answered. Read it again before the next change."
    : "The quest could not be read again, so the page shows what the save answered. Read it again before the next change.";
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

/**
 * How many times the quest list has come back with data. A Check or Reload
 * the server refused records this count; once a later read lands, access is
 * back, so Check and Reload return. Sending again stays as it was, and the
 * held save stays held until a Check settles it (#7485 review).
 */
export function useQuestListReads(): number {
  const queryClient = useQueryClient();
  const subscribe = useCallback(
    (onChange: () => void) => queryClient.getQueryCache().subscribe(onChange),
    [queryClient],
  );
  return useSyncExternalStore(subscribe, () => questListReads(queryClient));
}

/** The same count, read now (after an await, say). */
export function questListReads(queryClient: QueryClient): number {
  return queryClient.getQueryState(questListQueryKey)?.dataUpdateCount ?? 0;
}

/** The rows a read made now returned, or null when none came back. */
export async function readQuestsAgain(
  queryClient: QueryClient,
): Promise<ResponseQuestDate[] | null> {
  return (await readQuests(queryClient)).rows;
}
