import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo, useSyncExternalStore } from "react";

import { ApiError } from "@mobile/api/client";
import {
  resolveMobileSessionIdentity,
  type MobileSessionIdentity,
} from "@mobile/auth/session";
import { hasUsableMobileSessionToken } from "@mobile/auth/sessionValidity";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { getMobileEnv } from "@mobile/config/env";

import type { GoGoTrackSettingsUpdate } from "./api";
import {
  resolveGoGoTrackSettingsOverrideQueryKey,
  resolveGoGoTrackSettingsQueryKey,
  resolveGoGoTrackSettingsSessionScope,
} from "./gototrackSettingsQueryKey";
import { writeBackgroundPromptsEnabled } from "./promptSettingsStorage";
import { trackGoGoTrackDisabled } from "./telemetry";
import { useGoGoTrackApi } from "./useGoGoTrackApi";

export type GoGoTrackSettingsState = {
  enabled: boolean;
  usageStatsEnabled: boolean;
  notificationListenerEnabled: boolean;
  screenshotRecoveryEnabled: boolean;
  backgroundPromptsEnabled: boolean;
};

export type GoGoTrackSettingsField = keyof GoGoTrackSettingsState;

/**
 * What the shared cache holds: the member's settings plus the server kill
 * switch. `featureEnabled` is read-only (never part of a write), so it stays
 * out of `GoGoTrackSettingsState` and its writable field names.
 */
type GoGoTrackSettingsCache = GoGoTrackSettingsState & {
  /** `feature_enabled` from GET /gototrack/settings; false = paused for everyone (gototrack-gate.ts). */
  featureEnabled?: boolean;
};

/** The stable code the API's kill switch answers with (apps/api gototrack-gate.ts). */
const GOTOTRACK_DISABLED_CODE = "GOTOTRACK_DISABLED";

type SettingsApi = {
  getSettings(): Promise<unknown>;
  updateSettings(update: GoGoTrackSettingsUpdate): Promise<unknown>;
};

const DEFAULTS: GoGoTrackSettingsState = {
  enabled: false,
  usageStatsEnabled: false,
  notificationListenerEnabled: false,
  screenshotRecoveryEnabled: true,
  backgroundPromptsEnabled: false,
};

export const OFFLINE_GOTOTRACK_SETTINGS_QUERY_KEY = ["gototrack-settings", "offline"] as const;

let offlineSettingsSnapshot: GoGoTrackSettingsState = { ...DEFAULTS };
const offlineSettingsListeners = new Set<() => void>();

function subscribeOfflineSettings(onStoreChange: () => void) {
  offlineSettingsListeners.add(onStoreChange);
  return () => {
    offlineSettingsListeners.delete(onStoreChange);
  };
}

function getOfflineSettingsSnapshot() {
  return offlineSettingsSnapshot;
}

function publishOfflineSettings(next: GoGoTrackSettingsState) {
  offlineSettingsSnapshot = next;
  for (const listener of offlineSettingsListeners) {
    listener();
  }
}

export function resetOfflineGoGoTrackSettingsForTests(): void {
  offlineSettingsSnapshot = { ...DEFAULTS };
  for (const listener of offlineSettingsListeners) {
    listener();
  }
}

function normalize(data: unknown): GoGoTrackSettingsCache {
  const d = (data ?? {}) as Record<string, unknown>;
  return {
    // Only an explicit false pauses: an older API without the field is on.
    featureEnabled: d.feature_enabled !== false,
    enabled: Boolean(d.enabled),
    usageStatsEnabled: Boolean(d.usage_stats_enabled),
    notificationListenerEnabled: Boolean(d.notification_listener_enabled),
    screenshotRecoveryEnabled:
      d.screenshot_recovery_enabled == null
        ? true
        : Boolean(d.screenshot_recovery_enabled),
    backgroundPromptsEnabled: Boolean(d.background_prompts_enabled),
  };
}

async function defaultSyncMonitor(
  enabled: boolean,
  expectedSessionIdentity: MobileSessionIdentity,
  onOwnedConfigApplied?: () => Promise<void>,
): Promise<void> {
  const [{ gototrackDetector }, { syncBackgroundPromptMonitorConfig }] =
    await Promise.all([
      import("./detectorInstance"),
      import("./syncBackgroundPromptMonitorConfig"),
    ]);
  // Toggle-only sync: keep the native merchant allowlist (#2556). The screen's
  // useGoGoTrackBackgroundPrompts pushes the catalogue separately.
  await syncBackgroundPromptMonitorConfig(
    gototrackDetector,
    enabled,
    undefined,
    expectedSessionIdentity,
    onOwnedConfigApplied,
  );
}

let backgroundPromptPreferenceMutationTail: Promise<void> = Promise.resolve();

