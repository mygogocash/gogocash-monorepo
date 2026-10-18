import { isCampaignCtaPathAllowed } from "@gogocash/contracts";
import { useQuery } from "@tanstack/react-query";
import { useRouter } from "expo-router";
import { useEffect, useMemo, useRef, useState } from "react";

import { ACTIVITY_FIXTURE_PAGE, ACTIVITY_PAGE_SIZE, listNotificationActivity, resolveActivityQueryKey } from "@mobile/account/activityResource";
import { resolveMobileSessionIdentity } from "@mobile/auth/session";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { useCampaignUpdatesFeed, useMarkCampaignUpdatesRead } from "@mobile/chat/campaignUpdatesResource";
import { getMobileEnv } from "@mobile/config/env";
import { useActiveLocale } from "@mobile/i18n/useCopy";
import { goBackOr } from "@mobile/navigation/goBackOr";
import { usePullToRefresh } from "@mobile/hooks/usePullToRefresh";
import { readThroughForFeed } from "@mobile/screens/v2/activity/messages/activityMessagesModel";

import { NotificationsGuide, type NotificationRow, type NotificationsTab } from "./NotificationsGuide";
import { openablePath } from "./notificationsGuideModel";

/**
 * The design-guide Notifications page with its live data (owner, 2026-10-18):
 * Activity from /notifications/activity (the preview build shows the same
 * sample rows today's Activity page does), Updates from the GoGoCash updates
 * feed, marked read through the newest item the member has seen, exactly as
 * the updates screen does. `initialTab` lets the bell open on Updates when it
 * carries an unread one.
 */
export function NotificationsGuideScreen({ initialTab = "activity" }: { initialTab?: NotificationsTab }) {
  const router = useRouter();
  const locale = useActiveLocale();
  const env = getMobileEnv();
  const session = useMobileSessionSnapshot();
  const requestIdentity = useMemo(() => resolveMobileSessionIdentity(session), [session?._id, session?.access_token]);
  const [tab, setTab] = useState<NotificationsTab>(initialTab);
  const [switched, setSwitched] = useState(false);

  const activityEnabled =
    env.accountDataSource === "backend" &&
    Boolean(env.apiUrl) &&
    Boolean(requestIdentity) &&
    Boolean(requestIdentity && resolveActivityQueryKey(env.apiUrl, requestIdentity)[2] !== "anon");
  const activityQuery = useQuery({
    enabled: activityEnabled,
    queryFn: () => listNotificationActivity({ apiUrl: env.apiUrl, limit: ACTIVITY_PAGE_SIZE, locale, page: 1, requestIdentity: requestIdentity! }),
    queryKey: requestIdentity
      ? resolveActivityQueryKey(env.apiUrl, requestIdentity, { locale, page: 1 })
      : ["notification-activity", env.apiUrl, "anon", { locale: "", page: 1 }],
    retry: false,
  });
  // The preview build has no backend to ask; it shows today's Activity sample rows.
  const activityPage = activityEnabled ? activityQuery.data : ACTIVITY_FIXTURE_PAGE;
  const activityRows: NotificationRow[] = (activityPage?.data ?? []).map((item) => ({
    at: item.occurredAt,
    body: item.body,
    id: item.id,
    path: openablePath(item.path),
    title: item.title,
    tone: item.category,
  }));
  const activityState = !activityEnabled ? "ready" : activityQuery.isError ? "error" : activityQuery.isPending ? "loading" : "ready";

  const feed = useCampaignUpdatesFeed({ enabled: true });
  const markRead = useMarkCampaignUpdatesRead();
  const feedState = feed.state;
  const updateRows: NotificationRow[] =
    feedState.kind === "ready"
      ? feedState.items.map((item) => ({
          at: item.sent_at,
          body: item.body,
          id: item.id,
          path: item.cta && isCampaignCtaPathAllowed(item.cta.path) ? openablePath(item.cta.path) : null,
          title: item.title,
          tone: "news" as const,
          unread: item.unread,
        }))
      : [];
  // Off or disabled means the market has no updates feed: an empty list, not an error.
  const updatesState = feedState.kind === "loading" ? "loading" : feedState.kind === "error" || feedState.kind === "offline" ? "error" : "ready";

  // Read marking as the updates screen does: through the newest fresh item, once per newer value.
  const readThrough = tab === "updates" && feedState.kind === "ready" && feed.fresh ? readThroughForFeed(feedState.items) : null;
  const markedRef = useRef(Number.NEGATIVE_INFINITY);
  useEffect(() => {
    if (!readThrough) return;
    const throughMs = Date.parse(readThrough);
    if (!(throughMs > markedRef.current)) return;
    markedRef.current = throughMs;
    void markRead(readThrough).then((ok) => {
      if (!ok) markedRef.current = Number.NEGATIVE_INFINITY;
    });
  }, [markRead, readThrough]);

  const pull = usePullToRefresh(async () => {
    await Promise.all([activityEnabled ? activityQuery.refetch() : undefined, feed.refresh()]);
  });

  return (
    <NotificationsGuide
      activity={{ rows: activityRows, state: activityState }}
      animateTab={switched}
      nowMs={Date.now()}
      onBack={() => goBackOr(router, "/")}
      onOpen={(path) => router.push(path as never)}
      onRefresh={pull.onRefresh}
      onRetry={(which) => void (which === "activity" ? activityQuery.refetch() : feed.refresh())}
      onTab={(next) => {
        if (next !== tab) setSwitched(true);
        setTab(next);
      }}
      refreshing={pull.refreshing}
      tab={tab}
      updates={{
        hasMore: feedState.kind === "ready" && feedState.hasMore,
        loadingMore: feed.loadingMore,
        onLoadMore: () => void feed.loadMore(),
        rows: updateRows,
        state: updatesState,
      }}
    />
  );
}
