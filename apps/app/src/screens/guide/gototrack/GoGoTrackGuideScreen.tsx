import { Redirect, useRouter } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppState, Platform } from "react-native";

import { getGoGoTrackMode, type GoGoTrackMode } from "@mobile/config/featureFlags";
import type { GoGoTrackSettingsUpdate } from "@mobile/gototrack/api";
import { createUnsupportedGoGoTrackDetector, type GoGoTrackDetector } from "@mobile/gototrack/detector";
import { GoGoTrackDetectionBanner } from "@mobile/gototrack/GoGoTrackDetectionBanner";
import {
  askGoGoTrackNotificationPermission,
  readGoGoTrackNotificationPermission,
} from "@mobile/gototrack/notificationPermission";
import { useGoGoTrack, type RefreshPermissionOptions } from "@mobile/gototrack/useGoGoTrack";
import { useGoGoTrackApi } from "@mobile/gototrack/useGoGoTrackApi";
import { useGoGoTrackBackgroundPrompts } from "@mobile/gototrack/useGoGoTrackBackgroundPrompts";
import { useGoGoTrackMerchants } from "@mobile/gototrack/useGoGoTrackMerchants";
import { useGoGoTrackSettings } from "@mobile/gototrack/useGoGoTrackSettings";
import { useToast } from "@mobile/hooks/useToast";
import { toastErrorMessages } from "@mobile/i18n/toastMessages";
import { useActiveLocale, useCopy } from "@mobile/i18n/useCopy";
import { playHaptic } from "@mobile/lib/hapticMoment";
import { useSessionAppChrome } from "@mobile/navigation/appChrome";
import { goBackOr } from "@mobile/navigation/goBackOr";

import { GoGoTrackGuide, type GoGoTrackGuideRecentRow } from "./GoGoTrackGuide";
import { GOTOTRACK_GUIDE_COPY as COPY } from "./gototrackGuideCopy";
import {
  resolveGoGoTrackActivationTime,
  resolveGoGoTrackPageState,
  resolveGoGoTrackReminderOn,
  resolveRecentGoGoTrackActivations,
  supportedGoGoTrackShops,
} from "./gototrackGuideModel";

/** What the page reads and writes; the test seam (production uses the authed live api). */
export type GoGoTrackGuideApi = {
  getSettings(): Promise<unknown>;
  updateSettings(update: GoGoTrackSettingsUpdate): Promise<unknown>;
  getMerchants(country?: string): Promise<unknown>;
  getTimeline(): Promise<unknown>;
};

export type GoGoTrackGuideScreenProps = {
  /** The live platform detector; the route passes the native one. Defaults to the safe no-op. */
  detector?: GoGoTrackDetector;
  capabilityOverride?: GoGoTrackMode;
  /** Test seam: undefined uses the live api, null runs with no server. */
  api?: GoGoTrackGuideApi | null;
  /** Android's API level (Platform.Version); picks how the notifications permission is asked. */
  androidApiLevel?: number | null;
  now?: () => number;
};

/** The Usage Access permission surface needs no detection: it never polls, so it uploads nothing (#973). */
const PERMISSION_ONLY_API = { detect: async () => ({ matched: false }) };

function defaultAndroidApiLevel(): number | null {
  return Platform.OS === "android" && typeof Platform.Version === "number" ? Platform.Version : null;
}

/** GET /gototrack/timeline while GoGoTrack is on; refreshed when the member comes back to the app. */
function useTimeline(api: Pick<GoGoTrackGuideApi, "getTimeline"> | null, enabled: boolean, refreshKey: number): unknown {
  const [timeline, setTimeline] = useState<unknown>(null);
  useEffect(() => {
    if (!api || !enabled) return undefined;
    let active = true;
    api.getTimeline().then(
      (data) => {
        if (active) setTimeline(data);
      },
      () => {
        // The section stays hidden; the page works without it.
      },
    );
    return () => {
      active = false;
    };
  }, [api, enabled, refreshKey]);
  return timeline;
}

/**
 * The GoGoTrack page's wiring (design approved 2026-10-23). "Turn on
 * GoGoTrack" is the one deliberate act that sets the server opt-in
 * (`enabled: true`): at once when Usage Access is already granted, else after
 * the member comes back from Android's Usage Access screen with it on. "Turn
 * off GoGoTrack" clears the opt-in and the reminder, and stops the monitor.
 * The reminder switch asks for the notifications permission and shows what the
 * phone really allows.
 */
