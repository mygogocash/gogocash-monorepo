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
 * Last good response, kept for the process lifetime.
 *
 * A flaky network must not flap the sign-in screen: without this, one failed
 * refresh would drop the app back to compiled defaults and visibly add buttons
 * an admin had turned off. Deliberately in memory only — persisting it would
 * make a stale disable outlive an admin re-enabling the provider, and the
 * compiled default is a safer floor than a stale disk value.
 */
let lastGoodMatrix: AuthProviderAvailability | undefined;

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
  if (!apiUrl) {
    return lastGoodMatrix;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), AVAILABILITY_TIMEOUT_MS);
  try {
    // ?market resolves that market's overlay server-side (M2). Sign-in runs
    // pre-session, so the region picker value is the market signal here; the
    // last-good cache is deliberately market-agnostic — a stale other-market
    // matrix still passes the client's own 4.8 coercion and beats "no data".
    const marketParam = market?.trim()
      ? `?market=${encodeURIComponent(market.trim())}`
      : "";
    const response = await fetchImpl(
      `${apiUrl.replace(/\/+$/, "")}/auth/provider-availability${marketParam}`,
      { headers: { Accept: "application/json" }, signal: controller.signal },
    );
    if (!response.ok) {
      return lastGoodMatrix;
    }
    const parsed = parseAuthProviderAvailability(await response.json());
    if (!parsed) {
      return lastGoodMatrix;
    }
    lastGoodMatrix = parsed;
    return parsed;
  } catch {
    // Timeout, abort, offline, or malformed JSON. All of them mean "no opinion
    // available", never "disable everything".
    return lastGoodMatrix;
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
  lastGoodMatrix = undefined;
}
