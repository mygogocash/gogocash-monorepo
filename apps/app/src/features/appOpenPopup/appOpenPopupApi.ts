import {
  APP_OPEN_POPUP_DURATIONS,
  type AppOpenPopup,
  type AppOpenPopupDuration,
} from "@gogocash/contracts";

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
    order: typeof raw.order === "number" && Number.isFinite(raw.order) ? raw.order : 0,
    imageDesktop,
    imageMobile,
    link: asString(raw.link).trim(),
    duration: raw.duration,
    startDate: asString(raw.startDate),
    endForever: raw.endForever === true,
    endDate: asString(raw.endDate),
    enabled: raw.enabled !== false,
  };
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
): Promise<AppOpenPopup[]> {
  const origin = baseUrl.trim().replace(/\/+$/, "");
  if (!origin) {
    return [];
  }

  try {
    const response = await fetchImpl(`${origin}${APP_OPEN_POPUPS_PATH}`, {
      method: "GET",
      headers: { Accept: "application/json" },
    });
    if (!response.ok) {
      return [];
    }
    return normalizeAppOpenPopups(await response.json());
  } catch {
    // Offline, DNS failure, TLS error, non-JSON body — all "no popup".
    return [];
  }
}
