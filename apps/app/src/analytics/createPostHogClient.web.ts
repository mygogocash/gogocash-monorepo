import posthog, {
  type CaptureLogOptions,
  type CapturedNetworkRequest,
} from "posthog-js";

import {
  registerAnalyticsAdapter,
  unregisterAnalyticsAdapter,
} from "./adapters";
import {
  createPostHogAdapter,
  WEB_POSTHOG_EVENT_NAMES,
} from "./destinations/posthog";
import { setAnalyticsDistinctIdProvider } from "./identityHeaders";
import {
  noOpPostHogClient,
  type CreatePostHogClientOptions,
  type PostHogAnalyticsContract,
  type PostHogClientConfig,
  type PostHogClientSurface,
  type PostHogPropertyValue,
} from "./posthogContract";
import { redactChatLinkParams, redactChatLinkText } from "./redactChatLinkParams";
import { SENSITIVE_URL_PARAMS, scrubUrl } from "./sensitiveUrlParams";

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
/** Tracks whether we already opted in — opt_in only on false→true (PH-0.2). */
let capturingOptedIn = false;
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
  if (!live) return;
  subscription.unsubscribe = posthog.onFeatureFlags(() => {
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

const TELEGRAM_SIGN_IN_KEY = /tgWebAppData/i;
/** initData's auth_date and its 64-hex hash, matched together. */
const INIT_DATA_AUTH_DATE = /auth_date=\d+/i;
const INIT_DATA_HASH = /hash=[0-9a-f]{64}/i;

/** Every string inside a log attribute value, at any depth. */
function attributeStrings(value: unknown, seen = new Set<object>()): string[] {
  if (typeof value === "string") return [value];
  if (value === null || typeof value !== "object" || seen.has(value)) return [];
  seen.add(value);
  return Object.values(value).flatMap((item) => attributeStrings(item, seen));
}

/**
 * True when the body or a string attribute holds the sign-in key, holds the live
 * fragment while that fragment holds it, or holds raw initData (auth_date with a
 * 64-hex hash).
 */
function carriesTelegramSignIn(record: CaptureLogOptions): boolean {
  const hash = typeof window !== "undefined" ? (window.location?.hash ?? "") : "";
  const liveFragmentIsSignIn = TELEGRAM_SIGN_IN_KEY.test(hash);
  return [record.body, ...attributeStrings(record.attributes)].some(
    (text) =>
      TELEGRAM_SIGN_IN_KEY.test(text) ||
      (liveFragmentIsSignIn && text.includes(hash)) ||
      (INIT_DATA_AUTH_DATE.test(text) && INIT_DATA_HASH.test(text)),
  );
}

/**
 * PostHog Logs stamps every record with `url.full` from the live address, and
 * posthog-js copies the record's own attributes over that stamp. So this hook
 * stamps a scrubbed `url.full` on each line it keeps: no fragment (where Telegram
 * keeps its sign-in data), no SENSITIVE_URL_PARAMS, and no chat link text. A
 * buffered console line is stamped when the buffer replays it, so it carries the
 * scrubbed address at that moment, not the address it was logged on. Chat links
 * in the body and the attributes are scrubbed as before. A line whose body or
 * string attributes carry the Telegram sign-in data is dropped (null), since any
 * script on the page can print location.href or location.hash into a console line,
 * and Telegram's initData is the same signed payload without the tgWebAppData key.
 */
function chatLinkSafeLogRecord(
  record: CaptureLogOptions,
): CaptureLogOptions | null {
  if (carriesTelegramSignIn(record)) return null;
  const body = redactChatLinkText(record.body);
  const attributes = record.attributes
    ? redactChatLinkParams({ properties: record.attributes })?.properties
    : record.attributes;
  const href = typeof window !== "undefined" ? window.location?.href : undefined;
  if (typeof href !== "string") return { ...record, body, attributes };
  return {
    ...record,
    body,
    attributes: {
      ...attributes,
      "url.full": redactChatLinkText(String(scrubUrl(href))),
    },
  };
}

function suppressVendorOptInEvent<T extends { event?: string }>(
  event: T | null,
): T | null {
  if (event?.event === "$opt_in") {
    return null;
  }
  return event;
}

const URL_PROPERTIES = [
  "$current_url",
  "$referrer",
  "$initial_current_url",
  "$initial_referrer",
  "$session_entry_url",
  "$session_entry_referrer",
];

function scrubUrlProperties(bag: unknown): void {
  if (!bag || typeof bag !== "object") {
    return;
  }
  const record = bag as Record<string, unknown>;
  for (const key of URL_PROPERTIES) {
    if (key in record) {
      record[key] = scrubUrl(record[key]);
    }
  }
}

const WEB_VITALS_METRIC_PROPERTY = /^\$web_vitals_[A-Za-z]+_event$/;

/**
 * A `$web_vitals` event nests each metric in `$web_vitals_<NAME>_event`, and a
 * metric carries its own copies of the page URL: `$current_url`, an optional
 * `navigationURL`, and, for LCP, the resource URL in `attribution.url`. They
 * sit below the top-level URL properties, so scrubUrlProperties never reached
 * them. posthog-js masks them itself (disable_capture_url_hashes and the
 * masked params), so this is the second layer. Only those three fields are
 * rewritten: `attribution.target` and `interactionTarget` are CSS selectors,
 * which may contain `#`, and scrubUrl must not see them.
 */
function scrubWebVitalsUrls(properties: Record<string, unknown>): void {
  for (const [key, value] of Object.entries(properties)) {
    if (!WEB_VITALS_METRIC_PROPERTY.test(key)) {
      continue;
    }
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      continue;
    }
    const metric = value as Record<string, unknown>;
    scrubUrlProperties(metric);
    if ("navigationURL" in metric) {
      metric.navigationURL = scrubUrl(metric.navigationURL);
    }
    const attribution = metric.attribution;
    if (
      attribution &&
      typeof attribution === "object" &&
      !Array.isArray(attribution) &&
      "url" in attribution
    ) {
      const record = attribution as Record<string, unknown>;
      record.url = scrubUrl(record.url);
    }
  }
}

/**
 * posthog-js keys `$heatmap_data` by the raw href, fragment included. Each key
 * is rewritten through scrubUrl; keys that collapse to one URL keep all points.
 */
function scrubHeatmapData(data: unknown): unknown {
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    return data;
  }
  const scrubbed: Record<string, unknown> = {};
  const entries = Object.entries(data as Record<string, unknown>);
  for (const [url, points] of entries) {
    const key = scrubUrl(url) as string;
    const previous = scrubbed[key];
    scrubbed[key] =
      Array.isArray(previous) && Array.isArray(points)
        ? [...previous, ...points]
        : points;
  }
  return scrubbed;
}

