import { reportMaintenancePauseFromResponse } from "@mobile/maintenance/maintenanceWrites";
import type { ProductTypeCashbackRow } from "@mobile/api/offerCashbackFormat";
import type { GoLinkOfferLike } from "@mobile/features/golinkResolve";

import { getSharedMobileApiClient } from "./sharedClient";

export type GoLinkProductPreview = {
  title: string | null;
  imageUrl: string | null;
  description: string | null;
  price: string | null;
  /**
   * #1410 — where the pasted link finally lands, from the server's redirect
   * walk. A pasted short link (`s.shopee.co.th/3LPkLZg1iP`) carries no product
   * identity, so the mint needs this to target the product rather than the
   * store root. Null whenever the walk did not complete; callers fall back to
   * the pasted URL.
   */
  resolvedUrl: string | null;
};

const EMPTY_PREVIEW: GoLinkProductPreview = {
  title: null,
  imageUrl: null,
  description: null,
  price: null,
  resolvedUrl: null,
};

/**
 * #2587 — founder decision 2026-10-03: POST /golink/preview requires sign-in
 * once the API flag GOLINK_PREVIEW_REQUIRE_SIGNIN is on. Production callers
 * omit `fetchImpl`, so the request goes through the shared authenticated
 * client: the member's session token, one refresh retry on a 401, and the same
 * session handling as every other member API (an unrecoverable 401 clears the
 * stored member session). A bare fetch would carry no Authorization header and
 * every member paste would quietly degrade. `fetchImpl` stays as the unit-test
 * seam only.
 *
 * Shared client: resolves to the JSON body, or null when there is no session
 * store; throws ApiError on a non-2xx answer and on transport failure.
 * `fetchImpl` seam: resolves to null on a non-2xx answer and throws on
 * transport failure. Both callers catch and degrade.
 */
async function postGoLinkPreview(
  apiUrl: string,
  body: Record<string, unknown>,
  fetchImpl: typeof fetch | undefined,
): Promise<unknown> {
  if (fetchImpl) {
    const baseUrl = apiUrl.replace(/\/+$/, "");
    const response = await fetchImpl(`${baseUrl}/golink/preview`, {
      body: JSON.stringify(body),
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      method: "POST",
    });
    reportMaintenancePauseFromResponse(response);
    if (!response.ok) {
      return null;
    }
    return response.json().catch(() => null);
  }
  const client = await getSharedMobileApiClient(apiUrl);
  if (!client) {
    return null;
  }
  return client.post<unknown>("/golink/preview", body);
}

/**
 * Fetches Open Graph product fields for a pasted marketplace URL.
 * Degrades to empty fields on any failure — merchant card remains the fallback.
 */
export async function fetchGoLinkPreview({
  apiUrl,
  fetchImpl,
  url,
}: {
  apiUrl: string;
  fetchImpl?: typeof fetch;
  url: string;
}): Promise<GoLinkProductPreview> {
  const trimmed = url.trim();
  if (!trimmed) {
    return EMPTY_PREVIEW;
  }

  try {
    const payload = (await postGoLinkPreview(
      apiUrl,
      { url: trimmed },
      fetchImpl,
    )) as Partial<GoLinkProductPreview> | null;
    if (!payload || typeof payload !== "object") {
      return EMPTY_PREVIEW;
    }

    return {
      title: typeof payload.title === "string" ? payload.title : null,
      imageUrl: typeof payload.imageUrl === "string" ? payload.imageUrl : null,
      description: typeof payload.description === "string" ? payload.description : null,
      price: typeof payload.price === "string" ? payload.price : null,
      resolvedUrl:
        typeof payload.resolvedUrl === "string" ? payload.resolvedUrl : null,
    };
  } catch {
    return EMPTY_PREVIEW;
  }
}

export function hasGoLinkProductPreview(preview: GoLinkProductPreview | null): boolean {
  if (!preview) {
    return false;
  }
  return Boolean(preview.title || preview.imageUrl || preview.price);
}

// ── #2587 slice 1 — the server's brand/offer decision ──────────────────────

/** Mirrors the API's `GOLINK_DECISION_STATUSES`. */
export type GoLinkServerDecisionStatus =
  | "matched"
  | "unmatched"
  | "product_not_covered"
  | "coverage_check_failed"
  | "link_unresolved"
  | "invalid_url";

/** Mirrors the API's `GOLINK_DECISION_REASONS`. */
export type GoLinkServerDecisionReason =
  | "merchant_domain_match"
  | "catalog_match"
  | "xtra_shop_match"
  | "no_brand_token"
  | "no_catalog_match"
  | "no_xtra_coverage"
  | "xtra_lookup_failed"
  | "short_link_unresolved"
  | "shopee_food_not_supported"
  | "invalid_url";

const SERVER_DECISION_STATUSES: ReadonlySet<string> = new Set<GoLinkServerDecisionStatus>([
  "matched",
  "unmatched",
  "product_not_covered",
  "coverage_check_failed",
  "link_unresolved",
  "invalid_url",
]);

const SERVER_DECISION_REASONS: ReadonlySet<string> = new Set<GoLinkServerDecisionReason>([
  "merchant_domain_match",
  "catalog_match",
  "xtra_shop_match",
  "no_brand_token",
  "no_catalog_match",
  "no_xtra_coverage",
  "xtra_lookup_failed",
  "short_link_unresolved",
  "shopee_food_not_supported",
  "invalid_url",
]);

const OFFER_SOURCES: ReadonlySet<string> = new Set([
  "involve",
  "optimise",
  "manual",
  "accesstrade",
  "impact",
]);