function persistLiveBackgroundPromptPreference(
  enabled: boolean,
  expectedSessionIdentity: MobileSessionIdentity,
): Promise<void> {
  const run = async () => {
    try {
      // The sync helper validates the owner immediately before/after both the
      // native config and this storage write. Keeping them inside one guarded
      // operation removes the A-native/B-preference gap between two awaits.
      await defaultSyncMonitor(enabled, expectedSessionIdentity, () =>
        writeBackgroundPromptsEnabled(enabled),
      );
    } catch (error) {
      if (error instanceof ApiError && error.code === "SESSION_CHANGED") {
        // Global preference is fail-closed on account replacement. The queue
        // makes a legitimate B update (if waiting) the final writer.
        await writeBackgroundPromptsEnabled(false);
      }
      throw error;
    }
  };

  const result = backgroundPromptPreferenceMutationTail.then(run, run);
  backgroundPromptPreferenceMutationTail = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

/**
 * Loads + persists GoGoTrack privacy settings via a shared React Query cache so
 * stacked hub/permissions/settings screens stay in sync. Toggling is optimistic.
 */
export function useGoGoTrackSettings(
  apiOverride?: SettingsApi | null,
  options?: {
    onPersistError?: (field: GoGoTrackSettingsField) => void;
    syncMonitor?: (enabled: boolean) => void;
  },
) {
  const env = useMemo(() => getMobileEnv(), []);
  const session = useMobileSessionSnapshot();
  const accessToken =
    typeof session?.access_token === "string" ? session.access_token : null;
  const accountId = typeof session?._id === "string" ? session._id : null;
  const requestIdentity = useMemo(
    () => resolveMobileSessionIdentity(session),
    [accessToken, accountId],
  );
  const liveApi = useGoGoTrackApi();
  const api = apiOverride === undefined ? liveApi : apiOverride;
  const queryClient = useQueryClient();
  const onPersistError = options?.onPersistError;
  const overrideSyncMonitor = options?.syncMonitor;
  const offlineSettings = useSyncExternalStore(
    subscribeOfflineSettings,
    getOfflineSettingsSnapshot,
    getOfflineSettingsSnapshot,
  );

  const queryKey = useMemo(() => {
    if (!api) {
      return OFFLINE_GOTOTRACK_SETTINGS_QUERY_KEY;
    }
    if (apiOverride !== undefined) {
      return resolveGoGoTrackSettingsOverrideQueryKey(api);
    }
    return resolveGoGoTrackSettingsQueryKey(
      env.apiUrl ?? "",
      resolveGoGoTrackSettingsSessionScope(session),
    );
  }, [api, apiOverride, env.apiUrl, session]);

  // PH-0.2 — live path requires a usable backend JWT so the root
  // GoGoTrackBackgroundPromptBridge cannot storm /gototrack/settings.
  // Explicit apiOverride (unit/render tests) keeps Boolean(api) enablement.
  const canFetchSettings =
    apiOverride !== undefined
      ? Boolean(api)
      : Boolean(api) &&
        env.accountDataSource === "backend" &&
        hasUsableMobileSessionToken(session, "backend");

  const query = useQuery({
    queryKey,
    enabled: canFetchSettings,
    queryFn: () => api!.getSettings().then(normalize),
    staleTime: 60_000,
    refetchOnWindowFocus: false,
    retry: (failureCount, error) => {
      if (
        error instanceof ApiError &&
        (error.status === 401 || error.status === 403)
      ) {
        return false;
      }
      return failureCount < 2;
    },
  });

  const cached: GoGoTrackSettingsCache = canFetchSettings
    ? (query.data ?? DEFAULTS)
    : api
      ? DEFAULTS
      : offlineSettings;
  // The cache entry is replaced, never mutated, so its identity is the key.
  const settings = useMemo<GoGoTrackSettingsState>(() => {
    const { featureEnabled: _killSwitch, ...memberSettings } = cached;
    return memberSettings;
  }, [cached]);
  const isSettingsReady = canFetchSettings
    ? query.isFetched && !query.isLoading
    : false;
  // Whether `settings` is the answer rather than a placeholder: the server's
  // once it loads, or at once where no server copy will ever come (no api, a
  // fixtures build, no usable backend JWT). A live session whose api client is
  // still being built is not known yet, so a page never flashes defaults. A
  // failed load is not an answer either (`settingsFailed`): its defaults must
  // not be shown, or written back, as the member's choice.
  const liveApiExpected =
    apiOverride === undefined
      ? env.accountDataSource === "backend" &&
        hasUsableMobileSessionToken(session, "backend")
      : api !== null;
  const settingsFailed =
    canFetchSettings && query.isError && query.data === undefined;
  const settingsKnown = canFetchSettings
    ? isSettingsReady && !settingsFailed
    : !liveApiExpected;
  const featureEnabled = cached.featureEnabled !== false;
  const refetchSettings = query.refetch;
  const retrySettings = useCallback(() => {
    void refetchSettings();
  }, [refetchSettings]);

  const setFields = useCallback(
    (partial: Partial<GoGoTrackSettingsState>) => {
      // F1 — batch write. The pre-fix "Enable all" and "usage-access on"
      // paths called setField three times in parallel. Each optimistic
      // update read `queryClient.getQueryData` at the same instant, so
      // only the LAST of the three actually stuck, and the server saw
      // three racing POSTs whose ordering could quietly re-derive
      // `enabled` back to false. One intent, one write.
      const keys = Object.keys(partial) as GoGoTrackSettingsField[];
      const touched = keys.filter((field) => partial[field] !== undefined);
      if (touched.length === 0) {
        return;
      }

      const previous: GoGoTrackSettingsCache = api
        ? queryClient.getQueryData<GoGoTrackSettingsCache>(queryKey) ?? DEFAULTS
        : offlineSettingsSnapshot;

      const optimistic: GoGoTrackSettingsCache = { ...previous };
      for (const field of touched) {
        optimistic[field] = partial[field] as boolean;
      }

      if (api) {
        queryClient.setQueryData(queryKey, optimistic);
      } else {
        publishOfflineSettings(optimistic);
        queryClient.setQueryData(OFFLINE_GOTOTRACK_SETTINGS_QUERY_KEY, optimistic);
      }

      const backgroundPromptsTouched =
        partial.backgroundPromptsEnabled !== undefined;
      const nextBackgroundPrompts = optimistic.backgroundPromptsEnabled;
      const deferLiveBackgroundSideEffects =
        backgroundPromptsTouched &&
        apiOverride === undefined &&
        Boolean(api) &&
        requestIdentity !== null;

      if (backgroundPromptsTouched && !deferLiveBackgroundSideEffects) {
        void writeBackgroundPromptsEnabled(nextBackgroundPrompts);
        overrideSyncMonitor?.(nextBackgroundPrompts);
      }

      // Phase B telemetry — the true→false transition on `enabled` is the
      // one place we emit gototrack_disabled from settings. Emitting on
      // every sub-toggle would double-count (e.g. flipping usage-stats off
      // may cascade `enabled` off server-side, but locally we only see the
      // sub-field change). The `previous` vs `optimistic` diff is what
      // guards against re-emits on unrelated writes.
      if (previous.enabled && !optimistic.enabled) {
        trackGoGoTrackDisabled({ disableReason: "settings_toggle" });
      }

      if (!api) {
        return;
      }

      const payload: GoGoTrackSettingsUpdate = {};
      for (const field of touched) {
        (payload as Record<string, boolean>)[field] = partial[field] as boolean;
      }
      // Server also derives this, but sending it explicitly keeps the
      // client + server intent aligned and closes the "usage-access on
      // implies gototrack enabled" edge case for older API deploys.
      if (
        (partial.backgroundPromptsEnabled === true ||
          partial.usageStatsEnabled === true) &&
        partial.enabled !== false
      ) {
        payload.enabled = true;
      }

      void api
        .updateSettings(payload)
        .then(() => {
          if (
            deferLiveBackgroundSideEffects &&
            backgroundPromptsTouched &&
            requestIdentity
          ) {
            void persistLiveBackgroundPromptPreference(
              nextBackgroundPrompts,
              requestIdentity,
            ).catch(() => {
              // The pinned server write succeeded, but a later account switch
              // owns local/native state now. The preference helper fails closed.
            });
          }
        })
        .catch((error: unknown) => {
          // The kill switch answered: roll back AND record the pause, so the
          // page shows GoGoTrack as unavailable instead of a dead button. The
          // API's sanitiser only passes allowlisted codes, so a 503 usually
          // arrives bare: re-read the settings, whose `feature_enabled` says.
          const unavailable = error instanceof ApiError && error.status === 503;
          const paused = unavailable && error.code === GOTOTRACK_DISABLED_CODE;
          queryClient.setQueryData(
            queryKey,
            paused ? { ...previous, featureEnabled: false } : previous,
          );
          if (unavailable && !paused) {
            void queryClient.invalidateQueries({ exact: true, queryKey });
          }
          if (backgroundPromptsTouched && !deferLiveBackgroundSideEffects) {
            void writeBackgroundPromptsEnabled(
              previous.backgroundPromptsEnabled,
            );
            overrideSyncMonitor?.(previous.backgroundPromptsEnabled);
          }
          // Fire one persist-error per touched field so consumers keep
          // their per-field UI (e.g. red-toast on the exact toggle).
          for (const field of touched) {
            onPersistError?.(field);
          }
        });
    },
    [
      api,
      apiOverride,
      onPersistError,
      overrideSyncMonitor,
      queryClient,
      queryKey,
      requestIdentity,
    ],
  );

  const setField = useCallback(
    (field: GoGoTrackSettingsField, value: boolean) => {
      setFields({ [field]: value });
    },
    [setFields],
  );

  return {
    featureEnabled,
    isSettingsReady,
    retrySettings,
    settings,
    settingsFailed,
    settingsKnown,
    setField,
    setFields,
  };
}