export function GoGoTrackGuideScreen({
  androidApiLevel = defaultAndroidApiLevel(),
  api: apiOverride,
  capabilityOverride,
  detector = createUnsupportedGoGoTrackDetector(),
  now = Date.now,
}: GoGoTrackGuideScreenProps) {
  const router = useRouter();
  const tc = useCopy();
  const locale = useActiveLocale();
  const toast = useToast();
  const chrome = useSessionAppChrome();
  const capability = capabilityOverride ?? getGoGoTrackMode();
  const automatic = capability === "automatic" && detector.isAndroidSupported();

  const { featureEnabled, retrySettings, settings, settingsFailed, settingsKnown, setFields } = useGoGoTrackSettings(apiOverride, {
    onPersistError: () => toast.show(tc(toastErrorMessages.saveGoGoTrackSettingsFailed)),
  });
  const { loading: merchantsLoading, merchants } = useGoGoTrackMerchants(undefined, apiOverride);
  // Keeps the native monitor's token, switch and shop allowlist in step (no-op without the native module).
  useGoGoTrackBackgroundPrompts(detector);
  const { refreshPermission, requestPermission } = useGoGoTrack({
    api: PERMISSION_ONLY_API,
    detector,
    merchantPackages: [],
  });
  // A native check that fails reads as "not granted", never a page stuck loading.
  const checkUsageAccess = useCallback(
    (options?: RefreshPermissionOptions) => refreshPermission(options).catch(() => false),
    [refreshPermission],
  );

  const [usageAccess, setUsageAccess] = useState<boolean | null>(null);
  const [notifications, setNotifications] = useState<boolean | null>(null);
  const [allowOpen, setAllowOpen] = useState(false);
  const [denied, setDenied] = useState(false);
  const [turningOn, setTurningOn] = useState(false);
  const [returns, setReturns] = useState(0);
  // Intent that outlives a trip to Android settings: finish it when the member comes back.
  const pendingTurnOnRef = useRef(false);
  const askedUsageAccessRef = useRef(false);
  const pendingReminderRef = useRef(false);

  const state = resolveGoGoTrackPageState({
    detectorSupported: detector.isAndroidSupported(),
    featureEnabled,
    mode: capability === "catalog" ? "catalog" : "automatic",
    optedIn: settings.enabled,
    settingsFailed,
    settingsKnown,
    usageAccess,
  });
  const shops = useMemo(() => supportedGoGoTrackShops(merchants, automatic ? "automatic" : "catalog"), [automatic, merchants]);

  /**
   * The opt-in, deliberately: with the reminder on where the phone already
   * allows notifications. Synchronous on purpose: callers read the phone first,
   * so Usage Access, the sheet and the write land in one render, and Off never
   * flashes between the grant and the opt-in.
   */
  const commitTurnOn = useCallback(
    (notificationsAllowed: boolean | null) => {
      setFields({
        enabled: true,
        usageStatsEnabled: true,
        ...(notificationsAllowed === true ? { backgroundPromptsEnabled: true } : {}),
      });
    },
    [setFields],
  );

  // Read the phone's answers once on open (Android with the detector only).
  useEffect(() => {
    if (!automatic) return;
    let active = true;
    void checkUsageAccess().then((granted) => {
      if (active) setUsageAccess(granted);
    });
    void readGoGoTrackNotificationPermission(detector).then((allowed) => {
      if (active) setNotifications(allowed);
    });
    return () => {
      active = false;
    };
  }, [automatic, checkUsageAccess, detector]);

  // Coming back from Android settings: re-read both, and finish what the member started.
  const onReturnRef = useRef<() => Promise<void>>(async () => undefined);
  onReturnRef.current = async () => {
    if (!automatic) return;
    setReturns((count) => count + 1);
    const granted = await checkUsageAccess({ fromForeground: true });
    const allowed = await readGoGoTrackNotificationPermission(detector);
    // Everything below is synchronous, so it lands in one render.
    setUsageAccess(granted);
    setNotifications(allowed);
    if (pendingTurnOnRef.current) {
      if (granted) {
        pendingTurnOnRef.current = false;
        askedUsageAccessRef.current = false;
        setAllowOpen(false);
        setDenied(false);
        commitTurnOn(allowed);
      } else if (askedUsageAccessRef.current) {
        setDenied(true);
      }
    }
    // One trip to Android's notification settings answers one tap: on if the
    // member allowed it, otherwise the switch stays off until they tap again.
    if (pendingReminderRef.current) {
      pendingReminderRef.current = false;
      if (allowed !== false) setFields({ backgroundPromptsEnabled: true });
    }
  };
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (next) => {
      if (next === "active") void onReturnRef.current();
    });
    return () => subscription.remove();
  }, []);

  const liveApi = useGoGoTrackApi();
  const timelineApi = apiOverride === undefined ? liveApi : apiOverride;
  const timeline = useTimeline(timelineApi, state === "on", returns);
  const recent: GoGoTrackGuideRecentRow[] = useMemo(() => {
    const nowMs = now();
    return resolveRecentGoGoTrackActivations(timeline, merchants).flatMap((row) => {
      const time = resolveGoGoTrackActivationTime(row.at, nowMs, locale);
      if (!time) return [];
      const words =
        time.kind === "today"
          ? tc(COPY.today, { time: time.time })
          : time.kind === "yesterday"
            ? tc(COPY.yesterday, { time: time.time })
            : time.text;
      return [{ id: row.id, mark: row.mark, name: row.name, time: words }];
    });
  }, [locale, merchants, now, tc, timeline]);

  // The rollout guard sits below the hooks so their order stays unconditional.
  // A market that hides GoGoTrack hides the page too, as the Profile menu does.
  if (capability === "hidden" || chrome.features.gototrack === "hidden") {
    return <Redirect href="/profile" />;
  }

  const turnOn = async () => {
    if (turningOn) return;
    playHaptic("primaryPress");
    setTurningOn(true);
    try {
      const granted = await checkUsageAccess();
      const allowed = granted ? await readGoGoTrackNotificationPermission(detector) : null;
      setUsageAccess(granted);
      if (granted) {
        setNotifications(allowed);
        commitTurnOn(allowed);
        return;
      }
      pendingTurnOnRef.current = true;
      askedUsageAccessRef.current = false;
      setDenied(false);
      setAllowOpen(true);
    } finally {
      setTurningOn(false);
    }
  };

  const openUsageAccessSettings = () => {
    playHaptic("primaryPress");
    askedUsageAccessRef.current = true;
    void requestPermission();
  };

  const closeAllow = () => {
    pendingTurnOnRef.current = false;
    askedUsageAccessRef.current = false;
    setAllowOpen(false);
    setDenied(false);
  };

  const turnOff = () => {
    playHaptic("primaryPress");
    pendingReminderRef.current = false;
    // One write: the opt-in and the reminder off together. The settings hook
    // fires gototrack_disabled on the enabled true -> false change and turns
    // the native monitor off with the reminder.
    setFields({ enabled: false, backgroundPromptsEnabled: false });
    void detector.stopDetection().catch(() => undefined);
  };

  const reminderOn = resolveGoGoTrackReminderOn({ notifications, preference: settings.backgroundPromptsEnabled });
  const toggleReminder = async () => {
    playHaptic("toggle");
    if (reminderOn) {
      pendingReminderRef.current = false;
      setFields({ backgroundPromptsEnabled: false });
      return;
    }
    const allowed = await readGoGoTrackNotificationPermission(detector);
    if (allowed !== false) {
      pendingReminderRef.current = false;
      setNotifications(allowed);
      setFields({ backgroundPromptsEnabled: true });
      return;
    }
    pendingReminderRef.current = true;
    if (await askGoGoTrackNotificationPermission(detector, androidApiLevel)) {
      pendingReminderRef.current = false;
      setNotifications(true);
      setFields({ backgroundPromptsEnabled: true });
    }
  };

  return (
    <GoGoTrackGuide
      allow={{ denied, onClose: closeAllow, onOpenSettings: openUsageAccessSettings, visible: allowOpen }}
      nudge={<GoGoTrackDetectionBanner detector={detector} />}
      onBack={() => goBackOr(router, "/profile")}
      onGoLink={() => router.push("/golink")}
      onOpenShop={(id) => router.push(`/gototrack/merchant/${encodeURIComponent(id)}` as never)}
      onRetry={() => {
        playHaptic("primaryPress");
        retrySettings();
      }}
      onTurnOff={turnOff}
      recent={recent}
      reminder={{ on: reminderOn, onToggle: () => void toggleReminder() }}
      shops={shops}
      shopsLoading={merchantsLoading}
      state={state}
      turnOn={{ busy: turningOn, onPress: () => void turnOn() }}
    />
  );
}
