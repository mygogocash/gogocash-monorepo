import {
  APP_OPEN_POPUP_DURATIONS,
  isAppOpenPopupPlatform,
  normalizeAppOpenPopupPlatforms,
  type AppOpenPopup,
  type AppOpenPopupDuration,
  type AppOpenPopupPlatform,
} from "@gogocash/contracts";

import { appendWithdrawMarketCountryQueryParam } from "@mobile/account/customerAccountResourceEndpoints";

/**
 * Client for the PUBLIC, unguarded `GET /app-open-popups`.
 *
 * Session-less on purpose — the customer app calls this on cold start, before
 * (and regardless of) sign-in — so it is a plain `fetch` against the API base,
 * exactly like `recordCookieConsent` in `@mobile/pdpa/api`, not the
 * session-bound `createMobileApiClient`.
 *
 * ## Never throws
 *
 * This runs on EVERY cold start for EVERY user. A network failure, a 500, an
 * HTML error page from a proxy, or a payload shape nobody anticipated must
 * degrade to "no popup" — never to a rejected promise the home screen has to
 * catch, and never to a crash. Every failure path resolves to `[]`.
 *
 * ## What is NOT re-validated here
 *
 * The server already guarantees the max-3 cap, the duration enum, the date
 * formats, `endDate >= startDate`, and that the returned set is active and
 * sorted by `order`. `normalizeAppOpenPopups` is a SHAPE gate against a
 * malformed/hostile body, not a second copy of that business validation.
 *
 * ## Platform (#5117)
 *
 * The app names its platform (`?platform=ios|android|web`) and the API returns
 * only popups marked for it, so a web-only "download the app" campaign never
 * shows inside the native apps (App Store guideline 2.3.10). The app filters
 * again as a defence: a popup stays only when its list includes this platform,
 * or when it has no `platforms` field at all (an API from before #5117, which
 * `normalizeOne` reads as every platform).
 */

const APP_OPEN_POPUPS_PATH = "/app-open-popups";

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function isDuration(value: unknown): value is AppOpenPopupDuration {
  return (
    typeof value === "string" &&
    (APP_OPEN_POPUP_DURATIONS as readonly string[]).includes(value)
  );
}

function normalizeOne(entry: unknown): AppOpenPopup | null {
  if (typeof entry !== "object" || entry === null) {
    return null;
  }
  const raw = entry as Record<string, unknown>;

  const id = asString(raw.id).trim();
  if (!id) {
    return null;
  }
  if (!isDuration(raw.duration)) {
    return null;
  }

  const imageDesktop = asString(raw.imageDesktop).trim();
  const imageMobile = asString(raw.imageMobile).trim();
  // No artwork at all means there is nothing to render — drop it rather than
  // mounting an empty overlay the user has to close.
  if (!imageDesktop && !imageMobile) {
    return null;
  }

  return {
    id,
    order:
      typeof raw.order === "number" && Number.isFinite(raw.order)
        ? raw.order
        : 0,
    imageDesktop,
    imageMobile,
    link: asString(raw.link).trim(),
    duration: raw.duration,
    startDate: asString(raw.startDate),
    endForever: raw.endForever === true,
    endDate: asString(raw.endDate),
    enabled: raw.enabled !== false,
    // An API from before #5117 sends no list; that means every platform.
    platforms: normalizeAppOpenPopupPlatforms(raw.platforms),
  };
}

/**
 * The popup platform for a React Native `Platform.OS`. Every browser runtime is
 * `web`: the web app, the LINE mini-app (LIFF) and in-app browsers all run the
 * web build. A runtime the popups do not target sends no platform.
 */
export function appOpenPopupPlatformFor(
  platformOS: string,
): AppOpenPopupPlatform | null {
  return isAppOpenPopupPlatform(platformOS) ? platformOS : null;
}

/** Shape gate over an untrusted `AppOpenPopupSetResponse`-ish body. */
export function normalizeAppOpenPopups(payload: unknown): AppOpenPopup[] {
  if (typeof payload !== "object" || payload === null) {
    return [];
  }
  const popups = (payload as { popups?: unknown }).popups;
  if (!Array.isArray(popups)) {
    return [];
  }
  return popups
    .map(normalizeOne)
    .filter((popup): popup is AppOpenPopup => popup !== null);
}

export async function fetchActiveAppOpenPopups(
  baseUrl: string,
  fetchImpl: typeof fetch = fetch,
  regionCode?: string | null,
  platform?: AppOpenPopupPlatform | null,
): Promise<AppOpenPopup[]> {
  const origin = baseUrl.trim().replace(/\/+$/, "");
  if (!origin) {
    return [];
  }

  try {
    const withCountry = appendWithdrawMarketCountryQueryParam(
      APP_OPEN_POPUPS_PATH,
      regionCode,
    );
    const path = platform
      ? `${withCountry}${withCountry.includes("?") ? "&" : "?"}platform=${platform}`
      : withCountry;
    const response = await fetchImpl(`${origin}${path}`, {
      method: "GET",
      headers: { Accept: "application/json" },
    });
    if (!response.ok) {
      return [];
    }
    const popups = normalizeAppOpenPopups(await response.json());
    return platform
      ? popups.filter((popup) => popup.platforms.includes(platform))
      : popups;
  } catch {
    // Offline, DNS failure, TLS error, non-JSON body — all "no popup".
    return [];
  }
}
