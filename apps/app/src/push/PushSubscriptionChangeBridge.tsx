import { useEffect } from "react";

import { useAuthGuardSession } from "@mobile/auth/useAuthGuardSession";
import { isPushNotificationsEnabled } from "@mobile/config/featureFlags";
import { useLocale } from "@mobile/i18n/LocaleProvider";
import { readServerPushPreferenceEnabled } from "@mobile/push/pushDeviceRegistry";
import { reconcileAuthenticatedPushRegistration } from "@mobile/push/pushLifecycle";
import { handlePushSubscriptionChangeMessage } from "@mobile/push/pushSubscriptionChange";
import {
  readWebPushEnvironment,
  refreshWebPushRegistration,
} from "@mobile/push/webPush";

/** Reconcile browser subscriptions on authenticated return and worker rotation. */
export function PushSubscriptionChangeBridge() {
  const { isAuthed } = useAuthGuardSession();
  const { locale } = useLocale();

  useEffect(() => {
    if (
      !isAuthed ||
      !isPushNotificationsEnabled() ||
      typeof navigator === "undefined" ||
      !navigator.serviceWorker
    ) {
      return;
    }

    const serviceWorker = navigator.serviceWorker;
    const reconcile = () =>
      reconcileAuthenticatedPushRegistration({
        authenticated: isAuthed,
        clientEnabled: isPushNotificationsEnabled(),
        readPreference: readServerPushPreferenceEnabled,
        refresh: () =>
          refreshWebPushRegistration({
            environment: readWebPushEnvironment(),
            enabled: isPushNotificationsEnabled(),
            vapidPublicKey: process.env.EXPO_PUBLIC_VAPID_PUBLIC_KEY,
            locale,
          }),
      });
    void reconcile();
    const onMessage = (event: MessageEvent<unknown>) => {
      void handlePushSubscriptionChangeMessage(event, {
        authenticated: isAuthed,
        refresh: reconcile,
      });
    };
    serviceWorker.addEventListener("message", onMessage);
    return () => serviceWorker.removeEventListener("message", onMessage);
  }, [isAuthed, locale]);

  return null;
}