/**
 * Session replay keeps the URL of every network request it records, the page
 * URL of the first navigation included (where a sign-in code lands), and
 * posthog-js passes its replay meta and $url_changed hrefs through this same
 * hook. Each URL loses its fragment and SENSITIVE_URL_PARAMS (#4941). Payloads,
 * headers and notRestoredReasons (a navigation entry can carry the document URL
 * there) are dropped, not passed through.
 */
function scrubCapturedRequestUrl(
  request: CapturedNetworkRequest,
): CapturedNetworkRequest {
  // Once this hook is set, posthog-js stops scrubbing payloads itself. Body and
  // header recording are off (recordBody, recordHeaders), so turning either on
  // means payload scrubbing has to be added back here.
  const scrubbed: CapturedNetworkRequest & { notRestoredReasons?: undefined } =
    {
      ...request,
      name:
        typeof request.name === "string"
          ? String(scrubUrl(request.name))
          : request.name,
      requestBody: undefined,
      responseBody: undefined,
      requestHeaders: undefined,
      responseHeaders: undefined,
      notRestoredReasons: undefined,
    };
  return scrubbed;
}

const INITIAL_PERSON_INFO = "$initial_person_info";

/**
 * posthog-js stores the first landing page and its referrer once per browser
 * (`$initial_person_info`, `{ r, u }`) and sends them with every /flags
 * request as `$initial_current_url` and `$initial_referrer`, outside
 * before_send. mask_personal_data_properties masks `u` only, and only when it
 * is first stored. This rewrites the stored pair through scrubUrl, so the
 * referrer, and a pair stored by a build before #4941, lose their codes too.
 */
function scrubStoredLandingInfo(): void {
  const stored: unknown = posthog.get_property(INITIAL_PERSON_INFO);
  if (!stored || typeof stored !== "object") return;
  const info = stored as { r?: unknown; u?: unknown };
  const r = scrubUrl(info.r);
  const u = scrubUrl(info.u);
  if (r === info.r && u === info.u) return;
  posthog.register({ [INITIAL_PERSON_INFO]: { ...info, r, u } });
}

function scrubSensitiveUrlParams<
  T extends { properties?: unknown; $set?: unknown; $set_once?: unknown },
