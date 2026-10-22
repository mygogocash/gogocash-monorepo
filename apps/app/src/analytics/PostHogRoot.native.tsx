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
 *
 * The survey provider sits BESIDE the app, not around it. The vendor client
 * only exists once the member grants analytics consent, and wrapping the app
 * in the provider at that moment changed the tree's shape, so React rebuilt
 * the whole app (the splash replayed after the first-launch consent banner).
 * Nothing in the app reads the survey context; popovers present themselves.
 */
export function PostHogRoot({ children, client }: PostHogRootProps) {
  const vendor = getNativePostHogVendor();

  return (
    <PostHogProvider autocapture={false} client={vendor ?? (client as never)}>
      {children}
      {vendor ? (
        <PostHogSurveyProvider autoPresentSurveys client={vendor}>
          {null}
        </PostHogSurveyProvider>
      ) : null}
    </PostHogProvider>
  );
}
