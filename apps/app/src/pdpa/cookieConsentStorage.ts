import { Platform } from "react-native";
import { webCookieConsentBanner } from "@mobile/design/webDesignParity";
import type { ConsentPurpose } from "@gogocash/analytics-schema";

const STORAGE_KEY = webCookieConsentBanner.dismissedStorageKey;
const DISMISSED_VALUE = "1";
const CONSENT_ID_KEY = "pdpa_consent_id_v1";

const ANALYTICS_CONSENT_KEY = "pdpa_analytics_consent_v1";
const ANALYTICS_CONSENT_GRANTED = "granted";
const ANALYTICS_CONSENT_DENIED = "denied";

const GRANULAR_CONSENT_KEY = "pdpa_granular_consent_v1";

export interface GranularConsent {
  essential: true;
  product_analytics: boolean;
  session_replay: boolean;
  marketing_analytics: boolean;
}

const DEFAULT_GRANULAR_CONSENT: GranularConsent = {
  essential: true,
  product_analytics: false,
  session_replay: false,
  marketing_analytics: false,
};

/**
 * Map the single v1 analytics flag onto the granular model.
 *
 * The v1 banner only ever asked about product analytics — it records
 * CASHBACK_TRACKING and ANALYTICS_TRACKING server-side (see
 * CustomerCookieConsentBanner) and says nothing about session recording or
 * marketing profiling. Widening that grant to session_replay /
 * marketing_analytics would make the stored consent contradict the PDPA record
 * it was created alongside, and would silently pre-consent the entire existing
 * user base to the PII gate before any UI exists to ask them. Migrate narrowly;
 * the extra purposes stay denied until a user is actually shown them.
 */
function migrateLegacyConsent(legacyGranted: boolean): GranularConsent {
  return {
    essential: true,
    product_analytics: legacyGranted,
    session_replay: false,
    marketing_analytics: false,
  };
}

// Module-level synchronous cache hydrated during app bootstrap before React render.
let cachedGranularConsent: GranularConsent | null = null;
let cachedDismissed: boolean | null = null;
let isHydrated = false;

export function _resetConsentCacheForTesting(): void {
  cachedGranularConsent = null;
  cachedDismissed = null;
  isHydrated = false;
}

type ConsentListener = (consent: GranularConsent) => void;
const consentListeners: Set<ConsentListener> = new Set();

export function subscribeConsentChange(listener: ConsentListener): () => void {
  consentListeners.add(listener);
  return () => consentListeners.delete(listener);
}

function notifyConsentListeners(consent: GranularConsent): void {
  for (const listener of consentListeners) {
    try {
      listener(consent);
    } catch (e) {
      console.warn("[consentStore] Listener error", e);
    }
  }
}

function generateConsentId(): string {
  const rand = () => Math.random().toString(36).slice(2);
  return `c_${Date.now().toString(36)}_${rand()}${rand()}`;
}

/** Pre-hydrate consent state asynchronously from native SecureStore or Web localStorage. */
export async function initConsentStoreAsync(): Promise<GranularConsent> {
  if (isHydrated && cachedGranularConsent) {
    return cachedGranularConsent;
  }
  try {
    if (Platform.OS === "web") {
      const rawDismissed = globalThis.localStorage?.getItem(STORAGE_KEY);
      cachedDismissed = rawDismissed === DISMISSED_VALUE;

      const rawGranular = globalThis.localStorage?.getItem(GRANULAR_CONSENT_KEY);
      if (rawGranular) {
        const parsed = JSON.parse(rawGranular);
        cachedGranularConsent = {
          essential: true,
          product_analytics: Boolean(parsed.product_analytics),
          session_replay: Boolean(parsed.session_replay),
          marketing_analytics: Boolean(parsed.marketing_analytics),
        };
      } else {
        cachedGranularConsent = migrateLegacyConsent(
          globalThis.localStorage?.getItem(ANALYTICS_CONSENT_KEY) === ANALYTICS_CONSENT_GRANTED,
        );
      }
    } else {
      const secureStore = await import("expo-secure-store");
      const rawDismissed = (await secureStore.getItemAsync?.(STORAGE_KEY)) ?? null;
      cachedDismissed = rawDismissed === DISMISSED_VALUE;

      const rawGranular = (await secureStore.getItemAsync?.(GRANULAR_CONSENT_KEY)) ?? null;
      if (rawGranular) {
        const parsed = JSON.parse(rawGranular);
        cachedGranularConsent = {
          essential: true,
          product_analytics: Boolean(parsed.product_analytics),
          session_replay: Boolean(parsed.session_replay),
          marketing_analytics: Boolean(parsed.marketing_analytics),
        };
      } else {
        const rawLegacy = (await secureStore.getItemAsync?.(ANALYTICS_CONSENT_KEY)) ?? null;
        cachedGranularConsent = migrateLegacyConsent(
          rawLegacy === ANALYTICS_CONSENT_GRANTED,
        );
      }
    }
  } catch {
    cachedGranularConsent = { ...DEFAULT_GRANULAR_CONSENT };
  }
  isHydrated = true;
  return cachedGranularConsent;
}

export function readCookieConsentDismissedSync(): boolean {
  if (cachedDismissed !== null) {
    return cachedDismissed;
  }
  try {
    if (Platform.OS === "web") {
      const raw = globalThis.localStorage?.getItem(STORAGE_KEY) ?? null;
      return raw === DISMISSED_VALUE;
    }
    return false;
  } catch {
    return false;
  }
}

