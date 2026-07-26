import { PostHog } from "posthog-react-native";
import {
  registerAnalyticsAdapter,
  unregisterAnalyticsAdapter,
} from "./adapters";
import { createPostHogAdapter } from "./destinations/posthog";

/**
 * No-op PostHog client used when analytics is unconfigured OR when the real
 * client cannot initialize. Mounted through <PostHogProvider client=...> so
 * usePostHog() always resolves a client from context (otherwise
 * posthog-react-native console.error()s once per caller). capture/identify/
 * reset are present so every consumer no-ops cleanly.
 */
export const noOpPostHogClient = {
  capture: () => undefined,
  identify: () => undefined,
  reset: () => undefined,
  screen: () => undefined,
  debug: () => undefined,
  flush: () => undefined,
  optIn: () => undefined,
  optOut: () => undefined,
} as unknown as PostHog;

export type PostHogClientConfig = {
  posthogKey?: string;
  posthogHost?: string;
};

/**
 * The real client constructed by the last successful call. Consent can be withdrawn
 * mid-session, and dropping the reference alone is not enough: posthog-react-native
 * keeps a background flush timer plus a queue of already-captured events, so an
 * orphaned instance would keep shipping after withdrawal (and leak the timer).
 */
let liveClient: PostHog | null = null;

/**
 * Stop the previously constructed client from sending anything else. `optOut()` is
 * what actually silences the queue; `flush` is deliberately NOT called — the point of
 * withdrawal is that pending events do not go out.
 */
function teardownLiveClient(): void {
  const client = liveClient;
  liveClient = null;
  if (!client) return;
  try {
    (client as unknown as { optOut?: () => void }).optOut?.();
    (client as unknown as { reset?: () => void }).reset?.();
    (client as unknown as { shutdown?: (ms?: number) => void }).shutdown?.(0);
  } catch (error) {
    console.warn("[analytics] PostHog teardown failed", error);
  }
}

/**
 * Analytics must NEVER take the app down. posthog-react-native's constructor
 * throws synchronously when no storage module is available (e.g. web builds
 * without @react-native-async-storage/async-storage installed) — this took
 * beta.gogocash.co down to a blank screen on 2026-07-19. Construction is
 * therefore fenced here: any init failure degrades to the no-op client.
 */
export function createPostHogClient(
  config: PostHogClientConfig | null | undefined,
  options?: { analyticsConsentGranted?: boolean },
): PostHog {
  if (!config?.posthogKey) {
    unregisterAnalyticsAdapter("PH");
    teardownLiveClient();
    return noOpPostHogClient;
  }
  // PDPA: analytics must not run until the visitor has explicitly consented.
  // Fail closed — a missing/false flag yields the no-op client, so a configured
  // key alone can never start tracking (previously it did). On withdrawal this is
  // the path taken, so the previously live client is torn down here.
  if (options?.analyticsConsentGranted !== true) {
    unregisterAnalyticsAdapter("PH");
    teardownLiveClient();
    return noOpPostHogClient;
  }
  try {
    teardownLiveClient();
    const client = new PostHog(config.posthogKey, {
      host: config.posthogHost || undefined,
    });
    liveClient = client;
    registerAnalyticsAdapter(createPostHogAdapter(client));
    return client;
  } catch (error) {
    console.warn(
      "[analytics] PostHog init failed — analytics disabled for this session",
      error,
    );
    unregisterAnalyticsAdapter("PH");
    teardownLiveClient();
    return noOpPostHogClient;
  }
}
