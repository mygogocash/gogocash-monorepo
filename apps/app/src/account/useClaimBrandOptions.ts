import type { MissingOrderBrandOption } from "@gogocash/contracts";
import { useQuery } from "@tanstack/react-query";

import { getSharedMobileApiClient } from "@mobile/api/sharedClient";
import { useMobileSessionHydrated } from "@mobile/auth/useMobileSessionHydrated";
import { getMobileEnv } from "@mobile/config/env";
import { resolveApiCountryParam } from "@mobile/i18n/regionCatalogFilter";
import { useCatalogCountry } from "@mobile/i18n/useCatalogCountry";

type ClaimBrandOptionsResponse = { data?: readonly MissingOrderBrandOption[] };

/**
 * #1093 — brand options for the Missing Conversions claim form.
 *
 * Deliberately NOT the directory browse resource this form used to borrow
 * (#1011). Browse is the customer storefront: it hides non-live brands and its
 * public branch has no sort, so its `limit=80` page 1 was an arbitrary slice —
 * which is how Shopee and Lazada went missing from the dropdown. `GET
 * /offer/claim-brands` returns every brand, live or not, in name order, so the
 * whole list is here and typing filters it locally with no round trip.
 */
/**
 * #1342 — order claim brand options live-first.
 *
 * Deliberately a SORT and never a filter. A missing-order claim is filed
 * against a PAST purchase, so a brand that has since gone dark is still
 * claimable — dropping those is the regression #1093 fixed when Shopee and
 * Lazada vanished from this form. The reported problem was delisted entries
 * sitting among live ones, which ordering solves at no cost to anyone's claim.
 *
 * `Array.prototype.sort` is stable, so each group keeps the API's name order.
 */
export function sortClaimBrandOptionsLiveFirst<T extends { live: boolean }>(
  options: readonly T[],
): T[] {
  return [...options].sort((a, b) => Number(b.live) - Number(a.live));
}

export function useClaimBrandOptions(enabled: boolean) {
  const env = getMobileEnv();
  const catalogCountry = useCatalogCountry();
  const sessionHydrated = useMobileSessionHydrated();
  const country = resolveApiCountryParam(catalogCountry);
  const canFetch = enabled && sessionHydrated;

  const optionsQuery = useQuery<readonly MissingOrderBrandOption[], Error>({
    enabled: canFetch,
    queryFn: async () => {
      const client = await getSharedMobileApiClient(env.apiUrl);
      if (!client) {
        throw new Error("No mobile session store is available.");
      }
      const path = country
        ? `/offer/claim-brands?country=${encodeURIComponent(country)}`
        : "/offer/claim-brands";
      const response = await client.get<ClaimBrandOptionsResponse>(path);
      return isClaimBrandOptionsResponse(response) ? response.data : [];
    },
    queryKey: ["claim-brand-options", env.apiUrl, country],
    retry: false,
  });

  const retry = () => {
    void optionsQuery.refetch();
  };

  if (!enabled) {
    return {
      brands: null as readonly MissingOrderBrandOption[] | null,
      error: null as Error | null,
      retry,
      status: "idle" as const,
    };
  }

  if (optionsQuery.isPending) {
    return {
      brands: null as readonly MissingOrderBrandOption[] | null,
      error: null as Error | null,
      retry,
      status: "loading" as const,
    };
  }

  if (optionsQuery.isError) {
    return {
      brands: [] as readonly MissingOrderBrandOption[],
      error: optionsQuery.error ?? new Error("Failed to load brands"),
      retry,
      status: "error" as const,
    };
  }

  return {
    brands: optionsQuery.data ?? [],
    error: null as Error | null,
    retry,
    status: "ready" as const,
  };
}

function isClaimBrandOptionsResponse(
  value: unknown,
): value is { data: readonly MissingOrderBrandOption[] } {
  if (typeof value !== "object" || value === null || !("data" in value)) {
    return false;
  }
  const { data } = value as { data: unknown };
  return (
    Array.isArray(data) &&
    data.every(
      (row) =>
        typeof row === "object" &&
        row !== null &&
        typeof (row as MissingOrderBrandOption).id === "string" &&
        typeof (row as MissingOrderBrandOption).brand === "string",
    )
  );
}
