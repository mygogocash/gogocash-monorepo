import {
  CAMPAIGN_CATEGORIES,
  CAMPAIGN_UPDATES_PAGE_DEFAULT,
  CAMPAIGN_UPDATES_UNREAD_CAP,
  isCampaignCtaPathAllowed,
  type CampaignCategory,
  type CampaignUpdateItem,
  type CampaignUpdatesListResponse,
  type CampaignUpdatesSummary,
} from "@gogocash/contracts";
import {
  useInfiniteQuery,
  useQuery,
  useQueryClient,
  type InfiniteData,
} from "@tanstack/react-query";
import { useCallback, useMemo } from "react";

import { ApiError, type MobileApiRequestOptions } from "@mobile/api/client";
import { getSharedMobileApiClient } from "@mobile/api/sharedClient";
import {
  resolveMobileSessionAccountScope,
  resolveMobileSessionIdentity,
  type MobileSessionIdentity,
} from "@mobile/auth/session";
import { useAuthGuardSession } from "@mobile/auth/useAuthGuardSession";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import {
  CAMPAIGN_UPDATES_QUERY_ROOT,
  campaignUpdatesFeedQueryKey,
  campaignUpdatesSummaryQueryKey,
} from "@mobile/chat/chatQueryKeys";
import { getMobileEnv } from "@mobile/config/env";
import { useRefetchOnLiveResume } from "@mobile/hooks/useRefetchOnLiveResume";
import { useActiveLocale } from "@mobile/i18n/useCopy";

/*
 * "GoGoCash updates" member feed (in-app support chat plan §5.4, §6.1, §10.3).
 *
 * Every response is untrusted: it is parsed field by field, a malformed item is
 * dropped, and a button path is re-checked against the same allowlist the
 * server uses. Counts come only from the server. Nothing is persisted.
 */

export const CAMPAIGN_UPDATES_ENDPOINT = "/notifications/updates";
export const CAMPAIGN_UPDATES_SUMMARY_ENDPOINT = "/notifications/updates/summary";
export const CAMPAIGN_UPDATES_READ_ENDPOINT = "/notifications/updates/read";

/** Messages-segment summary poll, only while it is shown and focused (§6.1). */
export const CHAT_SUMMARY_POLL_MS = 30_000;

const FEED_LOCALES = new Set(["en", "th", "vi"]);

/**
 * `off`: a gate is closed, so no request was made. `disabled`: the API said the
 * surface is off (404). Both hide the surface; the rest render a state.
 */
export type ChatSummaryState<T> =
  | { readonly kind: "off" }
  | { readonly kind: "loading" }
  | { readonly kind: "disabled" }
  | { readonly kind: "offline" }
  | { readonly kind: "error" }
  | { readonly kind: "ready"; readonly data: T };

export type ChatResourceFailure = "disabled" | "offline" | "error";

/** A payload that does not match the contract. Rendered as an error, never as data. */
class MalformedChatPayloadError extends Error {
  constructor() {
    super("The response did not match the expected shape.");
    this.name = "MalformedChatPayloadError";
  }
}

export function classifyChatResourceError(error: unknown): ChatResourceFailure {
  if (error instanceof ApiError) {
    if (error.status === 404) return "disabled";
    if (error.status === 0 || error.code === "NETWORK_ERROR") return "offline";
  }
  return "error";
}

// ── Parsing ──────────────────────────────────────────────────────────────

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isIsoDate(value: unknown): value is string {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}

