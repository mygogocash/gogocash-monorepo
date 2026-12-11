import { PostHog } from "posthog-react-native";

import { prepareGoGoTrackPostActivationSurveys } from "./gototrackPostActivationSurvey";
import {
  registerAnalyticsAdapter,
  unregisterAnalyticsAdapter,
} from "./adapters";
import { createPostHogAdapter } from "./destinations/posthog";
import { setAnalyticsDistinctIdProvider } from "./identityHeaders";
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
type FeatureFlagSubscription = {
  callback: () => void;
  unsubscribe?: () => void;
};
const featureFlagSubscriptions = new Set<FeatureFlagSubscription>();

function detachFeatureFlagSubscription(
  subscription: FeatureFlagSubscription,
): void {
  try {
    subscription.unsubscribe?.();
  } catch (error) {
    console.warn("[analytics] onFeatureFlags unsubscribe failed", error);
  } finally {
    subscription.unsubscribe = undefined;
  }
}

function detachFeatureFlagSubscriptions(): void {
  for (const subscription of featureFlagSubscriptions) {
    detachFeatureFlagSubscription(subscription);
  }
}

function bindFeatureFlagSubscription(
  subscription: FeatureFlagSubscription,
): void {
  detachFeatureFlagSubscription(subscription);
  if (!liveClient) return;
  subscription.unsubscribe = liveClient.onFeatureFlags(() => {
    try {
      subscription.callback();
    } catch (error) {
      console.warn("[analytics] onFeatureFlags callback failed", error);
    }
  });
}

function rebindFeatureFlagSubscriptions(): void {
  for (const subscription of featureFlagSubscriptions) {
    bindFeatureFlagSubscription(subscription);
  }
}

/** SDK persisted-property keys (string form of PostHogPersistedProperty). */
const PERSISTED_QUEUE = "queue";
const PERSISTED_AI_QUEUE = "ai_queue";
const PERSISTED_LOGS_QUEUE = "logs_queue";

type NativeSurveyClient = PostHog & {
  getSurveys: () => Promise<unknown>;
};

function patchGoGoTrackPostActivationSurveys(client: PostHog): void {
  const surveyClient = client as NativeSurveyClient;
  if (typeof surveyClient.getSurveys !== "function") {
    return;
  }
  const originalGetSurveys = surveyClient.getSurveys.bind(surveyClient);
  surveyClient.getSurveys = async () => {
    const surveys = await originalGetSurveys();
    if (!Array.isArray(surveys)) {
      return surveys;
    }
    return prepareGoGoTrackPostActivationSurveys(surveys);
  };
}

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
  detachFeatureFlagSubscriptions();
  // Clear first: an identifier must stop leaving the device the moment consent
  // is withdrawn, not after the SDK finishes tearing down.
  setAnalyticsDistinctIdProvider(null);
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
    // PH-2.4: the SDK's automatic `Application *` lifecycle events are
    // disabled — AppLifecycleTracker emits typed app_installed/app_opened/
    // app_backgrounded/app_foregrounded instead, so lifecycle telemetry stays
    // on the reviewed schema contract rather than the SDK's own event names.
    // PH-4.2 has a real reactive UI-flag consumer, so preload stays explicit;
    // turning it off would strand the initial onFeatureFlags subscription.
    // Keep the default 20-event batch size but flush at most every 30s to reduce
    // mobile radio wakeups without changing the UI-flag correctness contract.
    const client = new PostHog(config.posthogKey, {
      host: config.posthogHost || undefined,
      captureAppLifecycleEvents: false,
      preloadFeatureFlags: true,
      flushAt: 20,
      flushInterval: 30_000,
    });
    patchGoGoTrackPostActivationSurveys(client);
    liveClient = client;
    const ph = client as unknown as PostHogClientSurface & {
      captureException?: PostHogClientSurface["captureException"];
    };
    const surface: PostHogClientSurface = {
      capture: (event, properties) => {
        ph.capture(event, properties);
      },
      captureException:
        typeof ph.captureException === "function"
          ? (error, additionalProperties) => {
              ph.captureException?.(error, additionalProperties);
            }
          : undefined,
      identify: (distinctId, properties) => {
        ph.identify(distinctId, properties);
      },
      reset: () => {
        ph.reset();
      },
      screen: ph.screen?.bind(ph),
      debug: ph.debug?.bind(ph),
      flush: ph.flush?.bind(ph),
      optIn: ph.optIn?.bind(ph),
      optOut: ph.optOut?.bind(ph),
      shutdown: ph.shutdown?.bind(ph),
      setPersistedProperty: ph.setPersistedProperty?.bind(ph),
    };
    registerAnalyticsAdapter(createPostHogAdapter(surface));
    rebindFeatureFlagSubscriptions();
    // Lets api/client.ts forward this device's distinct id to our own API
    // without taking an import edge on the SDK. Consent is re-checked per
    // request inside analyticsIdentityHeaders().
    setAnalyticsDistinctIdProvider(() => client.getDistinctId());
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
  getFeatureFlag(
    key: string,
    options?: { sendEvent?: boolean },
  ): string | boolean | undefined {
    if (!liveClient) return undefined;
    try {
      const client = liveClient as unknown as {
        getFeatureFlag?: (
          flagKey: string,
          lookupOptions?: { sendFeatureFlagEvent?: boolean },
        ) => string | boolean | undefined;
      };
      const value = client.getFeatureFlag?.(key, {
        sendFeatureFlagEvent: options?.sendEvent,
      });
      if (typeof value === "string" || typeof value === "boolean") {
        return value;
      }
      return undefined;
    } catch (error) {
      console.warn("[analytics] getFeatureFlag failed", error);
      return undefined;
    }
  },
  onFeatureFlags(callback: () => void): () => void {
    const subscription: FeatureFlagSubscription = { callback };
    featureFlagSubscriptions.add(subscription);
    try {
      bindFeatureFlagSubscription(subscription);
    } catch (error) {
      console.warn("[analytics] onFeatureFlags failed", error);
    }
    return () => {
      detachFeatureFlagSubscription(subscription);
      featureFlagSubscriptions.delete(subscription);
    };
  },
};

/** Test / debug helper — current route last passed to setRoute. */
export function _getPostHogRouteForTesting(): string | null {
  return currentRoute;
}

/**
 * The live vendor instance, when product_analytics consent constructed one.
 * PostHogSurveyProvider needs the real PostHog class (getSurveys, on('capture')),
 * not the bus surface returned from createPostHogClient.
 */
export function getNativePostHogVendor(): PostHog | null {
  return liveClient;
}
