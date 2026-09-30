import {
  COMPILED_COUNTRY_CODES,
  isAppChromeFeatureBadge,
  isBottomNav4Destination,
  isCustomerShell,
  isGolinkFeatureState,
  isHiddenLiveFeatureState,
  isQuestFeatureState,
  parseMobileNavDensity,
  resolveAppChrome,
  type AppChromeFeatureKey,
  type HiddenLiveFeatureState,
  type ResolvedAppChrome,
} from "@gogocash/contracts";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { getMobileEnv } from "@mobile/config/env";
import {
  isCompareEnabled,
  isLaunchV2Enabled,
  isSpendEnabled,
} from "@mobile/config/featureFlags";
import { useProductAccessMe } from "@mobile/productAccess";
import { useRegion } from "@mobile/i18n/LocaleProvider";
import { resolveBottomNavMarket } from "@mobile/navigation/bottomNavMarketItems";
import { useEffect, useState } from "react";
import { Platform } from "react-native";

/**
 * Fetch and cache the admin-controlled app chrome.
 *
 * Everything here is built around one rule: **this must never be able to make
 * the bottom bar worse than a build with no network at all.** A missing
 * answer is the compiled Quest default, which shipped for months. An empty
 * or untrusted payload is not "hide everything" — it is "no opinion".
 */

const CHROME_TIMEOUT_MS = 2_500;

const lastGoodByMarket = new Map<string, ResolvedAppChrome>();
/** Markets whose last-good came from a GET this session, not from the device. */
const fetchedThisSession = new Set<string>();
/** Markets whose GET this session has resolved: answered, failed or timed out. */
const resolvedThisSession = new Set<string>();
/**
 * One GET per market at a time. A cold start asks from the launch shell read,
 * the bottom bar and the onboarding gate within milliseconds; they share one
 * request (and so one answer, at one moment) instead of firing three.
 */
const inFlightByMarket = new Map<
  string,
  Promise<ResolvedAppChrome | undefined>
>();
/**
 * Readers per market. Whoever's GET lands (or the device cache being read),
 * every mounted reader hears it: a capped wait must not miss an answer only
 * because another caller asked for it.
 */
const listenersByMarket = new Map<string, Set<() => void>>();
/** Compiled seeds per market, kept so an unchanged status keeps its identity. */
const seedByMarket = new Map<string, ResolvedAppChrome>();
const firstRunSeedByMarket = new Map<string, ResolvedAppChrome>();

/**
 * Listen for anything that can change `currentAppChromeStatus(market)`: a GET
 * for the market resolving (answered or not) or the device cache being read.
 */
export function subscribeAppChrome(
  market: string | null | undefined,
  listener: () => void,
): () => void {
  const key = chromeCacheKey(market);
  let listeners = listenersByMarket.get(key);
  if (!listeners) {
    listeners = new Set();
    listenersByMarket.set(key, listeners);
  }
  const own = listeners;
  own.add(listener);
  return () => {
    own.delete(listener);
    if (own.size === 0 && listenersByMarket.get(key) === own) {
      listenersByMarket.delete(key);
    }
  };
}

function notifyMarket(marketKey: string): void {
  const listeners = listenersByMarket.get(marketKey);
  if (!listeners) return;
  for (const listener of [...listeners]) listener();
}

function notifyAllMarkets(): void {
  for (const marketKey of [...listenersByMarket.keys()]) {
    notifyMarket(marketKey);
  }
}

function markResolved(marketKey: string): void {
  resolvedThisSession.add(marketKey);
  notifyMarket(marketKey);
}

// ── Persisted last-good (owner decision 7, 2026-09-27) ──────────────────────
//
// The first-run Welcome must not wait on this endpoint. The last good answer
// per market is kept on the device and answers the next launch before any GET.
// It is stored RAW and re-parsed on read: a persisted value is exactly as
// untrusted as the network answer it came from, and re-parsing lets a newer
// build read an older build's cache through today's contract. Native only —
// web never onboards and keeps its network-first chrome.

