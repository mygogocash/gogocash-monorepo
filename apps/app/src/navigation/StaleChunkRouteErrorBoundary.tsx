import { useEffect, useState } from "react";
import { Platform } from "react-native";
import {
  ErrorBoundary as ExpoRouterErrorBoundary,
  type ErrorBoundaryProps,
} from "expo-router";

import {
  readWebSessionStorage,
  reloadWebLocation,
  tryOneShotReloadForStaleChunk,
} from "@mobile/navigation/staleChunkRecovery";

/**
 * Root-route ErrorBoundary for the member web app (#5673).
 *
 * Detects Expo `AsyncRequireError` / chunk-load failures from a tab that
 * outlived a deploy, issues one `location.reload()`, and otherwise falls
 * through to expo-router's default error UI so non-chunk errors are never
 * swallowed into a blank page or a reload loop.
 */
export function StaleChunkRouteErrorBoundary({
  error,
  retry,
}: ErrorBoundaryProps) {
  const [showFallback, setShowFallback] = useState(false);

  useEffect(() => {
    const result = tryOneShotReloadForStaleChunk({
      error,
      isWeb: Platform.OS === "web",
      reload: reloadWebLocation,
      storage: readWebSessionStorage(),
    });

    if (result === "reloaded") {
      // Hard navigation in progress — keep the tree empty briefly.
      return;
    }

    setShowFallback(true);
  }, [error]);

  if (!showFallback) {
    return null;
  }

  return <ExpoRouterErrorBoundary error={error} retry={retry} />;
}
