import { useQuery } from "@tanstack/react-query";

import type { AffiliateNetworkSource } from "@mobile/api/affiliateDeeplink";
import {
  parseProgrammeShopLinks,
  programmeShopLinksPath,
  type ProgrammeShopLink,
} from "@mobile/api/programmeShopLinksModel";
import { getSharedMobileApiClient } from "@mobile/api/sharedClient";
import { getMobileEnv } from "@mobile/config/env";
import { PUBLIC_CATALOG_QUERY_STALE_TIME_MS } from "@mobile/query/queryDefaults";

const NO_SHOP_LINKS: readonly ProgrammeShopLink[] = [];

/** The API answers 400 for anything but a positive whole id. */
function isPartnerId(value: number | undefined): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

/**
 * #2835 (D15): a live programme's shop links, or none. Read only when the
 * caller enables it and both partner ids are positive whole numbers. A failed
 * or odd answer is no shops and is not retried, so the page shows exactly what
 * it showed before: an API without the route, or with
 * SHOP_LINKS_MEMBER_ENABLED off, lists none.
 */
export function useProgrammeShopLinks({
  enabled,
  merchantId,
  offerId,
  source,
}: {
  enabled: boolean;
  merchantId: number | undefined;
  offerId: number | undefined;
  source: AffiliateNetworkSource;
}): readonly ProgrammeShopLink[] {
  const apiUrl = getMobileEnv().apiUrl;
  const identity =
    enabled && isPartnerId(offerId) && isPartnerId(merchantId)
      ? { merchantId, offerId, source }
      : null;
  const query = useQuery({
    enabled: identity !== null,
    queryFn: async (): Promise<ProgrammeShopLink[]> => {
      if (!identity) return [];
      try {
        const client = await getSharedMobileApiClient(apiUrl);
        if (!client) return [];
        const body = await client.get<unknown>(programmeShopLinksPath(identity));
        return parseProgrammeShopLinks(body);
      } catch {
        return [];
      }
    },
    queryKey: [
      "programmeShopLinks",
      apiUrl,
      source,
      offerId ?? null,
      merchantId ?? null,
    ],
    retry: false,
    staleTime: PUBLIC_CATALOG_QUERY_STALE_TIME_MS,
  });
  return identity ? (query.data ?? NO_SHOP_LINKS) : NO_SHOP_LINKS;
}
