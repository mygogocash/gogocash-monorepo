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
   * Empty fails closed (same as the JS detection runner).
   */
  merchantPackages: readonly string[];
};

export type ResolveBackgroundPromptMonitorConfigOptions = {
  merchantPackages?: readonly string[];
};

/** Reads session + env for the native background monitor SharedPreferences sync. */
export async function resolveBackgroundPromptMonitorConfig(
  enabled: boolean,
  options: ResolveBackgroundPromptMonitorConfigOptions = {},
): Promise<BackgroundPromptMonitorConfig> {
  const sessionStore = await getSharedSessionStore();
  const session = sessionStore ? await sessionStore.getSession() : null;
  const authToken =
    session && typeof session.access_token === "string"
      ? session.access_token
      : null;

  return {
    enabled,
    authToken,
    apiBaseUrl: getMobileEnv().apiUrl,
    merchantPackages: options.merchantPackages ?? [],
  };
}

export async function syncBackgroundPromptMonitorConfig(
  detector: GoGoTrackDetector,
  enabled: boolean,
  merchantPackages: readonly string[] = [],
): Promise<void> {
  if (!detector.syncBackgroundPromptConfig) {
    return;
  }

  const config = await resolveBackgroundPromptMonitorConfig(enabled, {
    merchantPackages,
  });
  await detector.syncBackgroundPromptConfig(config);
}
