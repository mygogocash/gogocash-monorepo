import {
  isAppChromeFeatureBadge,
  isBottomNav4Destination,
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
import { isCompareEnabled, isSpendEnabled } from "@mobile/config/featureFlags";
import { useProductAccessMe } from "@mobile/productAccess";
import { useRegion } from "@mobile/i18n/LocaleProvider";
import { resolveBottomNavMarket } from "@mobile/navigation/bottomNavMarketItems";
import { useEffect, useState } from "react";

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

function chromeCacheKey(market?: string | null): string {
  return (market ?? "").trim().toUpperCase();
}

/**
 * First paint before a successful GET: last-good, else the contract's
 * launch seed (VN/PH Favorites), else Quest. An empty last-good map must
 * not flash Quest on a seeded market.
 */
function chromeBeforeFetch(marketKey: string): ResolvedAppChrome {
  return lastGoodByMarket.get(marketKey) ?? resolveAppChrome([], marketKey);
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
      chat?: unknown;
      support_chat?: unknown;
    };
    mobile?: { density?: unknown };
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
      | "feature.chat"
      | "feature.support_chat"
      | "mobile.density";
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

export async function fetchAppChrome(
  apiUrl: string,
  fetchImpl: typeof fetch = fetch,
  market?: string | null,
): Promise<ResolvedAppChrome | undefined> {
  const cacheKey = chromeCacheKey(market);

  if (!apiUrl) {
    return lastGoodByMarket.get(cacheKey);
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), CHROME_TIMEOUT_MS);
  try {
    const marketParam = cacheKey
      ? `?market=${encodeURIComponent(cacheKey)}`
      : "";
    const response = await fetchImpl(
      `${apiUrl.replace(/\/+$/, "")}/app-chrome${marketParam}`,
      { headers: { Accept: "application/json" }, signal: controller.signal },
    );
    if (!response.ok) {
      return lastGoodByMarket.get(cacheKey);
    }
    const parsed = parsePublicAppChrome(await response.json());
    if (!parsed) {
      return lastGoodByMarket.get(cacheKey);
    }
    lastGoodByMarket.set(cacheKey, parsed);
    return parsed;
  } catch {
    return lastGoodByMarket.get(cacheKey);
  } finally {
    clearTimeout(timeout);
  }
}

export function resetAppChromeCacheForTests(): void {
  lastGoodByMarket.clear();
}

/**
 * Live chrome for this market. First paint is last-good or the compiled
 * Quest default; a successful GET then replaces it. A failed GET never
 * empties the bar.
 */
/**
 * `settled` is false until the GET has resolved (or timed out) at least once
 * for this market.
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
};

export function useAppChromeStatus(
  market: string | null | undefined,
): AppChromeStatus {
  const key = chromeCacheKey(market);
  const [status, setStatus] = useState<AppChromeStatus>(() => ({
    chrome: chromeBeforeFetch(key),
    settled: false,
  }));

  useEffect(() => {
    setStatus({ chrome: chromeBeforeFetch(key), settled: false });
    let cancelled = false;
    void fetchAppChrome(getMobileEnv().apiUrl, fetch, key).then((next) => {
      if (cancelled) return;
      // A failed fetch still settles: the answer is then the compiled default,
      // which for onboarding is "hidden". Never leave a gate waiting forever.
      setStatus((previous) => ({
        chrome: next ?? previous.chrome,
        settled: true,
      }));
    });
    return () => {
      cancelled = true;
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