export type GoLinkServerDecision = {
  status: GoLinkServerDecisionStatus;
  reason: GoLinkServerDecisionReason;
  brandToken: string | null;
  wasShortLink: boolean;
  /** Non-null exactly when `status` is `matched`. */
  offer: GoLinkOfferLike | null;
};

export type GoLinkServerResolution = {
  preview: GoLinkProductPreview;
  decision: GoLinkServerDecision;
};

function stringField(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

function numberField(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/**
 * #3129 — the product-type fields the shop page's rate rule reads
 * (`ProductTypeCashbackRow`): percent rows and fixed amounts.
 */
const PRODUCT_TYPE_RATE_FIELDS = [
  "name",
  "commission_info",
  "minimum",
  "pay_in",
  "is_tagline",
  "amount",
  "currency",
] as const;

/** Product-type rows with only those fields, as plain values; none → undefined. */
function parseServerProductTypes(value: unknown): ProductTypeCashbackRow[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const rows: ProductTypeCashbackRow[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== "object") continue;
    const raw = entry as Record<string, unknown>;
    const row: Record<string, string | number | boolean> = {};
    for (const field of PRODUCT_TYPE_RATE_FIELDS) {
      const fieldValue = raw[field];
      if (
        typeof fieldValue === "string" ||
        typeof fieldValue === "boolean" ||
        (typeof fieldValue === "number" && Number.isFinite(fieldValue))
      ) {
        row[field] = fieldValue;
      }
    }
    if (Object.keys(row).length > 0) rows.push(row);
  }
  return rows.length > 0 ? rows : undefined;
}

/** Validates the offer from JSON; anything untyped is dropped, never trusted. */
function parseServerOffer(value: unknown): GoLinkOfferLike | null {
  if (!value || typeof value !== "object") {
    return null;
  }
  const raw = value as Record<string, unknown>;
  const source = stringField(raw.source);
  return {
    _id: stringField(raw._id),
    offer_id: numberField(raw.offer_id),
    merchant_id: numberField(raw.merchant_id),
    offer_name: stringField(raw.offer_name),
    offer_name_display: stringField(raw.offer_name_display),
    lookup_value: stringField(raw.lookup_value),
    commission_store: numberField(raw.commission_store) ?? stringField(raw.commission_store),
    product_type: parseServerProductTypes(raw.product_type),
    logo: stringField(raw.logo),
    logo_circle: stringField(raw.logo_circle),
    logo_mobile: stringField(raw.logo_mobile),
    logo_desktop: stringField(raw.logo_desktop),
    source:
      source && OFFER_SOURCES.has(source) ? (source as GoLinkOfferLike["source"]) : undefined,
    isXtra: raw.isXtra === true,
    xtraShopId: numberField(raw.xtraShopId),
  };
}

/**
 * Parses `decision` from a `resolve: true` preview response. Null for anything
 * that is not a complete, self-consistent decision — the caller then falls back
 * to the client resolver rather than rendering a half-understood answer.
 */
export function parseGoLinkServerDecision(value: unknown): GoLinkServerDecision | null {
  if (!value || typeof value !== "object") {
    return null;
  }
  const raw = value as Record<string, unknown>;
  if (
    typeof raw.status !== "string" ||
    !SERVER_DECISION_STATUSES.has(raw.status) ||
    typeof raw.reason !== "string" ||
    !SERVER_DECISION_REASONS.has(raw.reason)
  ) {
    return null;
  }
  const status = raw.status as GoLinkServerDecisionStatus;
  const offer = parseServerOffer(raw.offer);
  // `matched` without an offer, or an offer on any other status, is not a
  // decision this client knows how to render.
  if ((status === "matched") !== (offer !== null)) {
    return null;
  }
  return {
    status,
    reason: raw.reason as GoLinkServerDecisionReason,
    brandToken: stringField(raw.brand_token) ?? null,
    wasShortLink: raw.was_short_link === true,
    offer,
  };
}

/**
 * One request for both the preview and the server's decision. Resolves to null
 * on ANY failure — transport, non-2xx (including the 400 an API that predates
 * `resolve` answers, and the 401 a signed-out request gets while
 * GOLINK_PREVIEW_REQUIRE_SIGNIN is on, #2587), a
 * missing `decision` (the server's own resolver failed), or a malformed one —
 * so the caller keeps the client resolver as the fallback.
 */
export async function fetchGoLinkServerResolution({
  apiUrl,
  country,
  fetchImpl,
  url,
}: {
  apiUrl: string;
  country?: string | null;
  fetchImpl?: typeof fetch;
  url: string;
}): Promise<GoLinkServerResolution | null> {
  const trimmed = url.trim();
  if (!trimmed) {
    return null;
  }
  const market = country?.trim().toUpperCase();
  try {
    const payload = (await postGoLinkPreview(
      apiUrl,
      {
        url: trimmed,
        resolve: true,
        ...(market && /^[A-Z]{2}$/.test(market) ? { country: market } : {}),
      },
      fetchImpl,
    )) as (Partial<GoLinkProductPreview> & { decision?: unknown }) | null;
    if (!payload || typeof payload !== "object") {
      return null;
    }
    const decision = parseGoLinkServerDecision(payload.decision);
    if (!decision) {
      return null;
    }
    return {
      preview: {
        title: typeof payload.title === "string" ? payload.title : null,
        imageUrl: typeof payload.imageUrl === "string" ? payload.imageUrl : null,
        description: typeof payload.description === "string" ? payload.description : null,
        price: typeof payload.price === "string" ? payload.price : null,
        resolvedUrl: typeof payload.resolvedUrl === "string" ? payload.resolvedUrl : null,
      },
      decision,
    };
  } catch {
    return null;
  }
}