function isCategory(value: unknown): value is CampaignCategory {
  return (
    typeof value === "string" &&
    (CAMPAIGN_CATEGORIES as readonly string[]).includes(value)
  );
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

export function parseCampaignUpdatesSummary(
  payload: unknown,
): CampaignUpdatesSummary | null {
  if (!isRecord(payload)) return null;
  const { unread_count: unread, has_more_unread: hasMore, latest } = payload;
  if (
    typeof unread !== "number" ||
    !Number.isInteger(unread) ||
    unread < 0 ||
    unread > CAMPAIGN_UPDATES_UNREAD_CAP
  ) {
    return null;
  }
  if (typeof hasMore !== "boolean") return null;
  if (latest === null) {
    return { unread_count: unread, has_more_unread: hasMore, latest: null };
  }
  if (
    !isRecord(latest) ||
    !nonEmptyString(latest.id) ||
    typeof latest.title !== "string" ||
    !isIsoDate(latest.sent_at)
  ) {
    return null;
  }
  return {
    unread_count: unread,
    has_more_unread: hasMore,
    latest: { id: latest.id, title: latest.title, sent_at: latest.sent_at },
  };
}

function parseCta(value: unknown): CampaignUpdateItem["cta"] {
  if (!isRecord(value)) return null;
  const { label, path } = value;
  if (!nonEmptyString(label) || !isCampaignCtaPathAllowed(path)) return null;
  return { label, path };
}

export function parseCampaignUpdateItem(raw: unknown): CampaignUpdateItem | null {
  if (!isRecord(raw)) return null;
  const { id, category, title, body, sent_at: sentAt, expires_at: expiresAt } = raw;
  if (!nonEmptyString(id) || !isCategory(category)) return null;
  if (typeof title !== "string" || typeof body !== "string") return null;
  if (!isIsoDate(sentAt)) return null;
  if (expiresAt !== null && !isIsoDate(expiresAt)) return null;
  if (raw.state !== "active" && raw.state !== "expired") return null;
  if (typeof raw.unread !== "boolean") return null;
  return {
    id,
    category,
    title,
    body,
    cta: raw.state === "expired" ? null : parseCta(raw.cta),
    sent_at: sentAt,
    expires_at: expiresAt,
    state: raw.state,
    unread: raw.unread,
  };
}

export function parseCampaignUpdatesPage(
  payload: unknown,
): CampaignUpdatesListResponse | null {
  if (!isRecord(payload) || !Array.isArray(payload.items)) return null;
  const cursor = payload.next_cursor;
  if (cursor !== null && !nonEmptyString(cursor)) return null;
  const items: CampaignUpdateItem[] = [];
  for (const raw of payload.items) {
    const item = parseCampaignUpdateItem(raw);
    if (item) items.push(item);
  }
  return { items, next_cursor: cursor };
}

/** Every loaded page, oldest page last, each campaign once. */
export function flattenCampaignUpdatePages(
  pages: readonly CampaignUpdatesListResponse[],
): CampaignUpdateItem[] {
  const seen = new Set<string>();
  const items: CampaignUpdateItem[] = [];
  for (const page of pages) {
    for (const item of page.items) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      items.push(item);
    }
  }
  return items;
}

// ── Paths ────────────────────────────────────────────────────────────────

export function feedLocale(locale: string): string {
  return FEED_LOCALES.has(locale) ? locale : "en";
}

export function campaignUpdatesSummaryPath(locale: string): string {
  return `${CAMPAIGN_UPDATES_SUMMARY_ENDPOINT}?locale=${feedLocale(locale)}`;
}

export function campaignUpdatesPagePath(
  locale: string,
  cursor: string | null,
  limit: number = CAMPAIGN_UPDATES_PAGE_DEFAULT,
): string {
  const query = [`locale=${feedLocale(locale)}`, `limit=${limit}`];
  if (cursor) query.push(`cursor=${encodeURIComponent(cursor)}`);
  return `${CAMPAIGN_UPDATES_ENDPOINT}?${query.join("&")}`;
}

// ── Session plumbing ─────────────────────────────────────────────────────

type ChatClient = {
  get(path: string, requestOptions?: MobileApiRequestOptions): Promise<unknown>;
  post(
    path: string,
    body?: unknown,
    headers?: Record<string, string>,
    requestOptions?: MobileApiRequestOptions,
  ): Promise<unknown>;
};

async function requireChatClient(apiUrl: string): Promise<ChatClient> {
  const client = await getSharedMobileApiClient(apiUrl);
  if (!client) throw new Error("SESSION_STORE_UNAVAILABLE");
  return client;
}

export type ChatMemberSession = {
  /** Backend mode, signed in, and the identity snapshot has hydrated. */
  readonly active: boolean;
  /** Still resolving who is signed in. */
  readonly pending: boolean;
  readonly apiUrl: string;
  readonly scope: string;
  readonly identity: MobileSessionIdentity | null;
};

/**
 * Chat reads are this member's own data, so they wait for the identity-bearing
 * session and key the cache by account scope. Fixtures builds never call the
 * API: showing nothing is truthful, a fabricated feed is not.
 */
