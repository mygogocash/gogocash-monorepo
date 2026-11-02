import { useEffect } from "react";

import {
  defaultTrackingPromptDeps,
  startTrackingPromptOnLaunch,
} from "@mobile/ads/trackingPromptOnLaunch";

/**
 * Asks iOS for App Tracking Transparency once, on first launch (#5116).
 *
 * Renders nothing. Mounted in AppProviders inside routedContent, which renders
 * only once fonts and the session bootstrap are ready, so the first screen is
 * already up when the prompt can appear.
 */
export function TrackingPromptOnLaunch(): null {
  useEffect(() => startTrackingPromptOnLaunch(defaultTrackingPromptDeps()), []);

  return null;
}
