import {
  MEMBER_THREAD_STATES,
  type MemberThreadState,
  type SupportChatThreadSummary,
} from "@gogocash/contracts";
import { useQuery } from "@tanstack/react-query";
import { useCallback } from "react";

import { getSharedMobileApiClient } from "@mobile/api/sharedClient";
import {
  CHAT_SUMMARY_POLL_MS,
  toChatSummaryState,
  useChatMemberSession,
  type ChatSummaryResult,
} from "@mobile/chat/campaignUpdatesResource";
import { supportChatSummaryQueryKey } from "@mobile/chat/chatQueryKeys";
import { useRefetchOnLiveResume } from "@mobile/hooks/useRefetchOnLiveResume";
import type { SupportChatSummary } from "@mobile/screens/v2/activity/messages/activityMessagesModel";

/*
 * The member's own support thread summary for the Messages row (in-app support
 * chat plan §5.3 `GET /support/chat`, §6.1). Read-only: it never creates a
 * thread. The API answers 404 while `SUPPORT_CHAT_ENABLED` is off, which hides
 * the row. The thread screen and sending land with S12.
 */

export const SUPPORT_CHAT_ENDPOINT = "/support/chat";

function isMemberThreadState(value: unknown): value is MemberThreadState {
  return (
    typeof value === "string" &&
    (MEMBER_THREAD_STATES as readonly string[]).includes(value)
  );
}

export function parseSupportChatSummary(payload: unknown): SupportChatSummary | null {
  if (typeof payload !== "object" || payload === null) return null;
  const thread = (payload as { thread?: unknown }).thread;
  if (thread === null) return { thread: null };
  if (typeof thread !== "object" || thread === undefined) return null;
  const { state, unread_count: unread, last_message_at: lastAt } = thread as Record<
    string,
    unknown
  >;
  if (!isMemberThreadState(state)) return null;
  if (typeof unread !== "number" || !Number.isInteger(unread) || unread < 0) return null;
  if (lastAt !== null && !(typeof lastAt === "string" && Number.isFinite(Date.parse(lastAt)))) {
    return null;
  }
  const summary: SupportChatThreadSummary = {
    state,
    unread_count: unread,
    last_message_at: lastAt,
  };
  return { thread: summary };
}

export function useSupportChatSummary({
  enabled,
  live,
  poll,
}: {
  readonly enabled: boolean;
  readonly live: boolean;
  readonly poll: boolean;
}): ChatSummaryResult<SupportChatSummary> {
  const session = useChatMemberSession();
  const active = enabled && session.active;
  const query = useQuery<SupportChatSummary, Error>({
    enabled: active,
    queryFn: async () => {
      const client = await getSharedMobileApiClient(session.apiUrl);
      if (!client) throw new Error("SESSION_STORE_UNAVAILABLE");
      const payload = await client.get(SUPPORT_CHAT_ENDPOINT, {
        expectedSessionIdentity: session.identity ?? undefined,
      });
      const parsed = parseSupportChatSummary(payload);
      if (!parsed) throw new Error("The response did not match the expected shape.");
      return parsed;
    },
    queryKey: supportChatSummaryQueryKey(session.scope, session.apiUrl),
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
