import { useRouter } from "expo-router";
import { useEffect } from "react";

import { useAuthGuardSession } from "@mobile/auth/useAuthGuardSession";
import { isPushNotificationsEnabled } from "@mobile/config/featureFlags";
import { useLocale } from "@mobile/i18n/LocaleProvider";
import {
  addNotificationResponseListener,
  addPushTokenListener,
  clearLastNotificationResponse,
  configureForegroundNotificationHandler,
  getLastNotificationResponse,
} from "@mobile/push/expoNotificationsAdapter";
import { readServerPushPreferenceEnabled } from "@mobile/push/pushDeviceRegistry";
import {
  notificationResponsePath,
  reconcileAuthenticatedPushRegistration,
} from "@mobile/push/pushLifecycle";
import { refreshCurrentPlatformPushRegistration } from "@mobile/push/pushRegistration";

configureForegroundNotificationHandler();

export function PushNotificationBridge() {
  const router = useRouter();
  const { isAuthed } = useAuthGuardSession();
  const { locale } = useLocale();

  useEffect(() => {
    const navigate = (response: unknown) => {
      const path = notificationResponsePath(response);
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
