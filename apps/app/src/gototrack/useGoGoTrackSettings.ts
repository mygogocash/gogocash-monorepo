import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo, useSyncExternalStore } from "react";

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

function normalize(data: unknown): GoGoTrackSettingsState {
  const d = (data ?? {}) as Record<string, unknown>;
  return {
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

function defaultSyncMonitor(enabled: boolean): void {
  void (async () => {
    const [{ gototrackDetector }, { syncBackgroundPromptMonitorConfig }] =
      await Promise.all([
        import("./detectorInstance"),
        import("./syncBackgroundPromptMonitorConfig"),
      ]);
    await syncBackgroundPromptMonitorConfig(gototrackDetector, enabled);
  })().catch(() => {
    // Best-effort: foreground re-sync remains the fallback.
  });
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
  const liveApi = useGoGoTrackApi();
  const api = apiOverride === undefined ? liveApi : apiOverride;
  const queryClient = useQueryClient();
  const onPersistError = options?.onPersistError;
  const syncMonitor = options?.syncMonitor ?? defaultSyncMonitor;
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

  const query = useQuery({
    queryKey,
    enabled: Boolean(api),
    queryFn: () => api!.getSettings().then(normalize),
    staleTime: 60_000,
  });

  const settings = api ? (query.data ?? DEFAULTS) : offlineSettings;
  const isSettingsReady = api ? query.isFetched && !query.isLoading : false;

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

      const previous = api
        ? queryClient.getQueryData<GoGoTrackSettingsState>(queryKey) ?? DEFAULTS
        : offlineSettingsSnapshot;

      const optimistic: GoGoTrackSettingsState = { ...previous };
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

      if (backgroundPromptsTouched) {
        void writeBackgroundPromptsEnabled(nextBackgroundPrompts);
        syncMonitor(nextBackgroundPrompts);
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

      void api.updateSettings(payload).catch(() => {
        queryClient.setQueryData(queryKey, previous);
        if (backgroundPromptsTouched) {
          void writeBackgroundPromptsEnabled(previous.backgroundPromptsEnabled);
          syncMonitor(previous.backgroundPromptsEnabled);
        }
        // Fire one persist-error per touched field so consumers keep
        // their per-field UI (e.g. red-toast on the exact toggle).
        for (const field of touched) {
          onPersistError?.(field);
        }
      });
    },
    [api, onPersistError, queryClient, queryKey, syncMonitor],
  );

  const setField = useCallback(
    (field: GoGoTrackSettingsField, value: boolean) => {
      setFields({ [field]: value });
    },
    [setFields],
  );

  return { isSettingsReady, settings, setField, setFields };
}
