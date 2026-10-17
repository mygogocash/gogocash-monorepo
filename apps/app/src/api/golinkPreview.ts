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

/**
 * Mirrors the API's `GOLINK_DECISION_REASONS` (gogocash-v2 #2587 slice 2). Type
 * only: the design mix's GoLink sheet names it, and production's client-side
 * resolution never produces one.
 */
export type GoLinkServerDecisionReason =
  | "merchant_domain_match"
  | "catalog_match"
  | "xtra_shop_match"
  | "no_brand_token"
  | "no_catalog_match"
  | "no_xtra_coverage"
  | "xtra_lookup_failed"
  | "short_link_unresolved"
  | "invalid_url";

const EMPTY_PREVIEW: GoLinkProductPreview = {
  title: null,
  imageUrl: null,
  description: null,
  price: null,
  resolvedUrl: null,
};

/**
 * Fetches Open Graph product fields for a pasted marketplace URL.
 * Degrades to empty fields on any failure — merchant card remains the fallback.
 */
export async function fetchGoLinkPreview({
  apiUrl,
  fetchImpl = fetch,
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
    const baseUrl = apiUrl.replace(/\/+$/, "");
    const response = await fetchImpl(`${baseUrl}/golink/preview`, {
      body: JSON.stringify({ url: trimmed }),
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      method: "POST",
    });

    if (!response.ok) {
      return EMPTY_PREVIEW;
    }

    const payload = (await response.json().catch(() => null)) as
      | Partial<GoLinkProductPreview>
      | null;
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
