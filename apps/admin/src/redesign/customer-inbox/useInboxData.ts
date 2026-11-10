"use client";

import {
  SUPPORT_CHAT_PAGE_DEFAULT,
  SUPPORT_CHAT_PAGE_MAX,
} from "@gogocash/contracts";
import {
  keepPreviousData,
  useInfiniteQuery,
  useIsMutating,
  useQuery,
  useQueryClient,
  type InvalidateQueryFilters,
  type Query,
  type QueryClient,
  type QueryKey,
} from "@tanstack/react-query";

import {
  getInboxNotes,
  getInboxThread,
  getInboxThreads,
  getSavedReplies,
} from "@/lib/api/adminV2SettingsInboxStoreApi";
import {
  getCustomerInboxSummary,
  getFeatureStatus,
} from "@/lib/api/adminV2SharedApi";
import { retryOnlyTransient } from "@/lib/query/queryClient";

import { isRefusal } from "../ui/refusal";
import {
  isSearchTimeout,
  isWithheld,
  listFilters,
  notesReady,
  type InboxView,
} from "./inboxModel";

const ROOT = ["admin-v2", "customer-inbox"] as const;

const inboxKeys = {
  list: (view: InboxView, search: string) =>
    [...ROOT, "list", view, search] as const,
  // The view is in the key only so that a view change reads the counts
  // again (review r4, L3): the read itself never sends it.
  summary: (view: InboxView) => [...ROOT, "summary", view] as const,
  thread: (threadId: string) => [...ROOT, "thread", threadId] as const,
  notes: (userId: string) => [...ROOT, "notes", userId] as const,
};

/** The search in a list key (`inboxKeys.list`). */
function searchInKey(queryKey: QueryKey): string {
  const search = queryKey[4];
  return typeof search === "string" ? search : "";
}

/** What a read's state needs to say how it last ended. */
type ReadState = { status: string; data: unknown; error: unknown };

/**
 * A read that failed before it ever answered. Reading it again puts it back
 * to Loading for every try (it has no data to keep), so a poll would turn
 * board 1L or "Could not load this chat" into Loading and back, drop focus
 * from Try again, and say the failure again each time (review r5, M1).
 */
function failedFirstRead(state: ReadState): boolean {
  return state.status === "error" && state.data === undefined;
}

/**
 * A list read that waits for the admin, never read again by a poll or by the
 * re-read after a change: a first read that failed (board 1L), a refusal
 * (the same read gets the same answer), or a search past the server's time
 * cap. It stays as it is until Try again or Refresh list, or until the words
 * or the view change (review r3, M1; r4, M1, L2; r5, M1).
 */
function listWaits(state: ReadState, search: string): boolean {
  return (
    failedFirstRead(state) ||
    isRefusal(state.error) ||
    isSearchTimeout(state.error, search)
  );
}

/**
 * Every change the page makes shares this key, so one runs at a time across
 * the page and across remounts (`useIsMutating`, not a state flag).
 */
export const INBOX_WRITE_KEY = [...ROOT, "write"] as const;

/** The list re-reads every 15 s; an open chat every 10 s. */
const LIST_POLL_MS = 15_000;
const THREAD_POLL_MS = 10_000;

/**
 * A search that fails with a 5xx or on the network gets one more try, half a
 * second later. Each try is a logged read the server may run for its whole
 * 5 s cap, so the list says why close to that cap, not after 4 tries and
 * about 7 s of "Loading chats" (review r4, L1).
 */
const SEARCH_RETRIES = 1;
const SEARCH_RETRY_MS = 500;

/** The chat list for a view and a search, newest first, 30 a page. */
export function useInboxList(view: InboxView, search: string) {
  return useInfiniteQuery({
    queryKey: inboxKeys.list(view, search),
    queryFn: ({ pageParam }) =>
      getInboxThreads({
        ...listFilters(view, search),
        limit: SUPPORT_CHAT_PAGE_DEFAULT,
        ...(pageParam ? { cursor: pageParam } : {}),
      }),
    initialPageParam: "",
    getNextPageParam: (page) => page.next_cursor ?? undefined,
    refetchOnMount: "always",
    // A search past the server's time cap is its answer, not a fault that
    // clears: each try runs another 5 s scan. It is sent once (review r3,
    // M1). The plain list keeps the app's rule.
    retry: (count, error) =>
      search
        ? count < SEARCH_RETRIES &&
          !isSearchTimeout(error, search) &&
          retryOnlyTransient(count, error)
        : retryOnlyTransient(count, error),
    // Only for a search: the plain list keeps the app's wait.
    ...(search ? { retryDelay: SEARCH_RETRY_MS } : {}),
    // Polling an infinite query re-reads every loaded page, so it polls only
    // while one page is loaded. A read that waits for the admin (`listWaits`)
    // is not polled; for a search past the time cap the list column says so
    // (review r4, M1; r5, M1).
    refetchInterval: (query) => {
      if (listWaits(query.state, search)) return false;
      return (query.state.data?.pages.length ?? 1) > 1 ? false : LIST_POLL_MS;
    },
    refetchIntervalInBackground: false,
  });
}

/**
 * The count on All (#4709): every chat in the admin's markets. It does not
 * carry the search yet. Since #4273 slice 3 the API logs a searched
 * `/summary` read as it logs the list's search (the members it matched,
 * never the words), so sending the search here is the page's step (#4275).
 *
 * It is read when the page opens, on a view change and after a change, never
 * on the list's 15 s poll: each read runs five counts, and for a country or
 * region admin each count joins users (support-inbox.service.ts, review r4,
 * L3).
 */
