import type {
  GoGoTrackActivationRequest,
  GoGoTrackActivationResponse,
  GoGoTrackDetectionRequest,
  GoGoTrackDetectionResponse,
} from "./api";
import type { GoGoTrackDetector } from "./detector";
import { createGoGoTrackDetectionRunner } from "./detectionRunner";
import {
  resolveGoGoTrackActivationKey,
  runExclusiveGoGoTrackActivation,
} from "./activationMutex";
import {
  trackGoGoTrackActivationCompleted,
  trackGoGoTrackPermissionDenied,
  trackGoGoTrackPermissionGranted,
  trackGoGoTrackPermissionRequested,
  trackGoGoTrackOpenSettings,
} from "./telemetry";

export type GoGoTrackMatch = {
  packageName: string;
  response: GoGoTrackDetectionResponse;
};

function isActionableActivateMatch(match: GoGoTrackMatch | null): boolean {
  return Boolean(
    match?.response.matched && match.response.recommendedAction === "activate",
  );
}

export type GoGoTrackSessionState = {
  supported: boolean;
  permissionGranted: boolean;
  running: boolean;
  lastMatch: GoGoTrackMatch | null;
};

type SessionApi = {
  detect(
    request: GoGoTrackDetectionRequest,
  ): Promise<GoGoTrackDetectionResponse>;
  activate?(
    request: GoGoTrackActivationRequest,
  ): Promise<GoGoTrackActivationResponse>;
};

export type GoGoTrackStartResult =
  | { started: true }
  | {
      started: false;
      reason: "android_unsupported" | "usage_permission_denied";
    };

export type GoGoTrackSessionOptions = {
  api: SessionApi;
  detector: GoGoTrackDetector;
  /**
   * #973 — passed straight through to the detection runner, where it decides
   * whether a foreground package may be uploaded at all. Required here for the
   * same reason it is required there: broad upload must not be reachable by
   * forgetting a field.
   */
  isMerchantPackage: (packageName: string) => boolean;
  appVersion?: string;
  cooldownMs?: number;
  now?: () => Date;
  onChange?: () => void;
};

/**
 * Pure orchestration over the detection runner: Usage-Access permission flow,
 * start/stop lifecycle, polling, and the surfaced merchant match. Node-testable
 * (no React) — the `useGoGoTrack` hook is a thin wrapper that re-renders on
 * `onChange`. Foreground-only MVP: the poll cadence is driven by the caller.
 */
export function createGoGoTrackSession(options: GoGoTrackSessionOptions) {
  let permissionGranted = false;
  let running = false;
  let lastMatch: GoGoTrackMatch | null = null;
  let matchedDuringPoll = false;

  const emitChange = () => options.onChange?.();

  const runner = createGoGoTrackDetectionRunner({
    api: options.api,
    appVersion: options.appVersion,
    cooldownMs: options.cooldownMs,
    detector: options.detector,
    isMerchantPackage: options.isMerchantPackage,
    now: options.now,
    onDetection: (event) => {
      if (event.response.matched) {
        matchedDuringPoll = true;
        lastMatch = event;
        emitChange();
      }
    },
  });

  return {
    getState(): GoGoTrackSessionState {
      return {
        supported: options.detector.isAndroidSupported(),
        permissionGranted,
        running,
        lastMatch,
      };
    },

    async refreshPermission(): Promise<boolean> {
      // Phase B telemetry — record the transition, not the poll. If the OS
      // says "still granted" or "still denied" between refreshes we stay
      // quiet; only the flip from unknown/denied → granted (or the reverse)
      // is a real user-visible event worth counting.
      const previousGranted = permissionGranted;
      permissionGranted = await options.detector.hasUsageAccessPermission();
      if (permissionGranted !== previousGranted) {
        if (permissionGranted) {
          trackGoGoTrackPermissionGranted({ permissionType: "usage_access" });
        } else {
          trackGoGoTrackPermissionDenied({ permissionType: "usage_access" });
        }
      }
      emitChange();
      return permissionGranted;
    },

    async requestPermission(): Promise<void> {
      // Phase B telemetry — record the ask BEFORE the OS-settings hand-off
      // fires. If the intent silently fails or the user backgrounds the
      // app, we still know they tapped 'ask'.
      trackGoGoTrackPermissionRequested({ permissionType: "usage_access" });
      await options.detector.openUsageAccessSettings();
      // T6 (#2653): align Usage Access settings hand-off with push/spend
      // open_settings funnel (native intent; treat successful await as opened).
      trackGoGoTrackOpenSettings({
        permissionType: "usage_access",
        outcome: "opened",
      });
    },

    async start(): Promise<GoGoTrackStartResult> {
      const result = await runner.start();
      if (result.started) {
        permissionGranted = true;
        running = true;
      } else {
        running = false;
        if (result.reason === "usage_permission_denied") {
          permissionGranted = false;
        }
      }
      emitChange();
      return result.started
        ? { started: true }
        : { started: false, reason: result.reason };
    },

    async stop(): Promise<void> {
      running = false;
      await runner.stop();
      emitChange();
    },

    async poll(): Promise<void> {
      matchedDuringPoll = false;
      let result: Awaited<ReturnType<typeof runner.pollForegroundPackage>>;
      try {
        result = await runner.pollForegroundPackage();
      } catch {
        if (lastMatch) {
          lastMatch = null;
          emitChange();
        }
        return;
      }
      const pendingActivation = isActionableActivateMatch(lastMatch);

      // UsageStats reports the recent merchant even after the user returns to
      // GoGoCash; keep the surfaced match when poll hits the per-package cooldown.
      if (
        result.suppressed &&
        pendingActivation &&
        lastMatch != null &&
        result.packageName === lastMatch.packageName
      ) {
        return;
      }

      const shouldClearMatch =
        !result.detected || (!result.suppressed && !matchedDuringPoll);
      if (shouldClearMatch && lastMatch != null) {
        lastMatch = null;
        emitChange();
      }
    },

    // Activates cashback for the surfaced match: turns lastMatch into an
    // activation request, returns the tracking deeplink for the caller to open.
    // Null when there's no actionable match or the api can't activate.
    async activate(): Promise<{ deeplink: string } | null> {
      const match = lastMatch?.response;
      if (
        !match?.matched ||
        match.merchantId == null ||
        match.offerId == null ||
        match.networkMerchantId == null ||
        !options.api.activate
      ) {
        return null;
      }

      const merchantId = match.merchantId;
      const offerId = match.offerId;
      const networkMerchantId = match.networkMerchantId;

      const result = await runExclusiveGoGoTrackActivation(
        resolveGoGoTrackActivationKey({
          detectionEventId: match.detectionEventId,
          merchantId,
          offerId,
          networkMerchantId,
        }),
        async () => {
          const activation = await options.api.activate!({
            detectionEventId: match.detectionEventId,
            merchantId,
            offerId,
            networkMerchantId,
            source: "gototrack",
          });
          trackGoGoTrackActivationCompleted({
            merchantId,
            activationEventId: activation.activationEventId,
            offerId,
            networkMerchantId,
            source: "gototrack",
            merchantName: match.merchantName,
          });
          return { deeplink: activation.deeplink };
        },
      );
      return result;
    },
  };
}

export type GoGoTrackSession = ReturnType<typeof createGoGoTrackSession>;
