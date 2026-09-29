import { useMemo } from "react";
import { ScrollView, View } from "react-native";

import { useCustomerAccountResource } from "@mobile/account/customerAccountResource";
import {
  getFixtureShopDirectoryResults,
  resolveLiveDirectoryStores,
} from "@mobile/account/directoryCatalogResource";
import {
  mapExploreDealsToDirectoryStores,
  type ExploreDealsPayload,
} from "@mobile/account/exploreDealsResource";
import {
  mapExploreShopsToDirectoryStores,
  type ExploreShopsPayload,
} from "@mobile/account/exploreShopsResource";
import type { OfferListResponse } from "@mobile/api/catalogTypes";
import { useAuthGuardSession } from "@mobile/auth/useAuthGuardSession";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { BrandCard } from "@mobile/components/BrandCard";
import { getScaledCompactBrandCardMetrics } from "@mobile/design/webDesignParity";
import { useCatalogCountry } from "@mobile/i18n/useCatalogCountry";
import { useCopy } from "@mobile/i18n/useCopy";
import type { BrandDirectoryStore } from "@mobile/screens/discovery/discoveryTypes";
import { ShopV2RelatedBrands } from "@mobile/screens/v2/shop/ShopV2RelatedBrands";
import { Text } from "@mobile/theme/AppText";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";

import { createShopDetailScreenStyles } from "./shopDetailStyles";

// Rail cards are the fixed-size compact BrandCard (144pt — the same card the
// home carousels scroll), so the related rail inherits tile retry + corners.
const FIXED_RELATED_CARD_WIDTH = 144;
const relatedCardMetrics = getScaledCompactBrandCardMetrics(
  FIXED_RELATED_CARD_WIDTH,
);

// #503 — the brand-detail suggestion rail differs by brand type: a single brand
// suggests similar brands ("Explore more brands"); a platform/marketplace brand
// (Shopee/Lazada/TikTok Shop) suggests its own shops ("Explore more Shops").
export function ShopExploreRelated({
  excludeShopId,
  isPlatform,
  platformOfferId,
  variant = "legacy",
}: {
  excludeShopId: string;
  isPlatform: boolean;
  platformOfferId: string;
  /** "v2" hands the same rows to the v2 kit renderer; the feeds stay here. */
  variant?: "legacy" | "v2";
}) {
  const styles = useThemedStyles(createShopDetailScreenStyles);
  const tc = useCopy();
  const region = useCatalogCountry();
  const { isAuthed, ready: authReady } = useAuthGuardSession();
  const showFavoriteHeart = authReady && isAuthed;
  const session = useMobileSessionSnapshot();
  // #711 REQ-ATTR-2 — orphan Xtra shops in this rail exit with per-user aff_sub.
  const sessionUserId =
    typeof session?._id === "string" ? session._id : undefined;
  const catalogResource = useCustomerAccountResource<
    OfferListResponse,
    OfferListResponse
  >({
    fixtureData: { data: [], limit: 80, page: 1, total: 0, totalPages: 0 },
    resourceId: "brandCatalog",
  });
  // Only fetched for platform brands (enabled gate); a single brand never hits
  // /explore/shops?platformOfferId. On an empty/error feed this yields [].
  const platformShopsResource = useCustomerAccountResource<
    ExploreShopsPayload,
    ExploreShopsPayload
  >({
    enabled: isPlatform,
    fixtureData: { data: [] },
    merchantId: platformOfferId,
    resourceId: "brandPlatformShops",
  });
  // #503 — the platform's own voucher deals ("Explore more Deals"). Same enabled
  // gate as the shops rail; single brands never hit /explore/deals?platformOfferId.
  const platformDealsResource = useCustomerAccountResource<
    ExploreDealsPayload,
    ExploreDealsPayload
  >({
    enabled: isPlatform,
    fixtureData: { data: [] },
    merchantId: platformOfferId,
    resourceId: "brandPlatformDeals",
  });

  const relatedBrands = useMemo(() => {
    const stores =
      catalogResource.source === "backend"
        ? resolveLiveDirectoryStores(
            catalogResource.source,
            catalogResource.data,
            [],
            region,
          )
        : getFixtureShopDirectoryResults({ regionCode: region });

    return stores.filter((store) => store.id !== excludeShopId).slice(0, 6);
  }, [catalogResource.data, catalogResource.source, excludeShopId, region]);

  const platformShops = useMemo(() => {
    if (!isPlatform) return [] as BrandDirectoryStore[];
    return mapExploreShopsToDirectoryStores(
      platformShopsResource.source === "backend"
        ? platformShopsResource.data
        : null,
      sessionUserId,
    )
      .filter((store) => store.id !== excludeShopId)
      .slice(0, 6);
  }, [
    isPlatform,
    platformShopsResource.data,
    platformShopsResource.source,
    excludeShopId,
    sessionUserId,
  ]);

  const platformDeals = useMemo(() => {
    if (!isPlatform) return [] as BrandDirectoryStore[];
    return mapExploreDealsToDirectoryStores(
      platformDealsResource.source === "backend"
        ? platformDealsResource.data
        : null,
    ).slice(0, 6);
  }, [isPlatform, platformDealsResource.data, platformDealsResource.source]);

  if (variant === "v2") {
    return (
      <ShopV2RelatedBrands
        isPlatform={isPlatform}
        platformDeals={platformDeals}
        platformShops={platformShops}
        relatedBrands={relatedBrands}
      />
    );
  }

  const renderRail = (
    title: string,
    stores: BrandDirectoryStore[],
    useStoreHref: boolean,
    cashbackCaption?: string,
  ) => {
    if (stores.length === 0) return null;
    return (
      <View style={styles.relatedSection}>
        <Text style={styles.sectionTitle}>{title}</Text>
        <ScrollView
          contentContainerStyle={styles.relatedRow}
          horizontal
          showsHorizontalScrollIndicator={false}
        >
          {stores.map((store) => (
            <BrandCard
              brand={store.brand}
              brandDetailSourceSection="explore"
              cardHeight={relatedCardMetrics.cardHeight}
              cardWidth={FIXED_RELATED_CARD_WIDTH}
              cashback={store.cashback}
              cashbackCaption={cashbackCaption}
              href={useStoreHref ? store.href : `/shop/${store.id}`}
              id={store.id}
              key={store.id}
              logoUri={store.logoUri}
              showFavoriteHeart={showFavoriteHeart}
              size="S"
              tint={store.tint}
            />
          ))}
        </ScrollView>
      </View>
    );
  };

  if (isPlatform) {
    return (
      <>
        {renderRail(tc("Explore more Shops"), platformShops, true)}
        {renderRail(tc("Explore more Deals"), platformDeals, true, "Voucher")}
      </>
    );
  }
  return renderRail(tc("Explore more brands"), relatedBrands, false);
}
