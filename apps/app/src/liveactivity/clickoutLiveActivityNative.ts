import { Platform } from "react-native";

import type { ClickoutLiveActivityFactoryLike } from "./clickoutLiveActivityBridge";

/**
 * The ONLY module that pulls the ActivityKit widget into the app graph.
 *
 * Isolated behind the bridge's lazy `require` so `expo-widgets` and `@expo/ui`
 * never enter the vitest node graph, and never load on Android or web where
 * ActivityKit does not exist. The bridge treats a throw here as "no native
 * module", so a missing binary degrades to no card rather than a crash.
 *
 * Keeping the import here (rather than inline in the bridge) also keeps knip
 * honest: this is a real entry under `src/**`, so the dependency reads as used.
 */
function loadFactory(): ClickoutLiveActivityFactoryLike | null {
  if (Platform.OS !== "ios") {
    return null;
  }

  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const widget = require("./clickoutLiveActivity.widget") as {
    default: ClickoutLiveActivityFactoryLike;
  };
  return widget.default ?? null;
}

export const clickoutLiveActivityFactory: ClickoutLiveActivityFactoryLike | null =
  loadFactory();