export const APP_CHROME_CACHE_STORAGE_KEY = "gogocash.appChrome.lastGood.v1";
/** A normal payload is well under 2 KB; anything bigger is not worth a write. */
const APP_CHROME_CACHE_MAX_BYTES = 16_384;
const APP_CHROME_CACHE_MAX_MARKETS = 8;
/**
 * Longest a resolved GET waits for the device read before it may settle the
 * status on its own. A local read answers in milliseconds; this only bounds a
 * store that never answers, so a resolved GET always settles. It never marks
 * the cache as read: the Launch V2 first-run seed still waits for a real read,
 * so it cannot latch ahead of a persisted admin "hidden" that is merely slow.
 * Inside the onboarding wait (1.5 s). A late read still lands and notifies.
 */
export const APP_CHROME_HYDRATION_BUDGET_MS = 1_000;

export type AppChromeCacheStore = {
  getItem(key: string): Promise<string | null> | string | null;
  setItem(key: string, value: string): Promise<unknown> | unknown;
};

let cacheStoreOverride: AppChromeCacheStore | null = null;
let hydration: Promise<void> | null = null;
/** True once the device cache has really been read (or found unreadable). */
let hydrated = false;
/**
 * True once APP_CHROME_HYDRATION_BUDGET_MS has passed without the read
 * finishing. Lets a resolved GET settle the status; says nothing about what
 * the device holds, so it never stands in for `hydrated`.
 */
let hydrationBudgetElapsed = false;
/** Bumped by the test reset so a stale read cannot flip a fresh `hydrated`. */
let cacheGeneration = 0;
let persistedByMarket: Record<string, unknown> = {};

export function setAppChromeCacheStoreForTests(
  store: AppChromeCacheStore | null,
): void {
  cacheStoreOverride = store;
}

async function resolveCacheStore(): Promise<AppChromeCacheStore | null> {
  if (cacheStoreOverride) return cacheStoreOverride;
  if (Platform.OS === "web") return null;
  try {
    return (await import("@react-native-async-storage/async-storage")).default;
  } catch {
    return null;
  }
}

function markHydrated(generation: number): void {
  if (generation !== cacheGeneration) return;
  hydrated = true;
  // Every market: reading the device changes what may settle early.
  notifyAllMarkets();
}

function markHydrationBudgetElapsed(generation: number): void {
  if (generation !== cacheGeneration || hydrated) return;
  hydrationBudgetElapsed = true;
  // Every market: a GET that already resolved may settle now.
  notifyAllMarkets();
}

/**
 * Read the persisted answers into the in-memory last-good map, once per cold
 * start (memoized). Never rejects. An answer fetched this session always wins
 * over a persisted one. After APP_CHROME_HYDRATION_BUDGET_MS a resolved GET
 * may settle readers even if the store never answers; the read itself is
 * still only done when it lands.
 */
export function hydrateAppChromeCache(): Promise<void> {
  const generation = cacheGeneration;
  hydration ??= (async () => {
    const budget = setTimeout(
      () => markHydrationBudgetElapsed(generation),
      APP_CHROME_HYDRATION_BUDGET_MS,
    );
    try {
      const store = await resolveCacheStore();
      const raw = await store?.getItem(APP_CHROME_CACHE_STORAGE_KEY);
      if (typeof raw !== "string" || raw === "") return;
      const parsed = JSON.parse(raw) as { byMarket?: unknown };
      if (typeof parsed.byMarket !== "object" || parsed.byMarket === null) {
        return;
      }
      for (const [market, payload] of Object.entries(parsed.byMarket)) {
        const key = chromeCacheKey(market);
        const chrome = parsePublicAppChrome(payload);
        if (!key || !chrome) continue;
        persistedByMarket[key] = payload;
        if (!lastGoodByMarket.has(key)) lastGoodByMarket.set(key, chrome);
      }
    } catch {
      // Unreadable or corrupt: behave exactly like a fresh install.
    } finally {
      clearTimeout(budget);
      markHydrated(generation);
    }
  })();
  return hydration;
}