export function useChatMemberSession(): ChatMemberSession {
  const env = useMemo(() => getMobileEnv(), []);
  const auth = useAuthGuardSession();
  const session = useMobileSessionSnapshot();
  const scope = resolveMobileSessionAccountScope(session);
  const identity = useMemo(
    () => resolveMobileSessionIdentity(session),
    [session?._id, session?.access_token],
  );
  const backend = env.accountDataSource === "backend";
  const active =
    backend && auth.ready && auth.isAuthed && scope !== null && identity !== null;
  return {
    active,
    pending: backend && (!auth.ready || (auth.isAuthed && !active)),
    apiUrl: env.apiUrl,
    scope: scope ?? "session-pending",
    identity,
  };
}

type QueryLike<T> = {
  readonly data: T | undefined;
  readonly error: unknown;
  readonly isError: boolean;
  readonly isPending: boolean;
};

/**
 * A later poll that fails keeps the last good answer on screen, except a 404:
 * the surface was switched off and must disappear.
 */
export function toChatSummaryState<T>(
  enabled: boolean,
  session: Pick<ChatMemberSession, "active" | "pending">,
  query: QueryLike<T>,
): ChatSummaryState<T> {
  if (!enabled) return { kind: "off" };
  if (!session.active) return session.pending ? { kind: "loading" } : { kind: "off" };
  if (query.isError) {
    const failure = classifyChatResourceError(query.error);
    if (failure === "disabled") return { kind: "disabled" };
    if (query.data === undefined) return { kind: failure };
  }
  if (query.data !== undefined) return { kind: "ready", data: query.data };
  return query.isPending ? { kind: "loading" } : { kind: "error" };
}

// ── Summary ──────────────────────────────────────────────────────────────

export type ChatSummaryResult<T> = {
  readonly state: ChatSummaryState<T>;
  readonly refetch: () => Promise<void>;
};

/**
 * Unread count and newest title for the Messages row and the Messages pill.
 * Fetched when the hub mounts and on focus or resume; polled every 30s only
 * while the Messages segment is shown and focused (`poll`).
 */
export function useCampaignUpdatesSummary({
  enabled,
  live,
  poll,
}: {
  readonly enabled: boolean;
  readonly live: boolean;
  readonly poll: boolean;
}): ChatSummaryResult<CampaignUpdatesSummary> {
  const session = useChatMemberSession();
  const locale = feedLocale(useActiveLocale());
  const active = enabled && session.active;
  const query = useQuery<CampaignUpdatesSummary, Error>({
    enabled: active,
    queryFn: async () => {
      const client = await requireChatClient(session.apiUrl);
      const payload = await client.get(campaignUpdatesSummaryPath(locale), {
        expectedSessionIdentity: session.identity ?? undefined,
      });
      const parsed = parseCampaignUpdatesSummary(payload);
      if (!parsed) throw new MalformedChatPayloadError();
      return parsed;
    },
    queryKey: campaignUpdatesSummaryQueryKey(session.scope, session.apiUrl, locale),
    refetchInterval: active && poll ? CHAT_SUMMARY_POLL_MS : false,
    refetchIntervalInBackground: false,
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
    retry: false,
  });
  useRefetchOnLiveResume(query, active && live);
  const refetch = query.refetch;
  return {
    state: toChatSummaryState(enabled, session, query),
    refetch: useCallback(async () => {
      if (!active) return;
      await refetch();
    }, [active, refetch]),
  };
}

// ── Feed ─────────────────────────────────────────────────────────────────

export type CampaignUpdatesFeedState =
  | { readonly kind: "off" }
  | { readonly kind: "loading" }
  | { readonly kind: "disabled" }
  | { readonly kind: "offline" }
  | { readonly kind: "error" }
  | {
      readonly kind: "ready";
      readonly items: readonly CampaignUpdateItem[];
      readonly hasMore: boolean;
      /** Loaded pages, for the bounded `?focus=` search. */
      readonly pageCount: number;
    };

export type CampaignUpdatesFeed = {
  readonly state: CampaignUpdatesFeedState;
  /**
   * The items come from a fetch made since this screen mounted and no refetch
   * is running, so they are the server's current answer (not a cached page).
   * Read marking and the `?focus=` search act only on fresh items.
   */
  readonly fresh: boolean;
  readonly loadingMore: boolean;
  /** A later page failed; the loaded items stay and the footer offers a retry. */
  readonly loadMoreFailed: boolean;
  readonly refresh: () => Promise<void>;
  readonly loadMore: () => Promise<void>;
};

