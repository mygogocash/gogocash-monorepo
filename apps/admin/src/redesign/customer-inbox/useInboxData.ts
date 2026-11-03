"use client";

import {
  SUPPORT_CHAT_PAGE_DEFAULT,
  SUPPORT_CHAT_PAGE_MAX,
} from "@gogocash/contracts";
import {
  useInfiniteQuery,
  useIsMutating,
  useQuery,
  useQueryClient,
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
  summary: [...ROOT, "summary"] as const,
  thread: (threadId: string) => [...ROOT, "thread", threadId] as const,
  notes: (userId: string) => [...ROOT, "notes", userId] as const,
};

/**
 * Every change the page makes shares this key, so one runs at a time across
 * the page and across remounts (`useIsMutating`, not a state flag).
 */
export const INBOX_WRITE_KEY = [...ROOT, "write"] as const;

/** The list and the counts re-read every 15 s; an open chat every 10 s. */
const LIST_POLL_MS = 15_000;
const THREAD_POLL_MS = 10_000;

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
    // A search past the server's time cap (503) is its answer, not a fault
    // that clears: each try runs another 5 s scan, and the list would show
    // "Loading chats" through them all. It is sent once (review r3, M1).
    retry: (count, error) =>
      !isSearchTimeout(error, search) && retryOnlyTransient(count, error),
    // Polling an infinite query re-reads every loaded page, so it polls only
    // while one page is loaded. A search past the server's time cap (503)
    // stays as it is until the admin changes it.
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
 */
export function useInboxSummary() {
  return useQuery({
    queryKey: inboxKeys.summary,
    queryFn: () => getCustomerInboxSummary(),
    refetchOnMount: "always",
    refetchInterval: LIST_POLL_MS,
    refetchIntervalInBackground: false,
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
 */
export function useInboxReread() {
  const queryClient = useQueryClient();
  return async ({
    threadId,
    userId,
  }: {
    threadId?: string | null;
    userId?: string | null;
  }) => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: [...ROOT, "list"] }),
      queryClient.invalidateQueries({ queryKey: [...ROOT, "summary"] }),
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
