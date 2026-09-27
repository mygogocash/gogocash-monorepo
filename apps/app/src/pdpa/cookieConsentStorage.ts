import { Platform } from "react-native";
import { webCookieConsentBanner } from "@mobile/design/webDesignParity";
import type { ConsentPurpose } from "@gogocash/analytics-schema";

import { getMobileEnv } from "@mobile/config/env";
import {
  recordCookieConsent,
  type CookieConsentPurpose,
} from "@mobile/pdpa/api";
import {
  emitConsentGranted,
  emitConsentRevoked,
} from "@mobile/pdpa/consentAnalytics";
import { consentIdEntropy } from "@mobile/security/secureRandomId";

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

function isPolicyStale(policyVersion: unknown): boolean {
  return (
    typeof policyVersion !== "number" || policyVersion < CONSENT_POLICY_VERSION
  );
}

function parseStoredConsent(raw: string): {
  consent: GranularConsent;
  needsRewrite: boolean;
  policyStale: boolean;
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
      // Legacy / unversioned rows predate policy stamping — re-prompt.
      policyStale: true,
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
    policyStale: isPolicyStale(parsed.policy_version),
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

/**
 * `c_<ts36>_<entropy>` — the API's anonymous-actor key accepts only this
 * shape (`apps/api/src/analytics/actor-key.ts`). The entropy is a platform
 * CSPRNG uuid with its hyphens removed (`secureRandomId.ts`). Ids already
 * stored by earlier versions are read back unchanged.
 */
function generateConsentId(): string {
  return `c_${Date.now().toString(36)}_${consentIdEntropy()}`;
}

async function clearCookieConsentDismissed(): Promise<void> {
  cachedDismissed = false;
  try {
    if (Platform.OS === "web") {
      globalThis.localStorage?.removeItem(STORAGE_KEY);
      return;
    }
    const secureStore = await import("expo-secure-store");
    await secureStore.deleteItemAsync?.(STORAGE_KEY);
  } catch {
    // Non-fatal — in-memory dismissed flag already cleared.
  }
}

/** Pre-hydrate consent state asynchronously from native SecureStore or Web localStorage. */
export async function initConsentStoreAsync(): Promise<GranularConsent> {
  if (isHydrated && cachedGranularConsent) {
    return cachedGranularConsent;
  }
  let needsRewrite = false;
  let policyStale = false;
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
        policyStale = stored.policyStale;
      } else {
        const legacyGranted =
          globalThis.localStorage?.getItem(ANALYTICS_CONSENT_KEY) ===
          ANALYTICS_CONSENT_GRANTED;
        cachedGranularConsent = migrateLegacyConsent(legacyGranted);
        // Legacy boolean alone has no policy stamp — re-prompt if they had decided.
        policyStale = cachedDismissed === true || legacyGranted;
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
        policyStale = stored.policyStale;
      } else {
        const rawLegacy =
          (await secureStore.getItemAsync?.(ANALYTICS_CONSENT_KEY)) ?? null;
        const legacyGranted = rawLegacy === ANALYTICS_CONSENT_GRANTED;
        cachedGranularConsent = migrateLegacyConsent(legacyGranted);
        policyStale = cachedDismissed === true || legacyGranted;
      }
    }
  } catch {
    cachedGranularConsent = { ...DEFAULT_GRANULAR_CONSENT };
    needsRewrite = false;
    policyStale = false;
  }
  isHydrated = true;

  if (policyStale) {
    await clearCookieConsentDismissed();
  }

  if (needsRewrite) {
    await persistGranularConsent(cachedGranularConsent, {
      migrated_at: new Date().toISOString(),
    });
  }

  return cachedGranularConsent;
}

function readStoredPolicyStaleSync(): boolean {
  try {
    if (Platform.OS !== "web") {
      return false;
    }
    const rawGranular =
      globalThis.localStorage?.getItem(GRANULAR_CONSENT_KEY) ?? null;
    if (!rawGranular) {
      return false;
    }
    return parseStoredConsent(rawGranular).policyStale;
  } catch {
    return false;
  }
}