export function useCampaignUpdatesFeed({
  enabled,
}: {
  readonly enabled: boolean;
}): CampaignUpdatesFeed {
  const session = useChatMemberSession();
  const locale = feedLocale(useActiveLocale());
  const active = enabled && session.active;
  const query = useInfiniteQuery<
    CampaignUpdatesListResponse,
    Error,
    InfiniteData<CampaignUpdatesListResponse, string | null>,
    readonly unknown[],
    string | null
  >({
    enabled: active,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
    initialPageParam: null,
    queryFn: async ({ pageParam }) => {
      const client = await requireChatClient(session.apiUrl);
      const payload = await client.get(campaignUpdatesPagePath(locale, pageParam), {
        expectedSessionIdentity: session.identity ?? undefined,
      });
      const parsed = parseCampaignUpdatesPage(payload);
      if (!parsed) throw new MalformedChatPayloadError();
      return parsed;
    },
    queryKey: campaignUpdatesFeedQueryKey(session.scope, session.apiUrl, locale),
    // Every open reads the server. The app-wide 5-minute staleTime would
    // reopen the feed on cached pages that miss the update the Messages row
    // and the badge advertise, and keep unread tints the server has cleared.
    // No page outlives the screen (gcTime 0); a second screen mounted over a
    // live one (a push tap) still refetches (refetchOnMount "always").
    gcTime: 0,
    refetchOnMount: "always",
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
    retry: false,
    staleTime: 0,
  });

  const pages = query.data?.pages;
  const items = useMemo(
    () => (pages ? flattenCampaignUpdatePages(pages) : []),
    [pages],
  );
  const summaryState = toChatSummaryState(enabled, session, {
    data: pages,
    error: query.error,
    isError: query.isError && !query.isFetchNextPageError,
    isPending: query.isPending,
  });
  const state: CampaignUpdatesFeedState =
    summaryState.kind === "ready"
      ? {
          kind: "ready",
          items,
          hasMore: query.hasNextPage,
          pageCount: summaryState.data.length,
        }
      : summaryState;

  const { fetchNextPage, hasNextPage, isFetchingNextPage, refetch } = query;
  const refresh = useCallback(async () => {
    if (!active) return;
    await refetch();
  }, [active, refetch]);
  const loadMore = useCallback(async () => {
    if (!active || !hasNextPage || isFetchingNextPage) return;
    await fetchNextPage();
  }, [active, fetchNextPage, hasNextPage, isFetchingNextPage]);

  return {
    state,
    // `isRefetching` excludes next-page fetches, so paging keeps items fresh.
    fresh: query.isFetchedAfterMount && !query.isRefetching,
    loadingMore: isFetchingNextPage,
    loadMoreFailed: query.isFetchNextPageError,
    refresh,
    loadMore,
  };
}

// ── Read marking ─────────────────────────────────────────────────────────

/**
 * `POST /notifications/updates/read`. Idempotent and monotonic on the server,
 * so a retry or a second device can never move the cursor back. A failure is
 * left for the next open or the next newer item: the badge simply stays until
 * then. Only the summary is invalidated: the open feed keeps this visit's
 * unread tints on purpose, and no feed page outlives its screen (gcTime 0).
 */
export function useMarkCampaignUpdatesRead(): (throughSentAt: string) => Promise<boolean> {
  const session = useChatMemberSession();
  const queryClient = useQueryClient();
  const { active, apiUrl, identity, scope } = session;
  return useCallback(
    async (throughSentAt: string) => {
      if (!active || !Number.isFinite(Date.parse(throughSentAt))) return false;
      try {
        const client = await requireChatClient(apiUrl);
        await client.post(
          CAMPAIGN_UPDATES_READ_ENDPOINT,
          { through_sent_at: throughSentAt },
          undefined,
          { expectedSessionIdentity: identity ?? undefined },
        );
      } catch {
        return false;
      }
      await queryClient.invalidateQueries({
        queryKey: [CAMPAIGN_UPDATES_QUERY_ROOT, scope, "summary"],
      });
      return true;
    },
    [active, apiUrl, identity, queryClient, scope],
  );
}
