import { PostHogProvider, PostHogSurveyProvider } from "posthog-react-native";
import type { PropsWithChildren } from "react";

import { getNativePostHogVendor } from "./createPostHogClient.native";
import type { PostHogClientSurface } from "./posthogContract";

export type PostHogRootProps = PropsWithChildren<{
  client: PostHogClientSurface;
  /** True when a PostHog project key is configured (unused — client already gated). */
  configured?: boolean;
}>;

/**
 * Native: keep PostHogProvider so usePostHog() resolves a client from context
 * (avoids the one-time console.error overlay). Always disable autocapture —
 * we emit typed events through the bus.
 *
 * PostHogSurveyProvider is required for in-app popovers. Pass the vendor
 * PostHog instance (not the bus surface) so getSurveys / capture listeners
 * exist. Without this, the GoGoTrack post-activation survey cannot render
 * on Android — the only surface that actually activates cashback.
 */
export function PostHogRoot({ children, client }: PostHogRootProps) {
  const vendor = getNativePostHogVendor();
  if (!vendor) {
    return (
      <PostHogProvider autocapture={false} client={client as never}>
        {children}
      </PostHogProvider>
    );
  }

  return (
    <PostHogProvider autocapture={false} client={vendor}>
      <PostHogSurveyProvider autoPresentSurveys client={vendor}>
        {children}
      </PostHogSurveyProvider>
    </PostHogProvider>
  );
}
