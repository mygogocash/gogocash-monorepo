import type { PropsWithChildren } from "react";

import type { PostHogClientSurface } from "./posthogContract";

export type PostHogRootProps = PropsWithChildren<{
  client: PostHogClientSurface;
  /** True when a PostHog project key is configured (unused on web). */
  configured?: boolean;
}>;

/**
 * Web: no PostHogProvider. The RN provider's defaults (captureScreens /
 * captureAppLifecycleEvents) emit lifecycle events on every browser tab switch
 * and try to hook a NavigationContainer expo-router never exposes (D4 / D10).
 * posthog-js is started by createPostHogClient; the tree just renders children.
 */
export function PostHogRoot({ children }: PostHogRootProps) {
  return children;
}