async function persistChromePayload(
  marketKey: string,
  payload: unknown,
): Promise<void> {
  if (!marketKey) return;
  try {
    // Merge into what is already on the device, never over it.
    await hydrateAppChromeCache();
    const store = await resolveCacheStore();
    if (!store) return;
    const next: Record<string, unknown> = { ...persistedByMarket };
    delete next[marketKey];
    next[marketKey] = payload;
    const keys = Object.keys(next);
    for (const stale of keys.slice(
      0,
      Math.max(0, keys.length - APP_CHROME_CACHE_MAX_MARKETS),
    )) {
      delete next[stale];
    }
    const serialized = JSON.stringify({ v: 1, byMarket: next });
    if (serialized.length > APP_CHROME_CACHE_MAX_BYTES) return;
    persistedByMarket = next;
    await store.setItem(APP_CHROME_CACHE_STORAGE_KEY, serialized);
  } catch {
    // Non-fatal: the next launch simply asks the network again.
  }
}

/**
 * Markets treated as onboarding-enabled on a fresh install, before app-chrome
 * has ever answered: the four compiled launch markets. Owner decision 7 — a
 * brand-new user in a launched market must not wait up to 2.5 s for the network
 * to be told the Welcome screen may show.
 */
function isFirstRunLaunchedMarket(marketKey: string): boolean {
  return COMPILED_COUNTRY_CODES.includes(marketKey);
}

function chromeCacheKey(market?: string | null): string {
  return (market ?? "").trim().toUpperCase();
}

/**
 * First paint before a successful GET: last-good, else the contract's
 * launch seed (VN/PH Favorites), else Quest. An empty last-good map must
 * not flash Quest on a seeded market.
 */
function chromeBeforeFetch(marketKey: string): ResolvedAppChrome {
  return lastGoodByMarket.get(marketKey) ?? seedChrome(marketKey);
}

function seedChrome(marketKey: string): ResolvedAppChrome {
  let seed = seedByMarket.get(marketKey);
  if (!seed) {
    seed = resolveAppChrome([], marketKey);
    seedByMarket.set(marketKey, seed);
  }
  return seed;
}

/** The compiled seed with ONLY `features.onboarding` switched on. */
function firstRunSeedChrome(marketKey: string): ResolvedAppChrome {
  let seed = firstRunSeedByMarket.get(marketKey);
  if (!seed) {
    const base = seedChrome(marketKey);
    seed = { ...base, features: { ...base.features, onboarding: "live" } };
    firstRunSeedByMarket.set(marketKey, seed);
  }
  return seed;
}

/**
 * Keep only a destination the contract recognises.
 *
 * The response is untrusted input from an unauthenticated endpoint. An
 * unknown `bottom_nav_4` is dropped rather than coerced, and
 * `profile_quest_history` is always re-derived so a stale or tampered
 * boolean cannot disagree with the tab.
 */
