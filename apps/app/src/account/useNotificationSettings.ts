import { useEffect, useRef, useState } from "react";
import { AppState } from "react-native";

import { getSharedMobileApiClient } from "@mobile/api/sharedClient";
import { resolveMobileSessionIdentity } from "@mobile/auth/session";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { getMobileEnv } from "@mobile/config/env";
import { isPushNotificationsEnabled } from "@mobile/config/featureFlags";
import type { webAccountSettingsPage } from "@mobile/design/webDesignParity";
import { useToast } from "@mobile/hooks/useToast";
import { useLocale } from "@mobile/i18n/LocaleProvider";
import { toastErrorMessages, userErrorMessageFromUnknown } from "@mobile/i18n/toastMessages";
import { useCopy } from "@mobile/i18n/useCopy";
import { openAppSettings } from "@mobile/lib/openAppSettings";
import {
  createNotificationsApi,
  notificationPreferencesFallback,
  type NotificationPreferences,
} from "@mobile/notifications/api";
import { readServerPushPreferenceEnabled } from "@mobile/push/pushDeviceRegistry";
import { completePushOptIn, disablePushOptIn, type PushOptInStatus } from "@mobile/push/pushOptIn";
import {
  trackPushOpenSettings,
  trackPushPermissionDenied,
  trackPushPermissionGranted,
  trackPushPermissionRequested,
} from "@mobile/push/pushPermissionTelemetry";
import {
  peekCurrentPlatformPushPermissionStatus,
  requestCurrentPlatformPushRegistration,
  unregisterCurrentPlatformPushDevice,
} from "@mobile/push/pushRegistration";

export type NotificationChannel = (typeof webAccountSettingsPage.notifications.rows)[number]["id"] | "push" | "marketingInApp";

/** The switches that are a plain stored choice (push has its own permission flow). */
type ToggleChannel = "email" | "line" | "marketingInApp";

const CHANNEL_TOAST: Record<ToggleChannel, { off: string; on: string }> = {
  email: { off: "Email notifications are off.", on: "Email notifications are on." },
  line: { off: "LINE notifications are off.", on: "LINE notifications are on." },
  marketingInApp: { off: "Promotions are off.", on: "Promotions are on." },
};

export type NotificationPushStatus = PushOptInStatus | "loading" | "disabled-build";

/**
 * Account Settings notifications: the email switch and the push opt-in, shared
 * by today's page and the design-mix page so both run one set of rules.
 *
 * Email notifications are live (Resend transport + per-user opt-in persisted by
 * the API). The switch reflects SERVER state, never a hardcoded default: the
 * backend treats "no stored preference" as opted-out, so showing ON locally
 * would promise emails that never arrive. LINE is a switch only once the API
 * reports a sender (LINE_NOTIFY_ENABLED); until then it stays "Coming soon".
 * Promotions is the member's consent to GoGoCash deals and news, off unless
 * they turn it on.
 */
