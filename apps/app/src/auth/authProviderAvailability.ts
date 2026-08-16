import {
  isAuthPlatform,
  isAuthProviderId,
  type AuthPlatform,
  type AuthProviderAvailability,
  type PlatformProviderAvailability,
} from "@gogocash/contracts";

/**
 * Fetch and cache the admin-controlled provider matrix.
 *
 * Everything here is built around one rule: **this must never be able to make
 * sign-in worse than a build with no network at all.** The matrix can only
 * narrow what the binary supports, so a missing answer is not a degraded answer
 * — it is the pre-feature answer, which shipped for months.
 *
 * That is why every failure path returns `undefined` rather than an empty matrix.
 * `{}` and `undefined` happen to behave the same in the resolver today, but they
 * mean different things, and returning `{}` on failure would invite someone to
 * later "helpfully" treat an absent provider as disabled.
 */

/** Bounded so a hung request cannot delay the sign-in screen behind it. */
const AVAILABILITY_TIMEOUT_MS = 2_500;

/**
 * Last good response per market, kept for the process lifetime.
 *
 * A flaky network must not flap the sign-in screen: without this, one failed
 * refresh would drop the app back to compiled defaults and visibly add buttons
 * an admin had turned off. Deliberately in memory only — persisting it would
 * make a stale disable outlive an admin re-enabling the provider, and the
 * compiled default is a safer floor than a stale disk value.
 *
 * Keyed by market because that same "safer floor" argument applies to a stale
 * OTHER-market answer (#1912 item 6). The blast radius of sharing was bounded —
 * the matrix can only narrow the compiled set, so a foreign matrix could never
 * surface a provider this binary would not have shown anyway — but it could
 * hide one the member's own market enables, and compiled defaults are the
 * better answer than another market's opinion. Keying costs nothing for the
 * case the cache exists for: a member who stays in one market hits the same
 * entry on every refresh, so same-market flap protection is unchanged.
 *
 * Bounded by the region picker's closed `RegionCode` list, so this cannot grow
 * without an operator shipping a new region.
 */
const lastGoodByMarket = new Map<string, AuthProviderAvailability>();

/**
 * Cache key for a market, derived exactly like the `?market=` query value.
 *
 * Sharing one normaliser is the point: the key and the URL cannot drift, so a
 * blank/whitespace market — which sends no query at all — reads and writes the
 * unscoped bucket rather than inventing a `"  "` entry that nothing else hits.
 */
function availabilityCacheKey(market?: string): string {
  return market?.trim() ?? "";
}

/**
 * Keep only keys the contract recognises, and only real booleans.
 *
 * The response is untrusted input from an unauthenticated endpoint. An unknown
 * platform or provider key is dropped rather than carried, and a non-boolean is
 * dropped rather than coerced — `"false"` is truthy, and coercing it would turn a
 * server-side mistake into an enabled provider.
 */
export function parseAuthProviderAvailability(
  payload: unknown,
): AuthProviderAvailability | undefined {
  if (typeof payload !== "object" || payload === null) {
    return undefined;
  }

  const matrix: AuthProviderAvailability = {};
  for (const [platformKey, row] of Object.entries(
    payload as Record<string, unknown>,
  )) {
    if (!isAuthPlatform(platformKey)) continue;
    if (typeof row !== "object" || row === null) continue;

    const parsedRow: PlatformProviderAvailability = {};
    for (const [providerKey, value] of Object.entries(
      row as Record<string, unknown>,
    )) {
      if (!isAuthProviderId(providerKey)) continue;
      if (typeof value !== "boolean") continue;
      parsedRow[providerKey] = value;
    }
    matrix[platformKey] = parsedRow;
  }
  return matrix;
}

/**
 * Read the matrix, or `undefined` when it cannot be trusted.
 *
 * A session-less plain `fetch`, matching `recordCookieConsent`: the sign-in
 * screen needs this before any session exists, so the shared authenticated
 * client is the wrong tool and would add a session read to the critical path.
 */
export async function fetchAuthProviderAvailability(
  apiUrl: string,
  fetchImpl: typeof fetch = fetch,
  market?: string,
): Promise<AuthProviderAvailability | undefined> {
  const cacheKey = availabilityCacheKey(market);

  if (!apiUrl) {
    return lastGoodByMarket.get(cacheKey);
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), AVAILABILITY_TIMEOUT_MS);
  try {
    // ?market resolves that market's overlay server-side (M2). Sign-in runs
    // pre-session, so the region picker value is the market signal here, and
    // the last-good cache is keyed by the same value so a failed refresh falls
    // back to THIS market's last answer or to compiled defaults — never to
    // another market's matrix.
    const marketParam = cacheKey
      ? `?market=${encodeURIComponent(cacheKey)}`
      : "";
    const response = await fetchImpl(
      `${apiUrl.replace(/\/+$/, "")}/auth/provider-availability${marketParam}`,
      { headers: { Accept: "application/json" }, signal: controller.signal },
    );
    if (!response.ok) {
      return lastGoodByMarket.get(cacheKey);
    }
    const parsed = parseAuthProviderAvailability(await response.json());
    if (!parsed) {
      return lastGoodByMarket.get(cacheKey);
    }
    lastGoodByMarket.set(cacheKey, parsed);
    return parsed;
  } catch {
    // Timeout, abort, offline, or malformed JSON. All of them mean "no opinion
    // available", never "disable everything".
    return lastGoodByMarket.get(cacheKey);
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Which matrix row applies to this runtime.
 *
 * MiniApp wins over the OS when both could match, because a Telegram Mini App
 * runs inside a web view on a phone: `Platform.OS` would say `web` while the
 * surface an admin means to configure is `miniapp`. Getting this backwards would
 * apply the wrong row and silently ignore the operator's intent.
 */
export function resolveAvailabilityPlatform(
  platformOS: string,
  options?: { miniAppRuntime?: boolean },
): AuthPlatform | undefined {
  if (options?.miniAppRuntime) {
    return "miniapp";
  }
  return isAuthPlatform(platformOS) ? platformOS : undefined;
}

/** Reset the process cache. Tests only — never call this from app code. */
export function resetAuthProviderAvailabilityCacheForTests(): void {
  lastGoodByMarket.clear();
}