export function parsePublicAppChrome(
  payload: unknown,
): ResolvedAppChrome | undefined {
  if (typeof payload !== "object" || payload === null) {
    return undefined;
  }
  const body = payload as {
    market?: unknown;
    bottom_nav_4?: unknown;
    features?: {
      golink?: unknown;
      quest?: unknown;
      gogopass?: unknown;
      gototrack?: unknown;
      referral?: unknown;
      credit_score?: unknown;
      missing_order?: unknown;
      spend?: unknown;
      compare?: unknown;
      onboarding?: unknown;
      welcome_v2?: unknown;
      chat?: unknown;
      support_chat?: unknown;
    };
    mobile?: { density?: unknown };
    customer?: { shell?: unknown };
  };
  const market =
    typeof body.market === "string" && /^[A-Z]{2}$/i.test(body.market.trim())
      ? body.market.trim().toUpperCase()
      : "TH";
  const rows: {
    market: string;
    slot:
      | "bottom_nav_4"
      | "feature.golink"
      | "feature.quest"
      | "feature.gogopass"
      | "feature.gototrack"
      | "feature.referral"
      | "feature.credit_score"
      | "feature.missing_order"
      | "feature.spend"
      | "feature.compare"
      | "feature.onboarding"
      | "feature.welcome_v2"
      | "feature.chat"
      | "feature.support_chat"
      | "mobile.density"
      | "customer.shell";
    destination: string;
  }[] = [];
  if (isBottomNav4Destination(body.bottom_nav_4)) {
    rows.push({
      market,
      slot: "bottom_nav_4",
      destination: body.bottom_nav_4,
    });
  }
  if (isGolinkFeatureState(body.features?.golink)) {
    rows.push({
      market,
      slot: "feature.golink",
      destination: body.features.golink,
    });
  }
  if (isQuestFeatureState(body.features?.quest)) {
    rows.push({
      market,
      slot: "feature.quest",
      destination: body.features.quest,
    });
  }
  const liveFeatures = [
    ["gogopass", "feature.gogopass"],
    ["gototrack", "feature.gototrack"],
    ["referral", "feature.referral"],
    ["credit_score", "feature.credit_score"],
    ["missing_order", "feature.missing_order"],
    ["spend", "feature.spend"],
    ["compare", "feature.compare"],
    ["onboarding", "feature.onboarding"],
    ["welcome_v2", "feature.welcome_v2"],
    ["chat", "feature.chat"],
    ["support_chat", "feature.support_chat"],
  ] as const;
  for (const [key, slot] of liveFeatures) {
    const value = body.features?.[key];
    if (isHiddenLiveFeatureState(value)) {
      rows.push({ market, slot, destination: value });
    }
  }
  const density = parseMobileNavDensity(body.mobile?.density);
  if (density !== undefined) {
    rows.push({
      market,
      slot: "mobile.density",
      destination: String(density),
    });
  }
  // `customer` is an object on the wire; a bare string or an unknown shell is
  // dropped, never coerced, so a tampered answer cannot pick the design.
  const customer =
    typeof body.customer === "object" && body.customer !== null
      ? body.customer
      : undefined;
  if (isCustomerShell(customer?.shell)) {
    rows.push({
      market,
      slot: "customer.shell",
      destination: customer.shell,
    });
  }
  if (rows.length === 0) {
    return undefined;
  }
  const resolved = resolveAppChrome(rows, market);
  const badgeBody =
    typeof (payload as { feature_badges?: unknown }).feature_badges ===
      "object" &&
    (payload as { feature_badges?: unknown }).feature_badges !== null
      ? (payload as { feature_badges: Record<string, unknown> }).feature_badges
      : undefined;
  if (!badgeBody) return resolved;
  const feature_badges = { ...resolved.feature_badges };
  for (const key of Object.keys(feature_badges) as AppChromeFeatureKey[]) {
    if (!isAppChromeFeatureBadge(badgeBody[key])) continue;
    const state = resolved.features[key];
    feature_badges[key] =
      state === "live" && badgeBody[key] === "beta" ? "beta" : "none";
  }
  return { ...resolved, feature_badges };
}

export type ChromeGoLinkMode = "hidden" | "comingSoon" | "enabled";

/**
 * Env hide is the store kill switch. After that, the market overlay wins —
 * PH can be live while another market is Soon.
 */
export function resolveMarketGoLinkMode(
  chrome: Pick<ResolvedAppChrome, "features">,
  envHidden: boolean,
): ChromeGoLinkMode {
  if (envHidden) return "hidden";
  if (chrome.features.golink === "hidden") return "hidden";
  if (chrome.features.golink === "coming_soon") return "comingSoon";
  return "enabled";
}

/**
 * Env hide is the store kill switch. Admin `live` cannot turn a hidden
 * binary on. Admin `hidden` can still turn an enabled binary off for one
 * market.
 */
export function resolveMarketLiveFeature(
  chromeState: HiddenLiveFeatureState,
  envEnabled: boolean,
): boolean {
  return envEnabled && chromeState === "live";
}

/**
 * GET the market's chrome. Concurrent callers for the same market (and API)
 * share one request. Every outcome notifies the market's readers
 * (`subscribeAppChrome`), so an answer reaches readers that did not ask.
 */