>(event: T | null): T | null {
  // posthog-js stores the landing pair inside the first capture() of any event,
  // before before_send runs, and masks only `u` in it. Since posthog-js 1.445.1
  // opt_in_capturing() sends no `$opt_in` for a visitor who is already opted in,
  // so for them that first capture is a real event, after the scrub at opt-in.
  // Cleaning the pair here keeps its referrer out of storage and out of the
  // /flags person properties, which never pass through before_send.
  scrubStoredLandingInfo();
  // posthog-js puts $set and $set_once at the top level of the event, not in
  // properties, so person-property URLs are scrubbed there as well.
  scrubUrlProperties(event?.$set);
  scrubUrlProperties(event?.$set_once);
  const properties = event?.properties as Record<string, unknown> | undefined;
  if (properties) {
    scrubUrlProperties(properties);
    scrubUrlProperties(properties.$set);
    scrubUrlProperties(properties.$set_once);
    if ("$heatmap_data" in properties) {
      properties.$heatmap_data = scrubHeatmapData(properties.$heatmap_data);
    }
    scrubWebVitalsUrls(properties);
  }
  return event;
}

/**
 * Clear the live client's identity for a logout or an account switch.
 *
 * posthog-js reset() also removes its stored consent, and with
 * opt_out_capturing_by_default that leaves the client opted out until the next
 * page load (#5059). So the library's own opt-in state is read first, and
 * capture is opted in again afterwards only when the library had it on and the
 * app still holds product_analytics consent (`live`). A decline or a
 * revocation, in this tab or in another one, is never undone: posthog-js reads
 * its consent from a store the tabs share, so its state can say opted out
 * while `live` is still true.
 */
function resetLiveIdentity(): void {
  // `live` goes first so the library is only asked once it has been initialised.
  const keepCapturing = live && posthog.has_opted_in_capturing();
  posthog.reset();
  if (!keepCapturing) return;
  posthog.opt_in_capturing();
  // reset() cleared the stored landing pair, and the $opt_in capture above
  // stores a new raw one. Scrub it before the first /flags request (#4941).
  scrubStoredLandingInfo();
}

