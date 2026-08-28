import { mapOffersToCatalogBrands } from "@mobile/api/catalogMapper";
import { isOfferListResponse } from "@mobile/api/catalogTypes";
import { getSharedMobileApiClient } from "@mobile/api/sharedClient";
import { mapCatalogBrandsToDirectoryStores } from "@mobile/account/directoryCatalogResource";
import { buildOfferSearchPath } from "@mobile/account/searchResource";
import { filterCatalogItemsByRegion } from "@mobile/i18n/regionCatalogFilter";
import type { RegionCode } from "@mobile/i18n/regionTypes";

import {
  directoryStoreToCatalogShop,
  type CatalogSearchPort,
} from "./catalog";

export function createOfferCatalogSearchPort(args: {
  apiUrl: string;
  regionCode: RegionCode;
}): CatalogSearchPort {
  return {
    async search(query) {
      const client = await getSharedMobileApiClient(args.apiUrl);
      if (!client) return [];
      const data = await client.get(
        buildOfferSearchPath({
          category: query.category,
          limit: 80,
          page: 1,
          query: query.query ?? "",
          regionCode: args.regionCode,
        }),
      );
      if (!isOfferListResponse(data)) return [];
      return mapCatalogBrandsToDirectoryStores(
        filterCatalogItemsByRegion(
          mapOffersToCatalogBrands(data),
          args.regionCode,
        ),
      ).map(directoryStoreToCatalogShop);
    },
  };
}
