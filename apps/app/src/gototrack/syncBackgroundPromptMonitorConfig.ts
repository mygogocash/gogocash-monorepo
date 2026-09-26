import { ApiError } from "@mobile/api/client";
import {
  mobileSessionMatchesIdentity,
  type MobileSessionIdentity,
} from "@mobile/auth/session";
import { getMobileEnv } from "@mobile/config/env";
import { getSharedSessionStore } from "@mobile/auth/sharedSessionStore";

import type { GoGoTrackDetector } from "./detector";

export type BackgroundPromptMonitorConfig = {
  enabled: boolean;
  authToken: string | null;
  apiBaseUrl: string;
  /**
   * #973 — Android packages of the enabled merchant catalogue. The native
   * background monitor uploads a foreground package only when it appears here.
   * Empty fails closed (same as the JS detection runner) and clears the stored
   * list. Absent leaves the list the native side already stored (#2556): only
   * GoGoTrack screens load the catalogue, so syncs that do not have it (root
   * bridge, settings toggle) must not wipe it.
   */
  merchantPackages?: readonly string[];
};

export type ResolveBackgroundPromptMonitorConfigOptions = {
  expectedSessionIdentity?: MobileSessionIdentity;
  merchantPackages?: readonly string[];
};

type DetectorSyncState = {
  latestRequestId: number;
  tail: Promise<void>;
};

const detectorSyncStates = new WeakMap<GoGoTrackDetector, DetectorSyncState>();

async function assertBackgroundPromptSessionOwner(
  expectedSessionIdentity?: MobileSessionIdentity,
): Promise<void> {
  if (!expectedSessionIdentity) {
    return;
  }
  const sessionStore = await getSharedSessionStore();
  const session = sessionStore ? await sessionStore.getSession() : null;
  if (!mobileSessionMatchesIdentity(session, expectedSessionIdentity)) {
    throw new ApiError(
      "GoGoTrack session changed before monitor configuration.",
      0,
      "SESSION_CHANGED",
    );
  }
}

/** Reads session + env for the native background monitor SharedPreferences sync. */
export async function resolveBackgroundPromptMonitorConfig(
  enabled: boolean,
  options: ResolveBackgroundPromptMonitorConfigOptions = {},
): Promise<BackgroundPromptMonitorConfig> {
  const sessionStore = await getSharedSessionStore();
  const session = sessionStore ? await sessionStore.getSession() : null;
  if (
    options.expectedSessionIdentity &&
    !mobileSessionMatchesIdentity(session, options.expectedSessionIdentity)
  ) {
    throw new ApiError(
      "GoGoTrack session changed while resolving monitor configuration.",
      0,
      "SESSION_CHANGED",
    );
  }
  // Native storage only holds the session token while the monitor is on; a
  // disabled (or fail-closed) write passes null, which clears the stored copy.
  const authToken =
    enabled === true && session && typeof session.access_token === "string"
      ? session.access_token
      : null;

  return {
    enabled,
    authToken,
    apiBaseUrl: getMobileEnv().apiUrl,
    ...(options.merchantPackages !== undefined
      ? { merchantPackages: options.merchantPackages }
      : {}),
  };
}

export async function syncBackgroundPromptMonitorConfig(
  detector: GoGoTrackDetector,
  enabled: boolean,
  merchantPackages?: readonly string[],
  expectedSessionIdentity?: MobileSessionIdentity,
  onOwnedConfigApplied?: () => Promise<void>,
): Promise<void> {
  if (!detector.syncBackgroundPromptConfig) {
    return;
  }

  const state = detectorSyncStates.get(detector) ?? {
    latestRequestId: 0,
    tail: Promise.resolve(),
  };
  const requestId = state.latestRequestId + 1;
  state.latestRequestId = requestId;
  detectorSyncStates.set(detector, state);

  const run = async () => {
    const config = await resolveBackgroundPromptMonitorConfig(enabled, {
      expectedSessionIdentity,
      merchantPackages,
    });

    // A later request superseded this one while its session/env snapshot was
    // resolving. Skipping the stale native write prevents an old enabled=true
    // request from resurrecting the monitor after logout requested false.
    if (state.latestRequestId !== requestId) {
      return;
    }
    // Resolve may await SecureStore/env work. Re-check at the final JS boundary
    // immediately before invoking the native write so A settings can never be
    // paired with a token that now belongs to B.
    let nativeWriteStarted = false;
    try {
      await assertBackgroundPromptSessionOwner(expectedSessionIdentity);
      nativeWriteStarted = true;
      await detector.syncBackgroundPromptConfig?.(config);
      await assertBackgroundPromptSessionOwner(expectedSessionIdentity);
      await onOwnedConfigApplied?.();
      await assertBackgroundPromptSessionOwner(expectedSessionIdentity);
    } catch (error) {
      // If no newer B sync is queued, immediately fail closed after a switch
      // that occurred during the native call. When B is already queued, its
      // request runs next and remains the last writer.
      if (
        nativeWriteStarted &&
        error instanceof ApiError &&
        error.code === "SESSION_CHANGED" &&
        state.latestRequestId === requestId
      ) {
        try {
          const disabledConfig =
            await resolveBackgroundPromptMonitorConfig(false);
          await detector.syncBackgroundPromptConfig?.(disabledConfig);
        } catch {
          // Preserve the ownership error; logout/account bridge retry paths
          // remain responsible for a transient native disable failure.
        }
      }
      throw error;
    }
  };

  const current = state.tail.catch(() => undefined).then(run);
  state.tail = current;
  try {
    await current;
  } finally {
    if (state.tail === current) {
      detectorSyncStates.delete(detector);
    }
  }
}
