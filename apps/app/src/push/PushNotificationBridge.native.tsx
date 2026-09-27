import { useQueryClient } from "@tanstack/react-query";
import { usePathname, useRouter } from "expo-router";
import { useEffect, useRef } from "react";

import { resolveMobileSessionAccountScope } from "@mobile/auth/session";
import { useAuthGuardSession } from "@mobile/auth/useAuthGuardSession";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { chatQueryPrefixesForPush } from "@mobile/chat/chatPushRefresh";
import { isPushNotificationsEnabled } from "@mobile/config/featureFlags";
import { useLocale } from "@mobile/i18n/LocaleProvider";
import {
  addNotificationReceivedListener,
  addNotificationResponseListener,
  addPushTokenListener,
  clearLastNotificationResponse,
  configureForegroundNotificationHandler,
  getLastNotificationResponse,
} from "@mobile/push/expoNotificationsAdapter";
import { readServerPushPreferenceEnabled } from "@mobile/push/pushDeviceRegistry";
import {
  classifyPushNotification,
  createNotificationResponseGate,
  notificationContentData,
  notificationResponseData,
  notificationResponsePath,
  pushTapPath,
  reconcileAuthenticatedPushRegistration,
  shouldSuppressForegroundPush,
} from "@mobile/push/pushLifecycle";
import { trackPushOpened } from "@mobile/push/pushOpenedTelemetry";
import { refreshCurrentPlatformPushRegistration } from "@mobile/push/pushRegistration";

/**
 * The route on top right now, for the foreground handler below. The handler is
 * module-scoped (expo-notifications keeps one), so the bridge keeps this
 * current instead of the handler reaching into React.
 */
let foregroundPathname: string | null = null;

configureForegroundNotificationHandler((data) =>
  shouldSuppressForegroundPush(data, foregroundPathname),
);

/** One `push_opened` and one navigation per tap, however the tap arrives. */
const firstSightOfResponse = createNotificationResponseGate();

export function PushNotificationBridge() {
  const router = useRouter();
  const pathname = usePathname();
  const queryClient = useQueryClient();
  const { isAuthed } = useAuthGuardSession();
  const { locale } = useLocale();
  const session = useMobileSessionSnapshot();
  const scope = resolveMobileSessionAccountScope(session);
  const scopeRef = useRef(scope);

  useEffect(() => {
    scopeRef.current = scope;
  }, [scope]);

  useEffect(() => {
    foregroundPathname = pathname;
  }, [pathname]);

  useEffect(() => {
    // Tap → the push's own screen. `/wallet/updates?focus=<id>` and
    // `/wallet/support` open their routes (with `src=push`, so the screen
    // reports the push as its entry point); on a build without one, the
    // `app/+not-found.tsx` fallback lands `/wallet/*` on Messages.
    const navigate = (response: unknown) => {
      if (!firstSightOfResponse(response)) return;
      const push = classifyPushNotification(notificationResponseData(response));
      trackPushOpened(push);
      const path = pushTapPath(notificationResponsePath(response), push);
      if (path) router.push(path as never);
    };
    const removeResponseListener = addNotificationResponseListener(navigate);
    let active = true;
    void getLastNotificationResponse()
      .then((response) => {
        if (active && response) navigate(response);
      })
      .catch(() => undefined)
      .finally(() => clearLastNotificationResponse().catch(() => undefined));

    return () => {
      active = false;
      removeResponseListener();
    };
  }, [router]);

  useEffect(() => {
    // Received while open: the chat summaries (the Activity tab badge, the
    // Messages rows) and any open feed or thread refetch now, whether or not
    // the banner was shown.
    const removeReceivedListener = addNotificationReceivedListener((notification) => {
      const push = classifyPushNotification(notificationContentData(notification));
      for (const queryKey of chatQueryPrefixesForPush(push, scopeRef.current)) {
        void queryClient.invalidateQueries({ queryKey });
      }
    });
    return () => removeReceivedListener();
  }, [queryClient]);

  useEffect(() => {
    const reconcile = () =>
      reconcileAuthenticatedPushRegistration({
        authenticated: isAuthed,
        clientEnabled: isPushNotificationsEnabled(),
        readPreference: readServerPushPreferenceEnabled,
        refresh: () => refreshCurrentPlatformPushRegistration(locale),
      });

    void reconcile();
    const removePushTokenListener = addPushTokenListener(() => {
      void reconcile();
    });
    return () => removePushTokenListener();
  }, [isAuthed, locale]);

  return null;
}
