import { Redirect, useLocalSearchParams } from "expo-router";

import { isDesignMixOn } from "@mobile/design/designMix";
import { NotificationsGuideScreen } from "@mobile/screens/guide/notifications/NotificationsGuideScreen";

/**
 * Notifications (design mix `guideNotifications`, owner 2026-10-18): Activity
 * and GoGoCash updates on one page. `?tab=updates` opens on Updates. Without
 * the piece, today's Activity page answers. Signed-in only (PROTECTED_SCREEN_NAMES).
 */
export default function NotificationsRoute() {
  const params = useLocalSearchParams<{ tab?: string }>();
  if (!isDesignMixOn("guideNotifications")) return <Redirect href="/activity" />;
  return <NotificationsGuideScreen initialTab={params.tab === "updates" ? "updates" : "activity"} />;
}
