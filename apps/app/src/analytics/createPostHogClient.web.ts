import posthog from "posthog-js";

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
 * Web PostHog runtime via posthog-js. Keeping posthog-react-native's constructor
 * out of the web bundle is load-bearing — that module blanked beta.gogocash.co
 * on 2026-07-19 when storage was missing.
 */
let live = false;
let initializedKey: string | null = null;
let lastConfig: PostHogClientConfig | null = null;
let currentRoute: string | null = null;

function asSurface(): PostHogClientSurface {
  return {
    capture: (event, properties) => {
      posthog.capture(event, properties);
    },
    identify: (distinctId, properties) => {
      posthog.identify(distinctId, properties);
    },
    reset: () => {
      posthog.reset();
    },
    optIn: () => {
      posthog.opt_in_capturing();
    },
    optOut: () => {
      posthog.opt_out_capturing();
    },
    flush: () => {
      // Deliberately unused on withdraw — kept for surface parity with native.
    },
  };
}

/**
 * Stop the live web client from sending anything else.
 *
 * Order: unregister adapter → reset identity → opt out. Never flush — pending
 * events must not ship after consent withdrawal.
 */
function teardownLiveClient(): void {
  if (!live && !initializedKey) {
    unregisterAnalyticsAdapter("PH");
    return;
  }

  unregisterAnalyticsAdapter("PH");
  live = false;

  try {
    // reset() before opt_out so identity is cleared; opt_out sticks after.
    posthog.reset();
    posthog.opt_out_capturing();
  } catch (error) {
    console.warn("[analytics] PostHog teardown failed", error);
  }
}

/**
 * Analytics must NEVER take the app down. Init failure degrades to the no-op
 * client. Construction is gated on explicit product_analytics consent.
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
  if (options?.analyticsConsentGranted !== true) {
    teardownLiveClient();
    return noOpPostHogClient;
  }

  try {
    if (initializedKey !== config.posthogKey) {
      // Fresh key (or first boot): init with privacy-first defaults.
      // autocapture off — rnw renders every Pressable as a class-less div.
      // capture_pageview off — we emit typed page_view via the bus.
      // opt_out_capturing_by_default — belt-and-suspenders; we opt in below.
      // Session recording keys verified against posthog-js@1.407.x
      // (@posthog/types SessionRecordingOptions + disable_session_recording).
      // Recording stays off until SessionReplayGate calls startSessionRecording.
      posthog.init(config.posthogKey, {
        // Same-origin first-party proxy (apps/app/nginx.conf.template /ingest).
        // Native keeps EXPO_PUBLIC_POSTHOG_HOST; web must not call us.i directly.
        api_host: "/ingest",
        ui_host: "https://us.posthog.com",
        autocapture: false,
        capture_pageview: false,
        rageclick: true,
        opt_out_capturing_by_default: true,
        person_profiles: "identified_only",
        disable_session_recording: true,
        session_recording: {
          maskAllInputs: true,
          maskTextSelector: "*",
          blockSelector: '[data-ph-block="true"]',
          collectFonts: false,
          recordHeaders: false,
          recordBody: false,
        },
      });
      initializedKey = config.posthogKey;
    }

    posthog.opt_in_capturing();
    live = true;
    // Drop any prior adapter then re-register against the live surface.
    unregisterAnalyticsAdapter("PH");
    registerAnalyticsAdapter(createPostHogAdapter(asSurface()));
    return asSurface();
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
    if (!live) return;
    posthog.capture(event, properties);
  },
  identify(
    distinctId: string,
    traits?: Record<string, PostHogPropertyValue>,
  ): void {
    if (!live) return;
    posthog.identify(distinctId, traits);
  },
  reset(): void {
    if (!live) return;
    posthog.reset();
  },
};

/** Test / debug helper — current route last passed to setRoute. */
export function _getPostHogRouteForTesting(): string | null {
  return currentRoute;
}
