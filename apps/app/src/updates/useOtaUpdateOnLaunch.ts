import * as Updates from "expo-updates";
import { useEffect } from "react";
import { Platform } from "react-native";

import {
  logDistributionMarker,
  readNativeUpdateChannel,
} from "@mobile/config/distributionChannel";
import { LAUNCH_INTRO_HARD_CAP_MS } from "@mobile/launch/launchContract";
import { waitForLaunchOverlayDone } from "@mobile/launch/launchStore";
import { applyOtaUpdateIfAvailable } from "@mobile/updates/applyOtaUpdateIfAvailable";
import { logStagingAcceptanceMarker } from "@mobile/updates/stagingAcceptanceMarker";

/** Check for a staging/production OTA bundle once when the app shell mounts. */
export function useOtaUpdateOnLaunch() {
  useEffect(() => {
    logStagingAcceptanceMarker();
    logDistributionMarker();
    void applyOtaUpdateIfAvailable({
      checkForUpdateAsync: Updates.checkForUpdateAsync,
      fetchUpdateAsync: Updates.fetchUpdateAsync,
      reloadAsync: Updates.reloadAsync,
      isEnabled: Updates.isEnabled,
      platformOs: Platform.OS,
      updateChannel: readNativeUpdateChannel(),
      // Owner decision 8: never cut the launch overlay mid-motion. Resolves at
      // once when no overlay is up (flag off, web, launch already finished).
      waitBeforeReload: async () => {
        await waitForLaunchOverlayDone(LAUNCH_INTRO_HARD_CAP_MS);
      },
    });
  }, []);
}
