/**
 * Loads the GA4 gtag.js snippet once on web when marketing analytics is granted.
 * Measurement id comes from EXPO_PUBLIC_GA4_MEASUREMENT_ID (build-time).
 */

declare global {
  interface Window {
    gtag?: (...args: unknown[]) => void;
    dataLayer?: unknown[];
  }
}

let loadedMeasurementId: string | null = null;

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
    window.gtag = function gtag(...args: unknown[]) {
      window.dataLayer?.push(args);
    };
  }

  window.gtag("js", new Date());
  window.gtag("config", id);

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
