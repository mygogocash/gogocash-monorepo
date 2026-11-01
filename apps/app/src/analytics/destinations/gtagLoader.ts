/**
 * Loads the GA4 gtag.js snippet once on web when marketing analytics is granted.
 * Measurement id comes from EXPO_PUBLIC_GA4_MEASUREMENT_ID (build-time).
 */

import { redactChatLinkText } from "../redactChatLinkParams";
import { scrubUrl } from "../sensitiveUrlParams";

declare global {
  interface Window {
    gtag?: (...args: unknown[]) => void;
    dataLayer?: unknown[];
  }
}

let loadedMeasurementId: string | null = null;

const deniedConsent = {
  ad_personalization: "denied",
  ad_storage: "denied",
  ad_user_data: "denied",
  analytics_storage: "denied",
} as const;

/**
 * Privacy flags re-asserted on every `gtag("config", …)`. Identify/reset and
 * consent sync must not drop these — Google can re-enable signals defaults on
 * a bare config call.
 */
export const GTAG_PRIVACY_CONFIG = {
  allow_ad_personalization_signals: false,
  allow_google_signals: false,
  send_page_view: false,
} as const;

/** `scrubUrl` for a string: the input itself when scrubUrl returns no string. */
function scrubSensitive(value: string): string {
  const scrubbed = scrubUrl(value);
  return typeof scrubbed === "string" ? scrubbed : value;
}

/**
 * The page fields for a GA4 hit. gtag.js otherwise reads `location.href` (and
 * `document.referrer`) itself, and a chat link's `?context=<kind>:<record id>`
 * or raw `?src=` (in-app support chat plan §15) would reach Google as written.
 * It also removes the sign-in, reset and invite parameters and the fragment
 * (#5031). `page_location` is always named (the address at the time of the call,
 * minus those params); `page_referrer` only when it carried one of them, so
 * session attribution is otherwise gtag's own.
 */
export function gtagPageFields(): { page_location?: string; page_referrer?: string } {
  const fields: { page_location?: string; page_referrer?: string } = {};
  const href = typeof window !== "undefined" ? window.location?.href : undefined;
  if (typeof href === "string" && href)
    fields.page_location = redactChatLinkText(scrubSensitive(href));
  const referrer = typeof document !== "undefined" ? document.referrer : undefined;
  if (typeof referrer === "string" && referrer) {
    const redacted = redactChatLinkText(scrubSensitive(referrer));
    if (redacted !== referrer) fields.page_referrer = redacted;
  }
  return fields;
}

export function isGtagLoaded(): boolean {
  return loadedMeasurementId !== null;
}

/** Test-only — clears the once-loaded latch. */
export function _resetGtagLoaderForTesting(): void {
  loadedMeasurementId = null;
}

/**
 * Inject gtag.js + bootstrap `window.gtag` / `dataLayer` for `measurementId`.
 * Returns false when id is missing, DOM is unavailable, or not on web document.
 */
export function ensureGtagLoaded(measurementId: string): boolean {
  const id = measurementId.trim();
  if (!id) {
    return false;
  }
  if (loadedMeasurementId === id) {
    return true;
  }
  if (typeof window === "undefined" || typeof document === "undefined") {
    return false;
  }

  window.dataLayer = window.dataLayer ?? [];
  if (typeof window.gtag !== "function") {
    // Keep Google's exact command shape: gtag.js processes the array-like
    // `arguments` object, but silently ignores a normal Array from rest params.
    window.gtag = function gtag() {
      window.dataLayer?.push(arguments);
    };
  }

  // Consent Mode must be queued before gtag.js/config so the tag cannot emit
  // an automatic hit while the customer's saved preference is still loading.
  window.gtag("consent", "default", deniedConsent);
  window.gtag("js", new Date());

  const existing = document.querySelector(
    `script[src="https://www.googletagmanager.com/gtag/js?id=${id}"]`,
  );
  if (!existing) {
    const script = document.createElement("script");
    script.async = true;
    script.src = `https://www.googletagmanager.com/gtag/js?id=${id}`;
    document.head.appendChild(script);
  }

  loadedMeasurementId = id;
  return true;
}

/**
 * Synchronize the customer's marketing-analytics preference with GA4.
 * `ga-disable-*` is the hard collection brake; Consent Mode communicates the
 * preference to Google. Advertising storage stays denied because GoGoCash only
 * uses this destination for product measurement.
 */
export function updateGtagAnalyticsConsent(
  measurementId: string,
  granted: boolean,
): boolean {
  const id = measurementId.trim();
  if (!id || typeof window === "undefined") {
    return false;
  }

  const disableKey = `ga-disable-${id}`;
  const windowFlags = window as unknown as Record<string, unknown>;

  if (typeof window.gtag !== "function") {
    windowFlags[disableKey] = !granted;
    return !granted;
  }

  // Clear any config-scoped identity without producing a page view. This is
  // essential when consent was revoked while a different account signed in.
  window.gtag("config", id, {
    ...GTAG_PRIVACY_CONFIG,
    user_id: null,
  });
  windowFlags[disableKey] = !granted;
  window.gtag("consent", "update", {
    ...deniedConsent,
    analytics_storage: granted ? "granted" : "denied",
  });

  return true;
}

/** Start GA4 page measurement after consent and identity are synced. */
export function configureGtagMeasurement(measurementId: string): boolean {
  const id = measurementId.trim();
  if (
    !id ||
    typeof window === "undefined" ||
    typeof window.gtag !== "function"
  ) {
    return false;
  }

  window.gtag("config", id, { ...GTAG_PRIVACY_CONFIG });
  // RouteAnalyticsTracker's landing event runs before this parent effect, while
  // the GA adapter is still unregistered. Emit exactly one vendor page view
  // here; later route changes continue through the typed analytics bus.
  const page = gtagPageFields();
  // gtag.js reads the page for its own scroll and engagement hits from what
  // `set` holds, so the scrubbed page is set before the first hit. History-change
  // page views read the address bar themselves; the GA4 property must turn that
  // setting off and redact URL query parameters (#5031).
  if (Object.keys(page).length > 0) {
    window.gtag("set", page);
    window.gtag("event", "page_view", page);
  } else window.gtag("event", "page_view");
  return true;
}
