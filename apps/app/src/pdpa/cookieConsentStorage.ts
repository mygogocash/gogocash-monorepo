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
  storage_version: number;
  policy_version: number;
  decided_at?: string;
  migrated_at?: string;
}

const GRANULAR_CONSENT_STORAGE_VERSION = 2;

const DEFAULT_GRANULAR_CONSENT: GranularConsent = {
  essential: true,
  product_analytics: false,
  session_replay: false,
  marketing_analytics: false,
};

function migrateLegacyConsent(legacyGranted: boolean): GranularConsent {
  return {
    essential: true,
    product_analytics: legacyGranted,
    session_replay: false,
    marketing_analytics: false,
  };
}

function parseStoredConsent(raw: string): {
  consent: GranularConsent;
  needsRewrite: boolean;
} {
  const parsed = JSON.parse(raw) as Partial<StoredConsentRecord>;
  const productAnalytics = Boolean(parsed.product_analytics);

  // The unversioned writer on main copied one product-analytics decision into
  // replay and marketing. Those fields cannot prove purpose-specific consent,
  // so old records are narrowed rather than trusted.
  if (parsed.storage_version !== GRANULAR_CONSENT_STORAGE_VERSION) {
    return {
      consent: migrateLegacyConsent(productAnalytics),
      needsRewrite: true,
    };
  }

  return {
    consent: {
      essential: true,
      product_analytics: productAnalytics,
      session_replay: Boolean(parsed.session_replay),
      marketing_analytics: Boolean(parsed.marketing_analytics),
    },
    needsRewrite: false,
  };
}

// Module-level synchronous cache hydrated during app bootstrap before React render.
let cachedGranularConsent: GranularConsent | null = null;
let cachedDismissed: boolean | null = null;
let cachedConsentId: string | null = null;
let consentIdRequest: Promise<string> | null = null;
let isHydrated = false;

export function _resetConsentCacheForTesting(): void {
  cachedGranularConsent = null;
  cachedDismissed = null;
  cachedConsentId = null;
  consentIdRequest = null;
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
  let needsRewrite = false;
  try {
    if (Platform.OS === "web") {
      const rawDismissed = globalThis.localStorage?.getItem(STORAGE_KEY);
      cachedDismissed = rawDismissed === DISMISSED_VALUE;

      const rawGranular =
        globalThis.localStorage?.getItem(GRANULAR_CONSENT_KEY);
      if (rawGranular) {
        const stored = parseStoredConsent(rawGranular);
        cachedGranularConsent = stored.consent;
        needsRewrite = stored.needsRewrite;
      } else {
        const legacyGranted =
          globalThis.localStorage?.getItem(ANALYTICS_CONSENT_KEY) ===
          ANALYTICS_CONSENT_GRANTED;
        cachedGranularConsent = migrateLegacyConsent(legacyGranted);
      }
    } else {
      const secureStore = await import("expo-secure-store");
      const rawDismissed =
        (await secureStore.getItemAsync?.(STORAGE_KEY)) ?? null;
      cachedDismissed = rawDismissed === DISMISSED_VALUE;

      const rawGranular =
        (await secureStore.getItemAsync?.(GRANULAR_CONSENT_KEY)) ?? null;
      if (rawGranular) {
        const stored = parseStoredConsent(rawGranular);
        cachedGranularConsent = stored.consent;
        needsRewrite = stored.needsRewrite;
      } else {
        const rawLegacy =
          (await secureStore.getItemAsync?.(ANALYTICS_CONSENT_KEY)) ?? null;
        const legacyGranted = rawLegacy === ANALYTICS_CONSENT_GRANTED;
        cachedGranularConsent = migrateLegacyConsent(legacyGranted);
      }
    }
  } catch {
    cachedGranularConsent = { ...DEFAULT_GRANULAR_CONSENT };
    needsRewrite = false;
  }
  isHydrated = true;

  if (needsRewrite) {
    await persistGranularConsent(cachedGranularConsent, {
      migrated_at: new Date().toISOString(),
    });
  }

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
        return parseStoredConsent(rawGranular).consent;
      }
      const legacyGranted =
        globalThis.localStorage?.getItem(ANALYTICS_CONSENT_KEY) ===
        ANALYTICS_CONSENT_GRANTED;
      return migrateLegacyConsent(legacyGranted);
    } catch {
      return { ...DEFAULT_GRANULAR_CONSENT };
    }
  }
  return { ...DEFAULT_GRANULAR_CONSENT };
}

async function persistGranularConsent(
  next: GranularConsent,
  metadata: Pick<StoredConsentRecord, "decided_at" | "migrated_at"> = {},
): Promise<void> {
  const legacyValue = next.product_analytics
    ? ANALYTICS_CONSENT_GRANTED
    : ANALYTICS_CONSENT_DENIED;
  const record: StoredConsentRecord = {
    ...next,
    storage_version: GRANULAR_CONSENT_STORAGE_VERSION,
    policy_version: CONSENT_POLICY_VERSION,
    ...metadata,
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
    // Non-fatal: in-memory consent remains fail-closed for this session.
  }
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

  await persistGranularConsent(next, { decided_at: new Date().toISOString() });

  notifyConsentListeners(next);
  return next;
}

/** Product-analytics-only compatibility wrapper used by the cookie banner. */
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

export function getOrCreateConsentId(): Promise<string> {
  if (cachedConsentId) {
    return Promise.resolve(cachedConsentId);
  }
  if (consentIdRequest) {
    return consentIdRequest;
  }

  consentIdRequest = resolveConsentId()
    .then((id) => {
      cachedConsentId = id;
      return id;
    })
    .finally(() => {
      consentIdRequest = null;
    });
  return consentIdRequest;
}

async function resolveConsentId(): Promise<string> {
  try {
    if (Platform.OS === "web") {
      const existing = globalThis.localStorage?.getItem(CONSENT_ID_KEY) ?? null;
      if (existing) return existing;

      const id = generateConsentId();
      globalThis.localStorage?.setItem(CONSENT_ID_KEY, id);
      return id;
    }

    const secureStore = await import("expo-secure-store");
    const existing = (await secureStore.getItemAsync?.(CONSENT_ID_KEY)) ?? null;
    if (existing) return existing;

    const id = generateConsentId();
    await secureStore.setItemAsync?.(CONSENT_ID_KEY, id);
    return id;
  } catch {
    // Keep one stable in-memory id for this session even when persistence is
    // unavailable; rotating an id per request would make consent unresolvable.
    return generateConsentId();
  }
}
