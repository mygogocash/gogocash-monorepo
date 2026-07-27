import { PostHog } from "posthog-react-native";

import {
  registerAnalyticsAdapter,
  unregisterAnalyticsAdapter,
} from "./adapters";
import { createPostHogAdapter } from "./destinations/posthog";
import {
  noOpPostHogClient,
  type CreatePostHogClientOptions,
  type PostHogAnalyticsContract,
  type PostHogClientConfig,
  type PostHogClientSurface,
  type PostHogPropertyValue,
} from "./posthogContract";

export {
  noOpPostHogClient,
  type CreatePostHogClientOptions,
  type PostHogClientConfig,
  type PostHogClientSurface,
};

/**
 * The real client constructed by the last successful call. Consent can be withdrawn
 * mid-session, and dropping the reference alone is not enough: posthog-react-native
 * keeps a background flush timer plus a queue of already-captured events, so an
 * orphaned instance would keep shipping after withdrawal (and leak the timer).
 */
let liveClient: PostHog | null = null;
let lastConfig: PostHogClientConfig | null = null;
let currentRoute: string | null = null;

/** SDK persisted-property keys (string form of PostHogPersistedProperty). */
const PERSISTED_QUEUE = "queue";
const PERSISTED_AI_QUEUE = "ai_queue";
const PERSISTED_LOGS_QUEUE = "logs_queue";

type TeardownSurface = {
  reset?: () => void;
  optOut?: () => void | Promise<void>;
  shutdown?: (ms?: number) => void | Promise<void>;
  setPersistedProperty?: (key: string, value: unknown) => void;
};

function settlePromise(
  result: void | Promise<void> | undefined,
  label: string,
): void {
  void Promise.resolve(result).catch((error: unknown) => {
    console.warn(`[analytics] PostHog ${label} failed`, error);
  });
}

/**
 * Stop the previously constructed client from sending anything else.
 *
 * Order matters:
 * 1. Unregister the bus adapter so new trackClientEvent calls cannot reach PH.
 * 2. Null persisted queues so `shutdown`'s internal drain has nothing to send.
 * 3. `reset()` clears identity — and also wipes `OptedOut`.
 * 4. `optOut()` **after** `reset()` so OptedOut sticks.
 * 5. `shutdown` is awaited via Promise.resolve(...).catch — never left unhandled.
 *
 * `flush` is deliberately NOT called — the point of withdrawal is that pending
 * events do not go out. Queues are nulled before shutdown for the same reason.
 */
function teardownLiveClient(): void {
  const client = liveClient;
  liveClient = null;
  if (!client) return;

  // Consent-withdraw wiring: drop the adapter before any SDK side effects so
  // events captured in the same tick as withdrawal cannot ride the bus out.
  unregisterAnalyticsAdapter("PH");

  try {
    const ph = client as unknown as TeardownSurface;

    ph.setPersistedProperty?.(PERSISTED_QUEUE, null);
    ph.setPersistedProperty?.(PERSISTED_AI_QUEUE, null);
    ph.setPersistedProperty?.(PERSISTED_LOGS_QUEUE, null);

    ph.reset?.();
    settlePromise(ph.optOut?.(), "optOut");
    settlePromise(ph.shutdown?.(30_000), "shutdown");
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
 *
 * Native-only module — Metro resolves this file on iOS/Android so the RN
 * constructor never enters the web bundle.
 */
export function createPostHogClient(
  config: PostHogClientConfig | null | undefined,
  options?: CreatePostHogClientOptions,
): PostHogClientSurface {
  lastConfig = config ?? null;

  if (!config?.posthogKey) {
    teardownLiveClient();
    return noOpPostHogClient;
  }
  // PDPA: analytics must not run until the visitor has explicitly consented.
  // Fail closed — a missing/false flag yields the no-op client, so a configured
  // key alone can never start tracking (previously it did). On withdrawal this is
  // the path taken, so the previously live client is torn down here.
  if (options?.analyticsConsentGranted !== true) {
    teardownLiveClient();
    return noOpPostHogClient;
  }
  try {
    teardownLiveClient();
    // Session replay is web-only (D8). Constructor options stay host-only —
    // never flip the RN SDK's session-replay enable flag.
    const client = new PostHog(config.posthogKey, {
      host: config.posthogHost || undefined,
    });
    liveClient = client;
    const surface = client as unknown as PostHogClientSurface;
    registerAnalyticsAdapter(createPostHogAdapter(surface));
    return surface;
  } catch (error) {
    console.warn(
      "[analytics] PostHog init failed — analytics disabled for this session",
      error,
    );
    teardownLiveClient();
    return noOpPostHogClient;
  }
}

export const posthogAnalytics: PostHogAnalyticsContract = {
  start: createPostHogClient,
  stop: teardownLiveClient,
  setConsent(granted: boolean): void {
    createPostHogClient(lastConfig, { analyticsConsentGranted: granted });
  },
  setRoute(pathname: string): void {
    currentRoute = pathname;
  },
  capture(
    event: string,
    properties?: Record<string, PostHogPropertyValue>,
  ): void {
    liveClient?.capture(event, properties);
  },
  identify(
    distinctId: string,
    traits?: Record<string, PostHogPropertyValue>,
  ): void {
    liveClient?.identify(distinctId, traits);
  },
  reset(): void {
    liveClient?.reset();
  },
};

/** Test / debug helper — current route last passed to setRoute. */
export function _getPostHogRouteForTesting(): string | null {
  return currentRoute;
}
