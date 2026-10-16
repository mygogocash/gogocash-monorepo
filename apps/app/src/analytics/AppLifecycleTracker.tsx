import { useEffect, useRef } from "react";
import { AppState, Platform, type AppStateStatus } from "react-native";

import {
  classifyAppStateTransition,
  computeSessionDurationS,
  computeTimeSinceLastOpenH,
  isFirstInstall,
  nextLifecycleState,
  type AppLifecycleState,
  type AppLifecycleStatus,
} from "@mobile/analytics/appLifecycleCore";
import { armGoGoTrackPostActivationSurveyIfDue } from "@mobile/gototrack/telemetry";
import { readAnalyticsConsentGrantedSync } from "@mobile/pdpa/cookieConsentStorage";
import {
  trackAppBackgrounded,
  trackAppForegrounded,
  trackAppInstalled,
  trackAppOpened,
} from "@mobile/analytics/events";

/**
 * A session start is a cold open or a return to foreground. The GoGoTrack
 * survey arms only here (never at activation), and only with analytics consent
 * — without it the pending record is kept for a later consented session.
 */
function armDeferredSurveys(): void {
  if (!readAnalyticsConsentGrantedSync()) return;
  void armGoGoTrackPostActivationSurveyIfDue();
}

const APP_LIFECYCLE_STORAGE_KEY = "gogocash.analytics.lifecycle.v1";

async function readLifecycleState(): Promise<AppLifecycleState> {
  try {
    const secureStore = await import("expo-secure-store");
    const raw = (await secureStore.getItemAsync?.(APP_LIFECYCLE_STORAGE_KEY)) ?? null;
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Partial<AppLifecycleState>;
    return {
      installedAt: typeof parsed.installedAt === "number" ? parsed.installedAt : undefined,
      lastOpenAt: typeof parsed.lastOpenAt === "number" ? parsed.lastOpenAt : undefined,
    };
  } catch {
    return {};
  }
}

async function writeLifecycleState(state: AppLifecycleState): Promise<void> {
  try {
    const secureStore = await import("expo-secure-store");
    await secureStore.setItemAsync?.(APP_LIFECYCLE_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Non-fatal — lifecycle banding degrades gracefully without persisted state.
  }
}

/**
 * Native-only typed app lifecycle producer (PH-2.4). PostHog's automatic
 * `Application *` capture is disabled (captureAppLifecycleEvents: false in
 * createPostHogClient.native.ts) — this component is the ONLY source of
 * app_installed / app_opened / app_backgrounded / app_foregrounded. Web never
 * mounts the PostHog provider, so this is a no-op there.
 */
export function AppLifecycleTracker(): null {
  const sessionStartRef = useRef<number>(Date.now());
  const appStateRef = useRef<AppLifecycleStatus>(AppState.currentState as AppLifecycleStatus);

  useEffect(() => {
    if (Platform.OS === "web") return;

    let cancelled = false;

    void (async () => {
      const persisted = await readLifecycleState();
      if (cancelled) return;

      const now = Date.now();
      const firstInstall = isFirstInstall(persisted);
      const timeSinceLastOpenH = computeTimeSinceLastOpenH(now, persisted.lastOpenAt);

      if (firstInstall) {
        trackAppInstalled({ isReinstall: false });
      }
      trackAppOpened({ openSource: "cold", timeSinceLastOpenH });
      armDeferredSurveys();

      sessionStartRef.current = now;
      await writeLifecycleState(nextLifecycleState(persisted, now));
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (Platform.OS === "web") return;

    const subscription = AppState.addEventListener("change", (nextStatus: AppStateStatus) => {
      const transition = classifyAppStateTransition(
        appStateRef.current,
        nextStatus as AppLifecycleStatus,
      );

      if (transition === "backgrounded") {
        trackAppBackgrounded({
          sessionDurationS: computeSessionDurationS(Date.now(), sessionStartRef.current),
        });
      } else if (transition === "foregrounded") {
        sessionStartRef.current = Date.now();
        trackAppForegrounded({});
        armDeferredSurveys();
      }

      appStateRef.current = nextStatus as AppLifecycleStatus;
    });

    return () => subscription.remove();
  }, []);

  return null;
}
