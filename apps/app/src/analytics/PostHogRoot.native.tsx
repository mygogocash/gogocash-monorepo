import { PostHogProvider } from "posthog-react-native";
import type { PropsWithChildren } from "react";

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
 */
export function PostHogRoot({ children, client }: PostHogRootProps) {
  return (
    <PostHogProvider
      autocapture={false}
      client={client as never}
    >
      {children}
    </PostHogProvider>
  );
}