export function useNotificationSettings() {
  const tc = useCopy();
  const toast = useToast();
  const { locale } = useLocale();
  const [preferences, setPreferences] = useState<NotificationPreferences>(notificationPreferencesFallback);
  const [loaded, setLoaded] = useState(false);
  const [pendingChannel, setPendingChannel] = useState<NotificationChannel | null>(null);
  const [pushFeedback, setPushFeedback] = useState<PushOptInStatus | null>(null);
  const [showPushPrimer, setShowPushPrimer] = useState(false);
  const pushEnableInFlightRef = useRef(false);
  const env = getMobileEnv();
  const sessionSnapshot = useMobileSessionSnapshot();
  const snapshotIdentity = resolveMobileSessionIdentity(sessionSnapshot);
  const formOwnerRef = useRef(snapshotIdentity);
  if (!formOwnerRef.current && snapshotIdentity) {
    formOwnerRef.current = snapshotIdentity;
  }

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const requestIdentity = formOwnerRef.current;
        if (env.accountDataSource === "backend" && !requestIdentity) {
          return;
        }
        const client = await getSharedMobileApiClient(env.apiUrl);
        if (!client) {
          return;
        }
        const next = await createNotificationsApi(client, requestIdentity ?? undefined).getPreferences();
        if (!cancelled) {
          setPreferences(next);
        }
      } catch {
        // Leave the fail-safe fallback in place; a read failure must not render
        // the toggle as ON.
      } finally {
        if (!cancelled) {
          setLoaded(true);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [env.accountDataSource, env.apiUrl, sessionSnapshot?._id, sessionSnapshot?.access_token]);

  const submitChannelToggle = async (channel: ToggleChannel, nextEnabled: boolean) => {
    if (pendingChannel) {
      return;
    }
    setPendingChannel(channel);
    // Optimistic flip so the switch feels immediate; rolled back on failure.
    const previous = preferences;
    setPreferences({
      ...previous,
      [channel]: { ...previous[channel], enabled: nextEnabled },
    });
    try {
      const requestIdentity = formOwnerRef.current;
      if (env.accountDataSource === "backend" && !requestIdentity) {
        throw new Error("The signed-in account changed.");
      }
      const client = await getSharedMobileApiClient(env.apiUrl);
      if (!client) {
        throw new Error("No session client");
      }
      const confirmed = await createNotificationsApi(client, requestIdentity ?? undefined).updatePreferences({
        [channel]: nextEnabled,
      });
      setPreferences(confirmed);
      // #1866 — every other save on this screen confirms; this one used to
      // succeed in silence, leaving a stored preference indistinguishable from
      // a dropped one. The switch position is not the confirmation: it flips
      // optimistically above, before the PATCH is even sent.
      //
      // Quote the SERVER's stored value, never `nextEnabled`. If the backend
      // stored something else (verification lapsed between the read and the
      // write, or a partial payload coerced to false), echoing the tap would
      // report a choice the member does not have, contradicting the switch
      // sitting right next to the toast.
      const words = CHANNEL_TOAST[channel];
      toast.show(tc(confirmed[channel].enabled ? words.on : words.off));
    } catch (error) {
      setPreferences(previous);
      toast.show(tc(userErrorMessageFromUnknown(error, toastErrorMessages.submitRequestFailed)));
    } finally {
      setPendingChannel(null);
    }
  };

  const submitEmailToggle = (nextEnabled: boolean) => submitChannelToggle("email", nextEnabled);

  const updatePushPreference = async (enabled: boolean): Promise<boolean> => {
    const requestIdentity = formOwnerRef.current;
    if (env.accountDataSource === "backend" && !requestIdentity) {
      throw new Error("The signed-in account changed.");
    }
    const client = await getSharedMobileApiClient(env.apiUrl);
    if (!client) {
      throw new Error("No session client");
    }
    const confirmed = await createNotificationsApi(client, requestIdentity ?? undefined).updatePreferences({
      push: enabled,
    });
    setPreferences(confirmed);
    return confirmed.push.enabled;
  };

  const runPushEnable = async (fromPrimer: boolean) => {
    if (pendingChannel || !loaded || pushEnableInFlightRef.current) return;
    pushEnableInFlightRef.current = true;
    setPendingChannel("push");
    setPushFeedback(null);
    if (fromPrimer) {
      trackPushPermissionRequested();
    }
    try {
      const status = await completePushOptIn({
        register: () => requestCurrentPlatformPushRegistration(locale),
        updatePreference: () => updatePushPreference(true),
        readPreference: readServerPushPreferenceEnabled,
        unregister: unregisterCurrentPlatformPushDevice,
        ensurePreferenceDisabled: () => updatePushPreference(false),
      });
      if (fromPrimer) {
        if (status === "enabled") {
          trackPushPermissionGranted();
        } else if (status === "denied") {
          trackPushPermissionDenied();
        }
      } else if (status === "denied") {
        trackPushPermissionDenied({ isReprompt: true });
      }
      setPushFeedback(status);
    } finally {
      pushEnableInFlightRef.current = false;
      setPendingChannel(null);
    }
  };
  const runPushEnableRef = useRef(runPushEnable);
  runPushEnableRef.current = runPushEnable;

  /**
   * Account Settings toggle only — never cold start (#2650).
   * Undetermined → in-app primer, then OS sheet.
   * Denied → surface denied state (Open Settings CTA); do not burn Retry.
   */
  const submitPushEnable = async () => {
    if (pendingChannel || !loaded || showPushPrimer) return;
    const permission = await peekCurrentPlatformPushPermissionStatus();
    if (permission === "undetermined") {
      setShowPushPrimer(true);
      return;
    }
    if (permission === "denied") {
      trackPushPermissionDenied({ isReprompt: true });
      setPushFeedback("denied");
      return;
    }
    await runPushEnable(false);
  };

  const confirmPushPrimer = () => {
    if (pushEnableInFlightRef.current || pendingChannel) return;
    setShowPushPrimer(false);
    void runPushEnable(true);
  };

  const dismissPushPrimer = () => {
    setShowPushPrimer(false);
  };

  const openPushSettings = async () => {
    const result = await openAppSettings({ surface: "notifications" });
    trackPushOpenSettings({
      outcome: result.ok ? "opened" : result.reason === "unsupported_platform" ? "unsupported" : "failed",
      ...(result.ok ? { method: result.method } : {}),
    });
  };

  // After Open Settings, re-peek when the app returns — same recovery loop as
  // GoGoTrack Usage Access. If the OS grant flipped on, finish registration.
  useEffect(() => {
    if (pushFeedback !== "denied") return;
    const subscription = AppState.addEventListener("change", (next) => {
      if (next !== "active") return;
      void (async () => {
        const permission = await peekCurrentPlatformPushPermissionStatus();
        if (permission === "granted") {
          await runPushEnableRef.current(false);
        }
      })();
    });
    return () => subscription.remove();
  }, [pushFeedback]);

  const submitPushDisable = async () => {
    if (pendingChannel || !loaded) return;
    setPendingChannel("push");
    const status = await disablePushOptIn(() => updatePushPreference(false));
    setPushFeedback(status);
    setPendingChannel(null);
  };

  const pushStatus: NotificationPushStatus =
    !loaded || pendingChannel === "push"
      ? "loading"
      : !isPushNotificationsEnabled()
        ? "disabled-build"
        : preferences.push.enabled
          ? preferences.push.available
            ? "enabled"
            : "retry"
          : (pushFeedback ?? "disabled");

  return {
    confirmPushPrimer,
    dismissPushPrimer,
    loaded,
    openPushSettings,
    pendingChannel,
    preferences,
    pushStatus,
    showPushPrimer,
    submitEmailToggle,
    submitLineToggle: (nextEnabled: boolean) => submitChannelToggle("line", nextEnabled),
    submitPromosToggle: (nextEnabled: boolean) => submitChannelToggle("marketingInApp", nextEnabled),
    submitPushDisable,
    submitPushEnable,
  };
}