export function fetchAppChrome(
  apiUrl: string,
  fetchImpl: typeof fetch = fetch,
  market?: string | null,
): Promise<ResolvedAppChrome | undefined> {
  const cacheKey = chromeCacheKey(market);

  if (!apiUrl) {
    // Nothing is configured to answer, so nothing better is coming. Resolve
    // on a microtask: this can be reached from a render body (the launch
    // shell source), and notifying subscribers there updates other
    // components mid-render.
    return Promise.resolve().then(() => {
      markResolved(cacheKey);
      return lastGoodByMarket.get(cacheKey);
    });
  }

  const flightKey = `${apiUrl}\n${cacheKey}`;
  const pending = inFlightByMarket.get(flightKey);
  if (pending) return pending;
  const request = requestAppChrome(apiUrl, fetchImpl, cacheKey).finally(() => {
    if (inFlightByMarket.get(flightKey) === request) {
      inFlightByMarket.delete(flightKey);
    }
  });
  inFlightByMarket.set(flightKey, request);
  return request;
}

async function requestAppChrome(
  apiUrl: string,
  fetchImpl: typeof fetch,
  cacheKey: string,
): Promise<ResolvedAppChrome | undefined> {
  const controller = new AbortController();
  // Every caller shares this request, so it must end at the timeout even on
  // a transport that ignores the abort signal.
  let expire: () => void = () => undefined;
  const expired = new Promise<never>((_, reject) => {
    expire = () => reject(new Error("app-chrome timeout"));
  });
  expired.catch(() => undefined);
  const timeout = setTimeout(() => {
    controller.abort();
    expire();
  }, CHROME_TIMEOUT_MS);
  try {
    const marketParam = cacheKey
      ? `?market=${encodeURIComponent(cacheKey)}`
      : "";
    // The request starts synchronously (callers share it), but a transport
    // that throws synchronously becomes a rejection: the `finally` below, and
    // its subscriber notification, must run after an await, never inside the
    // render body that may have started this (see fetchAppChrome).
    let transport: Promise<Response>;
    try {
      transport = fetchImpl(
        `${apiUrl.replace(/\/+$/, "")}/app-chrome${marketParam}`,
        {
          headers: { Accept: "application/json" },
          signal: controller.signal,
        },
      );
    } catch (error) {
      transport = Promise.reject(error);
    }
    const response = await Promise.race([transport, expired]);
    if (!response.ok) {
      return lastGoodByMarket.get(cacheKey);
    }
    const body: unknown = await Promise.race([response.json(), expired]);
    const parsed = parsePublicAppChrome(body);
    if (!parsed) {
      return lastGoodByMarket.get(cacheKey);
    }
    lastGoodByMarket.set(cacheKey, parsed);
    fetchedThisSession.add(cacheKey);
    void persistChromePayload(cacheKey, body);
    return parsed;
  } catch {
    return lastGoodByMarket.get(cacheKey);
  } finally {
    clearTimeout(timeout);
    // After last-good is stored, so readers that hear it read the answer.
    markResolved(cacheKey);
  }
}

export function resetAppChromeCacheForTests(): void {
  lastGoodByMarket.clear();
  fetchedThisSession.clear();
  resolvedThisSession.clear();
  inFlightByMarket.clear();
  listenersByMarket.clear();
  seedByMarket.clear();
  firstRunSeedByMarket.clear();
  hydration = null;
  hydrated = false;
  hydrationBudgetElapsed = false;
  cacheGeneration += 1;
  persistedByMarket = {};
}

/**
 * Live chrome for this market. First paint is last-good or the compiled
 * Quest default; a successful GET then replaces it. A failed GET never
 * empties the bar.
 */
/**
 * `settled` is false until this market has a decidable answer: a last-good
 * (fetched this session or persisted on the device), the launched-market
 * first-run default (see `chromeStatusBeforeFetch`), or the GET resolving (or
 * timing out).
 *
 * Every consumer but one wants `useAppChrome`, which answers immediately with
 * the compiled default and swaps in the real answer when it lands — a nav bar
 * must paint now. A one-shot gate cannot do that: it decides once and lives
 * with the answer, so "we have not asked yet" has to be distinguishable from
 * "the admin said off". Hence the status variant rather than a second fetch.
 */
