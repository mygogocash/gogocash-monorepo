import {
  FLOATING_WIDGET_LABEL_MAX_LENGTH,
  isBannerAppDestination,
  isFloatingWidgetHttpsUrl,
  isFloatingWidgetMotion,
  normalizeFloatingWidgetAppearance,
  parseIsoInstantMs,
  type FloatingWidget,
  type FloatingWidgetLink,
} from "@gogocash/contracts";

import { appendWithdrawMarketCountryQueryParam } from "@mobile/account/customerAccountResourceEndpoints";

/**
 * Client for the PUBLIC `GET /floating-widget?country=` (S15).
 *
 * Session-less, like `appOpenPopupApi`: a plain `fetch` against the API base,
 * so a guest on v2 Home sees the same market widget as a member.
 *
 * ## Never throws
 *
 * Home must not depend on this call. A network failure, a non-OK status, an
 * HTML error page or an unexpected body all resolve to `null` (no widget).
 *
 * ## Strict shape gate
 *
 * The server validates on save, but the app still refuses any widget that
 * does not match the contract exactly: an unknown motion, a non-https image,
 * a link that is neither a closed banner key nor an https URL, or an `endsAt`
 * without an explicit offset. A refused widget is simply not shown. Unknown
 * fields are dropped, so nothing the contract does not name reaches the UI.
 */

export const FLOATING_WIDGET_PATH = "/floating-widget";

/**
 * `['floating-widget', apiUrl, region]`. I-home's pull-to-refetch invalidates
 * the `['floating-widget']` root, which matches every market.
 */
export function floatingWidgetQueryKey(
  apiUrl: string,
  region: string,
): readonly ["floating-widget", string, string] {
  return ["floating-widget", apiUrl, region];
}

/** Mirrors the contract's server-minted id rule; the id is sent to analytics. */
const WIDGET_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function parseLink(value: unknown): FloatingWidgetLink | null {
  if (!isRecord(value)) return null;
  if (value.kind === "app" && isBannerAppDestination(value.destination)) {
    return { kind: "app", destination: value.destination };
  }
  if (value.kind === "external" && isFloatingWidgetHttpsUrl(value.url)) {
    return { kind: "external", url: value.url };
  }
  return null;
}

/** `FloatingWidgetResponse` body → the widget to show, or null. */
export function parseFloatingWidgetResponse(
  payload: unknown,
): FloatingWidget | null {
  if (!isRecord(payload) || !isRecord(payload.widget)) return null;
  const raw = payload.widget;

  const id = raw.id;
  if (typeof id !== "string" || !WIDGET_ID_PATTERN.test(id)) return null;

  const label = raw.label;
  if (
    typeof label !== "string" ||
    label.trim() === "" ||
    label.length > FLOATING_WIDGET_LABEL_MAX_LENGTH
  ) {
    return null;
  }

  if (!isFloatingWidgetHttpsUrl(raw.imageUrl)) return null;

  const animated = raw.animatedImageUrl ?? null;
  if (animated !== null && !isFloatingWidgetHttpsUrl(animated)) return null;

  if (!isFloatingWidgetMotion(raw.motion)) return null;

  const link = parseLink(raw.link);
  if (!link) return null;

  if (typeof raw.endsAt !== "string" || parseIsoInstantMs(raw.endsAt) === null) {
    return null;
  }

  return {
    appearance: normalizeFloatingWidgetAppearance(raw.appearance),
    id,
    label,
    imageUrl: raw.imageUrl,
    animatedImageUrl: animated,
    motion: raw.motion,
    link,
    endsAt: raw.endsAt,
  };
}

export async function fetchFloatingWidget(
  baseUrl: string,
  fetchImpl: typeof fetch = fetch,
  regionCode?: string | null,
): Promise<FloatingWidget | null> {
  const origin = baseUrl.trim().replace(/\/+$/, "");
  if (!origin) return null;

  try {
    const path = appendWithdrawMarketCountryQueryParam(
      FLOATING_WIDGET_PATH,
      regionCode,
    );
    const response = await fetchImpl(`${origin}${path}`, {
      method: "GET",
      headers: { Accept: "application/json" },
    });
    if (!response.ok) return null;
    return parseFloatingWidgetResponse(await response.json());
  } catch {
    // Offline, DNS failure, TLS error, non-JSON body: no widget.
    return null;
  }
}
