import { useMemo } from "react";

import { useCustomerAccountResource } from "@mobile/account/customerAccountResource";
import { getFixtureBrandDirectoryResults, resolveCategoryDirectoryCards } from "@mobile/account/directoryCatalogResource";
import { useDirectoryOfferBrowse } from "@mobile/account/useDirectoryOfferBrowse";
import type { OfferListResponse } from "@mobile/api/catalogTypes";
import { useGuideTopBrands } from "@mobile/design/guide/GuideShops";
import { webCategoryDirectory } from "@mobile/design/webDesignParity";
import { useCatalogCountry } from "@mobile/i18n/useCatalogCountry";
import { categoryGuideRows } from "@mobile/screens/guide/categories/categoriesGuideModel";
import type { ShopsGuideStore } from "@mobile/screens/guide/shops/ShopsGuide";
import { brandHref } from "@mobile/screens/home/homeHelpers";

import { SearchGuide, type SearchGuideProps } from "./SearchGuide";
import { searchCategoryGrid } from "./searchGuideModel";

const POPULAR_TILES = 6;

/**
 * The new search page's own data, loaded only while it is up: the category grid
 * (today's categories, counted against the same shop list as the Categories
 * page) and Home's popular brands for the nothing-found tiles.
 */
export function SearchGuideData(props: Omit<SearchGuideProps, "categories" | "popular">) {
  const region = useCatalogCountry();
  const categoryResource = useCustomerAccountResource({ fixtureData: webCategoryDirectory.cards, resourceId: "categoryList" });
  const catalogResource = useCustomerAccountResource<OfferListResponse, OfferListResponse>({
    fixtureData: { data: [], limit: 80, page: 1, total: 0, totalPages: 0 },
    resourceId: "brandCatalog",
  });
  const liveShops = catalogResource.source === "backend";
  const directoryBrowse = useDirectoryOfferBrowse(liveShops);
  const topBrands = useGuideTopBrands(POPULAR_TILES);

  const categories = useMemo(() => {
    const cards = resolveCategoryDirectoryCards(categoryResource.source, categoryResource.data, webCategoryDirectory.cards);
    const stores = liveShops ? (directoryBrowse.stores ?? []) : getFixtureBrandDirectoryResults({ regionCode: region });
    return searchCategoryGrid(categoryGuideRows(cards, stores));
  }, [categoryResource.source, categoryResource.data, directoryBrowse.stores, liveShops, region]);

  const popular = useMemo<ShopsGuideStore[]>(
    () =>
      topBrands.map((brand) => ({
        brand: brand.brand,
        cashback: brand.cashback,
        href: brand.href ?? brandHref(brand.brand),
        id: brand.id ?? brand.brand,
        label: brand.label,
        logoUri: brand.logoUri,
        showGrabCoupon: brand.showGrabCoupon,
        tint: brand.tint,
      })),
    [topBrands],
  );

  return <SearchGuide {...props} categories={categories} popular={popular} />;
}