export async function readCookieConsentDismissed(): Promise<boolean> {
  if (cachedDismissed !== null) {
    return cachedDismissed;
  }
  try {
    if (Platform.OS === "web") {
      const raw = globalThis.localStorage?.getItem(STORAGE_KEY) ?? null;
      cachedDismissed = raw === DISMISSED_VALUE;
      return cachedDismissed;
    }
    const secureStore = await import("expo-secure-store");
    const raw = (await secureStore.getItemAsync?.(STORAGE_KEY)) ?? null;
    cachedDismissed = raw === DISMISSED_VALUE;
    return cachedDismissed;
  } catch {
    return false;
  }
}

export async function writeCookieConsentDismissed(): Promise<void> {
  cachedDismissed = true;
  try {
    if (Platform.OS === "web") {
      globalThis.localStorage?.setItem(STORAGE_KEY, DISMISSED_VALUE);
      return;
    }
    const secureStore = await import("expo-secure-store");
    await secureStore.setItemAsync?.(STORAGE_KEY, DISMISSED_VALUE);
  } catch {
    // Non-fatal
  }
}

/** Synchronous read for product_analytics. Uses pre-hydrated cache on native or localStorage on web. */
export function readAnalyticsConsentGrantedSync(): boolean {
  if (cachedGranularConsent) {
    return cachedGranularConsent.product_analytics;
  }
  try {
    if (Platform.OS === "web") {
      const rawGranular = globalThis.localStorage?.getItem(GRANULAR_CONSENT_KEY);
      if (rawGranular) {
        const parsed = JSON.parse(rawGranular);
        return Boolean(parsed.product_analytics);
      }
      return (
        globalThis.localStorage?.getItem(ANALYTICS_CONSENT_KEY) ===
        ANALYTICS_CONSENT_GRANTED
      );
    }
    return false;
  } catch {
    return false;
  }
}

export function readGranularConsentSync(): GranularConsent {
  if (cachedGranularConsent) {
    return cachedGranularConsent;
  }
  if (Platform.OS === "web") {
    try {
      const rawGranular = globalThis.localStorage?.getItem(GRANULAR_CONSENT_KEY);
      if (rawGranular) {
        const parsed = JSON.parse(rawGranular);
        return {
          essential: true,
          product_analytics: Boolean(parsed.product_analytics),
          session_replay: Boolean(parsed.session_replay),
          marketing_analytics: Boolean(parsed.marketing_analytics),
        };
      }
      return migrateLegacyConsent(
        globalThis.localStorage?.getItem(ANALYTICS_CONSENT_KEY) === ANALYTICS_CONSENT_GRANTED,
      );
    } catch {
      return { ...DEFAULT_GRANULAR_CONSENT };
    }
  }
  return { ...DEFAULT_GRANULAR_CONSENT };
}

export async function writeGranularConsent(
  updates: Partial<Omit<GranularConsent, "essential">>,
): Promise<GranularConsent> {
  const current = readGranularConsentSync();
  const next: GranularConsent = {
    essential: true,
    product_analytics: updates.product_analytics ?? current.product_analytics,
    session_replay: updates.session_replay ?? current.session_replay,
    marketing_analytics: updates.marketing_analytics ?? current.marketing_analytics,
  };

  cachedGranularConsent = next;
  isHydrated = true;

  const legacyValue = next.product_analytics ? ANALYTICS_CONSENT_GRANTED : ANALYTICS_CONSENT_DENIED;
  const jsonValue = JSON.stringify(next);

  try {
    if (Platform.OS === "web") {
      globalThis.localStorage?.setItem(ANALYTICS_CONSENT_KEY, legacyValue);
      globalThis.localStorage?.setItem(GRANULAR_CONSENT_KEY, jsonValue);
    } else {
      const secureStore = await import("expo-secure-store");
      await secureStore.setItemAsync?.(ANALYTICS_CONSENT_KEY, legacyValue);
      await secureStore.setItemAsync?.(GRANULAR_CONSENT_KEY, jsonValue);
    }
  } catch {
    // Non-fatal
  }

  notifyConsentListeners(next);
  return next;
}

/**
 * Single-flag entry point used by the v1 cookie banner.
 *
 * Asymmetric by design, and deliberately so:
 *   accept  -> grants product_analytics ONLY. The banner asks about analytics
 *              and records exactly that server-side; it never mentions session
 *              recording or marketing profiling, so it cannot grant them.
 *              Those stay denied until a granular UI actually asks.
 *   decline -> revokes every optional purpose. A refusal is broad even though a
 *              grant is narrow, which is the fail-closed direction.
 */
export async function writeAnalyticsConsent(granted: boolean): Promise<void> {
  await writeGranularConsent(
    granted
      ? { product_analytics: true }
      : {
          product_analytics: false,
          session_replay: false,
          marketing_analytics: false,
        },
  );
}

export function getActiveConsentPurposes(): ConsentPurpose[] {
  const current = readGranularConsentSync();
  const purposes: ConsentPurpose[] = ["essential"];
  if (current.product_analytics) purposes.push("product_analytics");
  if (current.session_replay) purposes.push("session_replay");
  if (current.marketing_analytics) purposes.push("marketing_analytics");
  return purposes;
}

export async function getOrCreateConsentId(): Promise<string> {
  try {
    if (Platform.OS === "web") {
      const existing = globalThis.localStorage?.getItem(CONSENT_ID_KEY) ?? null;
      if (existing) {
        return existing;
      }
      const id = generateConsentId();
      globalThis.localStorage?.setItem(CONSENT_ID_KEY, id);
      return id;
    }
    const secureStore = await import("expo-secure-store");
    const existing = (await secureStore.getItemAsync?.(CONSENT_ID_KEY)) ?? null;
    if (existing) {
      return existing;
    }
    const id = generateConsentId();
    await secureStore.setItemAsync?.(CONSENT_ID_KEY, id);
    return id;
  } catch {
    return generateConsentId();
  }
}
