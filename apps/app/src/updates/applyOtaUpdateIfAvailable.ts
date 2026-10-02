import * as Updates from "expo-updates";

import { isDappStoreUpdateChannel } from "@mobile/config/distributionChannel";

export type OtaUpdateDeps = {
  checkForUpdateAsync: typeof Updates.checkForUpdateAsync;
  fetchUpdateAsync: typeof Updates.fetchUpdateAsync;
  reloadAsync: typeof Updates.reloadAsync;
  isEnabled: boolean;
  platformOs: string;
  /**
   * The binary's native expo-updates channel. Required so a call site cannot
   * forget it: the dApp Store channels (#2995) must never take an OTA, and
   * `checkAutomatically: "NEVER"` does not stop this explicit check.
   */
  updateChannel: string | undefined;
  /**
   * Resolves when it is safe to restart the JS bundle. Launch V2 passes the
   * launch overlay's exit (bounded by its 2.2 s hard cap) so a reload never
   * cuts the first-run intro. A rejection still reloads: the update is never
   * dropped because the hold failed.
   */
  waitBeforeReload?: () => Promise<void>;
};

/**
 * On native release/preview builds, download a pending EAS Update and reload so
 * JS fixes ship without reinstalling the APK. No-op on web and when expo-updates
 * is disabled (local dev client). Also a no-op on the Solana dApp Store
 * channels, which have no EAS branch (#2995).
 */
export async function applyOtaUpdateIfAvailable(
  deps: OtaUpdateDeps,
): Promise<"skipped" | "none" | "reloaded"> {
  if (
    deps.platformOs === "web" ||
    !deps.isEnabled ||
    isDappStoreUpdateChannel(deps.updateChannel)
  ) {
    return "skipped";
  }

  try {
    const result = await deps.checkForUpdateAsync();
    if (!result.isAvailable) {
      return "none";
    }
    await deps.fetchUpdateAsync();
    if (deps.waitBeforeReload) {
      await deps.waitBeforeReload().catch(() => {});
    }
    await deps.reloadAsync();
    return "reloaded";
  } catch {
    // Missing manifest, offline, or misconfigured dev client — keep running cached bundle.
    return "skipped";
  }
}
