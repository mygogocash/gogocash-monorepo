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
  type QueryKey,
} from "@tanstack/react-query";

import {
  getInboxNotes,
  getInboxThread,
  getInboxThreads,
} from "@/lib/api/adminV2SettingsInboxStoreApi";
import {
  getCustomerInboxSummary,
  getFeatureStatus,
} from "@/lib/api/adminV2SharedApi";
import { retryOnlyTransient } from "@/lib/query/queryClient";

import {
  isSearchTimeout,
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
    // while one page is loaded. A search past the server's time cap stays as
    // it is until the admin changes it or presses Refresh list; the list
    // column says so (review r4, M1).
    refetchInterval: (query) => {
      if (isSearchTimeout(query.state.error, search)) return false;
      return (query.state.data?.pages.length ?? 1) > 1 ? false : LIST_POLL_MS;
    },
    refetchIntervalInBackground: false,
  });
}

/**
 * The count on All (#4709): every chat in the admin's markets. It never
 * carries the search: `/summary?search=` writes no access-log row (#5295
 * review, L2), while the list's search read is logged.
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
    refetchInterval: THREAD_POLL_MS,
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

/** True while any change on the page is running. */
export function useInboxWriting(): boolean {
  return useIsMutating({ mutationKey: INBOX_WRITE_KEY }) > 0;
}

/**
 * Re-reads what a change touched before the page says it worked: the chat,
 * the lists, the counts and the member's notes. Awaited, so the words on
 * screen come from the server's new answer.
 *
 * A search past the server's time cap is not read again: it stays as it is
 * until the admin changes the words or presses Refresh list (review r3, M1;
 * r4, L2).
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
      queryClient.invalidateQueries({
        queryKey: [...ROOT, "list"],
        predicate: (query) =>
          !isSearchTimeout(query.state.error, searchInKey(query.queryKey)),
      }),
      counts
        ? queryClient.invalidateQueries({ queryKey: [...ROOT, "summary"] })
        : Promise.resolve(),
      threadId
        ? queryClient.invalidateQueries({
            queryKey: inboxKeys.thread(threadId),
          })
        : Promise.resolve(),
      userId
        ? queryClient.invalidateQueries({ queryKey: inboxKeys.notes(userId) })
        : Promise.resolve(),
    ]);
  };
}