export type AppChromeStatus = {
  chrome: ResolvedAppChrome;
  settled: boolean;
  /**
   * Where `chrome` came from:
   * - `network`: a GET for this market succeeded this session;
   * - `persisted`: the last good answer kept on the device;
   * - `seed`: nothing learned yet — the compiled launch seed, including the
   *   launched-market first-run default that settles at once with only
   *   `features.onboarding` on. A seed says nothing about the admin's other
   *   toggles (Welcome 2.0, the shell), so a decision that depends on them
   *   must not latch on it while a real answer may still arrive.
   */
  source: AppChromeSource;
  /**
   * True once this session's GET for the market has resolved (answered,
   * failed or timed out) AND the device cache has been read (or its read
   * budget ran out): no better answer is on its way this launch. A decision waiting for a real answer can stop
   * waiting when `fetched` is true and `source` is still `seed` (an offline
   * fresh install).
   */
  fetched: boolean;
};

export type AppChromeSource = "network" | "persisted" | "seed";

/** Source of this market's last-good, or null when there is none. */
function lastGoodSource(marketKey: string): AppChromeSource | null {
  if (!lastGoodByMarket.has(marketKey)) return null;
  return fetchedThisSession.has(marketKey) ? "network" : "persisted";
}

function initialChromeStatus(marketKey: string): AppChromeStatus {
  const source = lastGoodSource(marketKey);
  return {
    chrome: chromeBeforeFetch(marketKey),
    settled: source !== null,
    source: source ?? "seed",
    fetched: false,
  };
}

/**
 * The answer available WITHOUT waiting for the GET (owner decision 7):
 * - a last-good for this market (fetched this session or persisted) → settled;
 * - else, on native in a Launch V2 build, a launched market → settled on the
 *   compiled launch seed with ONLY `features.onboarding` switched on;
 * - else → not settled; the caller waits for the GET, as before.
 *
 * The seed is Launch V2 only (splash review): it exists so the launch intro
 * can reveal a painted Welcome, and a store build without the intro keeps
 * today's wait. The persisted last-good above is for everyone.
 *
 * `COMPILED_DEFAULT_ONBOARDING` stays "hidden" in the contract: that is still
 * the answer for an unlaunched market, for web, and after a GET that says so.
 */
export function chromeStatusBeforeFetch(
  marketKey: string,
  platform: string,
  launchV2: boolean = isLaunchV2Enabled(),
): AppChromeStatus {
  const lastGood = lastGoodByMarket.get(marketKey);
  const lastGoodFrom = lastGoodSource(marketKey);
  if (lastGood && lastGoodFrom) {
    return {
      chrome: lastGood,
      settled: true,
      source: lastGoodFrom,
      fetched: false,
    };
  }
  if (launchV2 && platform !== "web" && isFirstRunLaunchedMarket(marketKey)) {
    return {
      chrome: firstRunSeedChrome(marketKey),
      settled: true,
      source: "seed",
      fetched: false,
    };
  }
  return {
    chrome: seedChrome(marketKey),
    settled: false,
    source: "seed",
    fetched: false,
  };
}

/**
 * This market's status from what the session knows right now.
 *
 * Until the device cache has really been read only a last-good already in
 * memory may settle: the launched-market seed must not latch ahead of a
 * persisted admin "hidden", however slow the read. A store that never answers
 * is bounded by APP_CHROME_HYDRATION_BUDGET_MS: past it a resolved GET settles
 * on what it answered (last-good, else the compiled seed — never the Launch V2
 * first-run seed). Once the cache has been read, the early answer applies, and
 * a resolved GET settles whatever is left (a failed GET answers last-good,
 * else the seed; never leave a gate waiting forever).
 */