function asSurface(): PostHogClientSurface {
  return {
    capture: (event, properties) => {
      posthog.capture(event, properties);
    },
    captureException: (error, additionalProperties) => {
      const ph = posthog as typeof posthog & {
        captureException?: (
          err: unknown,
          props?: Record<string, PostHogPropertyValue>,
        ) => void;
      };
      if (typeof ph.captureException === "function") {
        ph.captureException(error, additionalProperties);
      }
    },
    identify: (distinctId, properties) => {
      posthog.identify(distinctId, properties);
    },
    reset: () => {
      resetLiveIdentity();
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
  detachFeatureFlagSubscriptions();
  // Clear first: an identifier must stop leaving the device the moment consent
  // is withdrawn, not after the SDK finishes tearing down.
  setAnalyticsDistinctIdProvider(null);
  if (!live && !initializedKey) {
    unregisterAnalyticsAdapter("PH");
    capturingOptedIn = false;
    return;
  }

  unregisterAnalyticsAdapter("PH");
  live = false;
  capturingOptedIn = false;

  // reset() before opt_out so identity is cleared; opt_out sticks after.
  // Separate try blocks: a throwing reset() must never skip the opt-out (#6105).
  try {
    posthog.reset();
  } catch (error) {
    console.warn("[analytics] PostHog reset failed during teardown", error);
  }
  try {
    posthog.opt_out_capturing();
  } catch (error) {
    console.warn("[analytics] PostHog opt-out failed during teardown", error);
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
      // capture_pageview off — we emit typed page_view via the bus; the
      // adapter sends it as $pageview (WEB_POSTHOG_EVENT_NAMES).
      // opt_out_capturing_by_default — belt-and-suspenders; we opt in below.
      // Session recording keys verified against posthog-js@1.422.x
      // (@posthog/types SessionRecordingOptions + disable_session_recording).
      // Recording stays off until SessionReplayGate calls startSessionRecording.
      //
      // Heatmaps (web only, consent-gated by this factory):
      // - capture_heatmaps — geometric click/move/rage/dead-click maps
      // - capture_pageleave — scrollmaps
      // - click-scoped autocapture — named clickmaps (element overlays).
      //   RNW Pressables are often class-less divs, so selectors stay noisy;
      //   $el_text / href still make clickmaps useful. Native stays off.
      //
      // Logs (web only): structured posthog.logger / captureLog identity.
      // captureConsoleLogs on (founder decision, 2026-08-13): console lines
      // ship to PostHog Logs for consented users only — init never runs
      // without product_analytics consent. Do not log tokens/PII to console.
      posthog.init(config.posthogKey, {
        // Same-origin first-party proxy (apps/app/nginx.conf.template /ingest).
        // Native keeps EXPO_PUBLIC_POSTHOG_HOST; web must not call us.i directly.
        api_host: "/ingest",
        ui_host: "https://us.posthog.com",
        autocapture: {
          dom_event_allowlist: ["click"],
          capture_copied_text: false,
        },
        capture_pageview: false,
        capture_pageleave: true,
        capture_heatmaps: true,
        // Core Web Vitals (LCP, INP, CLS, FCP) arrive as $web_vitals. Without
        // this key posthog-js starts them only when the PostHog project's own
        // remote switch says so. The object names web_vitals alone:
        // network_timing stays unset, so posthog-js keeps resolving it per key
        // from the project, and only session replay reads it (replay stays
        // off until SessionReplayGate starts it). Init never runs without
        // product_analytics consent, and capture() drops a vitals event once
        // capturing is opted out. The URLs inside a vitals event are masked by
        // disable_capture_url_hashes and the masked params below, then once
        // more in before_send (scrubWebVitalsUrls).
        capture_performance: { web_vitals: true },
        // Strips URL fragments from every URL posthog-js captures on its own:
        // $current_url, $initial_current_url, $session_entry_url, the initial
        // person properties sent to /flags, autocapture hrefs, heatmap keys,
        // web vitals, replay meta, and logs url.full (buffered console lines
        // too). The Telegram Mini App keeps its signed sign-in payload in the
        // fragment (#3632).
        disable_capture_url_hashes: true,
        // #4941: posthog-js masks these query parameters itself wherever it
        // builds a URL: $current_url, the first landing page it stores and
        // sends with every /flags request, $session_entry_url, heatmap keys,
        // web vitals and replay meta. Each value becomes "<masked>". The flag
        // also masks ad click ids (gclid, fbclid, ...): posthog-js 1.438 has
        // no way to mask only a custom list.
        mask_personal_data_properties: true,
        custom_personal_data_properties: SENSITIVE_URL_PARAMS,
        rageclick: true,
        opt_out_capturing_by_default: true,
        person_profiles: "identified_only",
        // Site apps (PostHog "Web scripts", e.g. the Early Access Features
        // widget) are remote JS served through the same /ingest proxy. Only
        // scripts enabled in the PostHog project load; consent gating above
        // still applies because init never runs without product_analytics.
        opt_in_site_apps: true,
        // Popover surveys (GoGoTrack post-activation id 019fa665-…). Default
        // is already false; pin it so a later defaults bump cannot dark the
        // grant survey again.
        disable_surveys: false,
        // #4941: Conversations would send the raw current_url; the app has its own support chat.
        disable_conversations: true,
        disable_session_recording: true,
        // PH-0.2 — drop the vendor $opt_in noise that opt_in_capturing emits.
        // Chat links' `?context=` record id and a raw `?src=` never ride along
        // in the page URLs PostHog attaches to every event.
        before_send: (event) =>
          redactChatLinkParams(scrubSensitiveUrlParams(suppressVendorOptInEvent(event))),
        logs: {
          serviceName: "gogocash-app",
          environment: process.env.EXPO_PUBLIC_APP_ENV?.trim() || "unknown",
          captureConsoleLogs: true,
          beforeSend: chatLinkSafeLogRecord,
        },
        session_recording: {
          maskAllInputs: true,
          maskTextSelector: "*",
          blockSelector: '[data-ph-block="true"]',
          collectFonts: false,
          recordHeaders: false,
          recordBody: false,
          // #4941: request URLs, the first navigation's page URL included.
          maskCapturedNetworkRequestFn: scrubCapturedRequestUrl,
        },
      });
      initializedKey = config.posthogKey;
    }

    // PH-0.2 — only opt in on the consent false→true transition. Re-init while
    // already granted must not re-fire opt_in_capturing (and its $opt_in event).
    if (!capturingOptedIn) {
      posthog.opt_in_capturing();
      capturingOptedIn = true;
    }
    // #4941: after opt-in, whose $opt_in capture is where posthog-js first
    // stores the landing pair for a visitor who was not yet opted in, and before
    // the first /flags request, which posthog-js sends on a 5 ms timer. An
    // already-opted-in visitor sends no $opt_in, so before_send repeats this.
    scrubStoredLandingInfo();
    live = true;
    // Drop any prior adapter then re-register against the live surface.
    unregisterAnalyticsAdapter("PH");
    registerAnalyticsAdapter(
      createPostHogAdapter(asSurface(), {
        eventNames: WEB_POSTHOG_EVENT_NAMES,
      }),
    );
    rebindFeatureFlagSubscriptions();
    // Lets api/client.ts forward this device's distinct id to our own API
    // without taking an import edge on the SDK. Consent is re-checked per
    // request inside analyticsIdentityHeaders().
    setAnalyticsDistinctIdProvider(() => posthog.get_distinct_id());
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
    resetLiveIdentity();
  },
  getFeatureFlag(
    key: string,
    options?: { sendEvent?: boolean },
  ): string | boolean | undefined {
    if (!live) return undefined;
    try {
      const value = posthog.getFeatureFlag(key, {
        send_event: options?.sendEvent,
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

/** True while the web SDK is live and capturing (product_analytics granted). */
export function isWebPostHogCapturing(): boolean {
  return live;
}
