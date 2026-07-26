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

/**
 * Bump when the consent copy or the set of purposes changes in a way that makes a
 * previously recorded decision no longer informed — a stored record below this
 * version is treated as "not asked yet" so the banner re-prompts.
 */
export const CONSENT_POLICY_VERSION = 1;

/**
 * What actually lands in storage. PDPA expects a demonstrable record of consent, so
 * the decision is persisted alongside the policy version it was given under and when
 * it was made.
 */
interface StoredConsentRecord extends GranularConsent {
  policy_version: number;
  decided_at: string;
}

const DEFAULT_GRANULAR_CONSENT: GranularConsent = {
  essential: true,
  product_analytics: false,
  session_replay: false,
  marketing_analytics: false,
};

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

      const rawGranular =
        globalThis.localStorage?.getItem(GRANULAR_CONSENT_KEY);
      if (rawGranular) {
        const parsed = JSON.parse(rawGranular);
        cachedGranularConsent = {
          essential: true,
          product_analytics: Boolean(parsed.product_analytics),
          session_replay: Boolean(parsed.session_replay),
          marketing_analytics: Boolean(parsed.marketing_analytics),
        };
      } else {
        const legacyGranted =
          globalThis.localStorage?.getItem(ANALYTICS_CONSENT_KEY) ===
          ANALYTICS_CONSENT_GRANTED;
        cachedGranularConsent = {
          essential: true,
          // Legacy key was product analytics only — widening it to session replay
          // or marketing would be consent the visitor never gave for those purposes.
          product_analytics: legacyGranted,
          session_replay: false,
          marketing_analytics: false,
        };
      }
    } else {
      const secureStore = await import("expo-secure-store");
      const rawDismissed =
        (await secureStore.getItemAsync?.(STORAGE_KEY)) ?? null;
      cachedDismissed = rawDismissed === DISMISSED_VALUE;

      const rawGranular =
        (await secureStore.getItemAsync?.(GRANULAR_CONSENT_KEY)) ?? null;
      if (rawGranular) {
        const parsed = JSON.parse(rawGranular);
        cachedGranularConsent = {
          essential: true,
          product_analytics: Boolean(parsed.product_analytics),
          session_replay: Boolean(parsed.session_replay),
          marketing_analytics: Boolean(parsed.marketing_analytics),
        };
      } else {
        const rawLegacy =
          (await secureStore.getItemAsync?.(ANALYTICS_CONSENT_KEY)) ?? null;
        const legacyGranted = rawLegacy === ANALYTICS_CONSENT_GRANTED;
        cachedGranularConsent = {
          essential: true,
          // Legacy key was product analytics only — widening it to session replay
          // or marketing would be consent the visitor never gave for those purposes.
          product_analytics: legacyGranted,
          session_replay: false,
          marketing_analytics: false,
        };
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
      const rawGranular =
        globalThis.localStorage?.getItem(GRANULAR_CONSENT_KEY);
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
      const rawGranular =
        globalThis.localStorage?.getItem(GRANULAR_CONSENT_KEY);
      if (rawGranular) {
        const parsed = JSON.parse(rawGranular);
        return {
          essential: true,
          product_analytics: Boolean(parsed.product_analytics),
          session_replay: Boolean(parsed.session_replay),
          marketing_analytics: Boolean(parsed.marketing_analytics),
        };
      }
      const legacyGranted =
        globalThis.localStorage?.getItem(ANALYTICS_CONSENT_KEY) ===
        ANALYTICS_CONSENT_GRANTED;
      return {
        essential: true,
        // Legacy key was product analytics only — see initConsentStoreAsync.
        product_analytics: legacyGranted,
        session_replay: false,
        marketing_analytics: false,
      };
    } catch {
      return { ...DEFAULT_GRANULAR_CONSENT };
    }
  }
  return { ...DEFAULT_GRANULAR_CONSENT };
}

export async function writeGranularConsent(
  updates: Partial<Omit<GranularConsent, "essential">>,
): Promise<GranularConsent> {
  // A partial update merges onto the current decision, so the current decision has to
  // be real. On native `readGranularConsentSync` returns the deny-all default until
  // the cache is hydrated — merging onto that would silently erase purposes the
  // visitor had already granted. Hydrate first when we have not yet.
  if (!isHydrated) {
    await initConsentStoreAsync();
  }
  const current = readGranularConsentSync();
  const next: GranularConsent = {
    essential: true,
    product_analytics: updates.product_analytics ?? current.product_analytics,
    session_replay: updates.session_replay ?? current.session_replay,
    marketing_analytics:
      updates.marketing_analytics ?? current.marketing_analytics,
  };

  cachedGranularConsent = next;
  isHydrated = true;

  const legacyValue = next.product_analytics
    ? ANALYTICS_CONSENT_GRANTED
    : ANALYTICS_CONSENT_DENIED;
  const record: StoredConsentRecord = {
    ...next,
    policy_version: CONSENT_POLICY_VERSION,
    decided_at: new Date().toISOString(),
  };
  const jsonValue = JSON.stringify(record);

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

/** Legacy wrapper for single granted boolean */
export async function writeAnalyticsConsent(granted: boolean): Promise<void> {
  await writeGranularConsent({
    product_analytics: granted,
    session_replay: granted,
    marketing_analytics: granted,
  });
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