export function currentAppChromeStatus(
  market: string | null | undefined,
  platform: string = Platform.OS,
): AppChromeStatus {
  const key = chromeCacheKey(market);
  if (!hydrated) {
    const initial = initialChromeStatus(key);
    return hydrationBudgetElapsed && resolvedThisSession.has(key)
      ? { ...initial, settled: true, fetched: true }
      : initial;
  }
  const status = chromeStatusBeforeFetch(key, platform);
  return resolvedThisSession.has(key)
    ? { ...status, settled: true, fetched: true }
    : status;
}

function sameChromeStatus(a: AppChromeStatus, b: AppChromeStatus): boolean {
  return (
    a.chrome === b.chrome &&
    a.settled === b.settled &&
    a.source === b.source &&
    a.fetched === b.fetched
  );
}

export function useAppChromeStatus(
  market: string | null | undefined,
): AppChromeStatus {
  const key = chromeCacheKey(market);
  const [status, setStatus] = useState<AppChromeStatus>(() =>
    currentAppChromeStatus(key),
  );

  useEffect(() => {
    let cancelled = false;
    const sync = () => {
      if (cancelled) return;
      const next = currentAppChromeStatus(key);
      setStatus((previous) =>
        sameChromeStatus(previous, next) ? previous : next,
      );
    };
    sync();
    // Any caller's answer for this market (the launch shell read, another
    // screen) or the device cache being read reaches this reader at once.
    const unsubscribe = subscribeAppChrome(key, sync);
    // Persisted last-good, or the launched-market default, answers early; the
    // GET (shared with any caller already asking) replaces it when it lands.
    void hydrateAppChromeCache().then(sync);
    void fetchAppChrome(getMobileEnv().apiUrl, fetch, key).then(sync);
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [key]);

  return status;
}

export function useAppChrome(
  market: string | null | undefined,
): ResolvedAppChrome {
  return useAppChromeStatus(market).chrome;
}

export function useSessionAppChromeStatus(): AppChromeStatus {
  const session = useMobileSessionSnapshot();
  const { region } = useRegion();
  return useAppChromeStatus(
    resolveBottomNavMarket(
      typeof session?.market === "string" ? session.market : undefined,
      region,
    ),
  );
}

export function useSessionAppChrome(): ResolvedAppChrome {
  return useSessionAppChromeStatus().chrome;
}

export function useMarketGoLinkMode(): ChromeGoLinkMode {
  const chrome = useSessionAppChrome();
  return resolveMarketGoLinkMode(
    chrome,
    process.env.EXPO_PUBLIC_ENABLE_GOLINK === "0",
  );
}

export function useMarketSpendEnabled(): boolean {
  const chrome = useSessionAppChrome();
  const access = useProductAccessMe();
  return (
    access.spend &&
    resolveMarketLiveFeature(chrome.features.spend, isSpendEnabled())
  );
}

export function useMarketCompareEnabled(): boolean {
  const chrome = useSessionAppChrome();
  const access = useProductAccessMe();
  return (
    access.compare &&
    resolveMarketLiveFeature(chrome.features.compare, isCompareEnabled())
  );
}

const PROFILE_HREF_FEATURE: ReadonlyArray<[string, AppChromeFeatureKey]> = [
  ["/referral", "referral"],
  ["/gototrack", "gototrack"],
  ["/membership", "gogopass"],
  ["/missing-orders", "missing_order"],
  ["/spend", "spend"],
  ["/quest/history", "quest"],
  ["/credit-score", "credit_score"],
  ["/golink", "golink"],
];

/** Map a Profile menu href to the app-chrome feature that owns its Beta pill. */
export function profileHrefFeatureKey(
  href: string,
): AppChromeFeatureKey | null {
  const path = href.split("?")[0] ?? href;
  for (const [prefix, key] of PROFILE_HREF_FEATURE) {
    if (path === prefix || path.startsWith(`${prefix}/`)) return key;
  }
  return null;
}

/** True when this Profile row should show the Beta pill. */
export function profileRowShowsBeta(
  href: string,
  chrome: Pick<ResolvedAppChrome, "feature_badges">,
): boolean {
  const key = profileHrefFeatureKey(href);
  return key != null && chrome.feature_badges[key] === "beta";
}