export function useInboxSummary(view: InboxView) {
  return useQuery({
    queryKey: inboxKeys.summary(view),
    queryFn: () => getCustomerInboxSummary(),
    refetchOnMount: "always",
    staleTime: 0,
    // All keeps its count while the new view's read runs.
    placeholderData: keepPreviousData,
  });
}

/** Whether in-app chat is on (`support_chat`, #4455). */
export function useInAppChatOn(): boolean | null {
  const query = useQuery({
    queryKey: [...ROOT, "feature-status"],
    queryFn: getFeatureStatus,
    refetchOnMount: "always",
  });
  const entry = query.data?.features.find(
    (feature) => feature.key === "support_chat",
  );
  return entry ? entry.enabled : null;
}

/** One chat: the newest messages, its member card and its flags. */
export function useInboxThread(threadId: string | null) {
  return useQuery({
    queryKey: inboxKeys.thread(threadId ?? ""),
    queryFn: () =>
      getInboxThread(threadId ?? "", { limit: SUPPORT_CHAT_PAGE_MAX }),
    enabled: Boolean(threadId),
    refetchOnMount: "always",
    staleTime: 0,
    // Not polled while "Could not load this chat" shows (review r5, M1), nor
    // once the server withholds the chat (a 403 or 404): it waits for Try
    // again, or for the chat to be opened again (review r5, L5).
    refetchInterval: (query) =>
      failedFirstRead(query.state) || isWithheld(query.state.error)
        ? false
        : THREAD_POLL_MS,
    refetchIntervalInBackground: false,
  });
}

/** Notes for admins: asked for only where the server has them. */
export function useInboxNotes(userId: string | null) {
  return useQuery({
    queryKey: inboxKeys.notes(userId ?? ""),
    queryFn: () => getInboxNotes(userId ?? ""),
    enabled: Boolean(userId) && notesReady(),
    refetchOnMount: "always",
    staleTime: 0,
  });
}

/** The team's saved replies. Same gate as notes (#5597). */
export function useSavedReplies() {
  return useQuery({
    queryKey: [...ROOT, "saved-replies"] as const,
    queryFn: () => getSavedReplies(),
    enabled: notesReady(),
    refetchOnMount: "always",
    staleTime: 0,
  });
}

/** True while any change on the page is running. */
export function useInboxWriting(): boolean {
  return useIsMutating({ mutationKey: INBOX_WRITE_KEY }) > 0;
}

/** A read has its first answer once it stops, or once its first try failed. */
function answeredOnce(query: Query): boolean {
  return (
    query.state.fetchStatus !== "fetching" || query.state.fetchFailureCount > 0
  );
}

/**
 * Reads the matching reads on screen again, and settles at each one's first
 * answer. A read that fails keeps its retries (1 s, 2 s, then 4 s) behind the
 * page, and its "Could not refresh" line says so if they fail too, so a
 * change the server took is not held up for them (review r5, L2).
 */
function rereadOnce(
  queryClient: QueryClient,
  filters: InvalidateQueryFilters,
): Promise<void> {
  const settled = queryClient.invalidateQueries(filters);
  const cache = queryClient.getQueryCache();
  const waiting = new Set<Query>(
    cache
      .findAll({ ...filters, type: "active" })
      .filter((query) => !answeredOnce(query)),
  );
  if (waiting.size === 0) return settled;
  const answered = new Promise<void>((resolve) => {
    const unsubscribe = cache.subscribe(({ type, query }) => {
      if (!waiting.has(query)) return;
      if (type !== "removed" && !answeredOnce(query)) return;
      waiting.delete(query);
      if (waiting.size > 0) return;
      unsubscribe();
      resolve();
    });
  });
  return Promise.race([settled, answered]);
}

/**
 * Re-reads what a change touched before the page says it worked: the chat,
 * the lists, the counts and the member's notes. Awaited to each read's first
 * answer, so the words on screen come from the server's new answer.
 *
 * A list read that waits for the admin (`listWaits`) is not read again: a
 * search past the time cap, a refusal, or board 1L stays as it is until the
 * admin changes the words or the view, or presses Refresh list or Try again
 * (review r3, M1; r4, L2; r5, M1).
 */
export function useInboxReread() {
  const queryClient = useQueryClient();
  return async ({
    threadId,
    userId,
    counts = true,
  }: {
    threadId?: string | null;
    userId?: string | null;
    /**
     * False for mark-read: no count turns on read or unread, and it runs at
     * each new member message (review r4, L3).
     */
    counts?: boolean;
  }) => {
    await Promise.all([
      rereadOnce(queryClient, {
        queryKey: [...ROOT, "list"],
        predicate: (query) =>
          !listWaits(query.state, searchInKey(query.queryKey)),
      }),
      counts
        ? rereadOnce(queryClient, { queryKey: [...ROOT, "summary"] })
        : Promise.resolve(),
      threadId
        ? rereadOnce(queryClient, { queryKey: inboxKeys.thread(threadId) })
        : Promise.resolve(),
      userId
        ? rereadOnce(queryClient, { queryKey: inboxKeys.notes(userId) })
        : Promise.resolve(),
    ]);
  };
}