export function readCookieConsentDismissedSync(): boolean {
  if (readStoredPolicyStaleSync()) {
    return false;
  }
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

export type WriteGranularConsentOptions = {
  /** Defaults to PRIVACY_CENTER for settings saves; banner uses IN_APP_ONBOARDING. */
  method?: string;
  /**
   * When the caller already POSTed via {@link recordConsentDecision} (banner
   * accept/deny), skip the second remote write — local persist only.
   */
  skipRemote?: boolean;
};

/**
 * Shared consent audit writer for banner accept/deny and Privacy Center /
 * granular writes. Resolves the stable per-install consent id, then POSTs to
 * the real API base via {@link recordCookieConsent}.
 */
export async function recordConsentDecision(input: {
  method: string;
  purposes: CookieConsentPurpose[];
  locale?: "en" | "th";
}): Promise<boolean> {
  try {
    const consentId = await getOrCreateConsentId();
    return await recordCookieConsent(getMobileEnv().apiUrl, {
      consentId,
      method: input.method,
      purposes: input.purposes,
      locale: input.locale,
      // #2230 — the notice version in force when this decision was made.
      policyVersion: CONSENT_POLICY_VERSION,
    });
  } catch {
    return false;
  }
}

/** Map a local granular decision into the POST /pdpa/consent purpose rows. */
export function purposesFromGranularConsent(
  consent: GranularConsent,
  consentText: string,
): CookieConsentPurpose[] {
  return [
    {
      purposeCode: "essential",
      granted: true,
      consentText: `${consentText} — essential`,
    },
    {
      purposeCode: "product_analytics",
      granted: consent.product_analytics,
      consentText: `${consentText} — product_analytics`,
    },
    {
      purposeCode: "session_replay",
      granted: consent.session_replay,
      consentText: `${consentText} — session_replay`,
    },
    {
      purposeCode: "marketing_analytics",
      granted: consent.marketing_analytics,
      consentText: `${consentText} — marketing_analytics`,
    },
  ];
}

const OPTIONAL_CONSENT_PURPOSES = [
  "product_analytics",
  "session_replay",
  "marketing_analytics",
] as const satisfies readonly ConsentPurpose[];

function diffOptionalPurposes(
  previous: GranularConsent,
  next: GranularConsent,
): { granted: ConsentPurpose[]; revoked: ConsentPurpose[] } {
  const granted: ConsentPurpose[] = [];
  const revoked: ConsentPurpose[] = [];
  for (const purpose of OPTIONAL_CONSENT_PURPOSES) {
    if (next[purpose] && !previous[purpose]) {
      granted.push(purpose);
    } else if (!next[purpose] && previous[purpose]) {
      revoked.push(purpose);
    }
  }
  return { granted, revoked };
}

export async function writeGranularConsent(
  updates: Partial<Omit<GranularConsent, "essential">>,
  options: WriteGranularConsentOptions = {},
): Promise<GranularConsent> {
  const { consent } = await writeGranularConsentWithReceipt(updates, options);
  return consent;
}

type GranularConsentWriteReceipt = {
  consent: GranularConsent;
  /**
   * True only when this call's own audit POST was confirmed by the server.
   * False when it failed, and false under `skipRemote` (the caller owns that
   * POST and already knows its result).
   */
  recorded: boolean;
};

/**
 * {@link writeGranularConsent} that also reports whether the server accepted
 * the audit row. The local save never waits on it (fail-closed gating applies
 * at once, so a withdrawal works offline); a caller that must only act on a
 * persisted decision — prod-readiness F13 — reads `recorded`.
 */
export async function writeGranularConsentWithReceipt(
  updates: Partial<Omit<GranularConsent, "essential">>,
  options: WriteGranularConsentOptions = {},
): Promise<GranularConsentWriteReceipt> {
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

  const method = options.method ?? "PRIVACY_CENTER";

  let recorded = false;
  if (!options.skipRemote) {
    // Best-effort audit write — local fail-closed gating must not wait on the
    // network. Banner accept/deny POST first via recordConsentDecision and pass
    // skipRemote so dismissal stays server-gated without a double write.
    recorded = await recordConsentDecision({
      method,
      purposes: purposesFromGranularConsent(next, "granular consent update"),
    });
  }

  // Client consent_granted / consent_revoked must fire BEFORE listeners tear
  // down PostHog. Banner skipRemote path already POSTed — server owns those
  // events (and banner_shown / consent_denied); do not double-emit here.
  if (!options.skipRemote) {
    const { granted, revoked } = diffOptionalPurposes(current, next);
    if (granted.length > 0) {
      const consentId = await getOrCreateConsentId();
      emitConsentGranted({
        purposes: granted,
        method,
        consent_id: consentId,
        cross_border_ack: method === "IN_APP_ONBOARDING",
      });
    }
    if (revoked.length > 0) {
      emitConsentRevoked({ purposes_revoked: revoked });
    }
  }

  notifyConsentListeners(next);
  return { consent: next, recorded };
}

/** Product-analytics-only compatibility wrapper used by the cookie banner. */
export async function writeAnalyticsConsent(
  granted: boolean,
  options: WriteGranularConsentOptions = {},
): Promise<void> {
  await writeGranularConsent(
    granted
      ? { product_analytics: true }
      : {
          product_analytics: false,
          session_replay: false,
          marketing_analytics: false,
        },
    options,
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
