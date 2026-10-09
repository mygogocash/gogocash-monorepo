import { useRouter } from "expo-router";
import { useMemo } from "react";
import { Image, Pressable, ScrollView, View, type GestureResponderEvent } from "react-native";

import { useCustomerAccountResource } from "@mobile/account/customerAccountResource";
import { useFavoriteBrands } from "@mobile/account/FavoriteBrandsProvider";
import { resolveFavoriteOfferId } from "@mobile/account/resolveFavoriteOfferId";
import { resolveTopBrands, type TopBrandCard } from "@mobile/account/topBrandResource";
import { getMobileEnv } from "@mobile/config/env";
import { webTopBrandCards } from "@mobile/design/webDesignParity";
import { useCatalogCountry } from "@mobile/i18n/useCatalogCountry";
import { useCopy } from "@mobile/i18n/useCopy";
import { brandHref } from "@mobile/screens/home/homeHelpers";
import { Heart } from "@mobile/theme/icons";

import { GText } from "./GuideText";
import { GUIDE, GUIDE_ROUND } from "./guideTokens";

/** The shops the app recommends (same list as Home's top brands), first `limit`. */
export function useGuideTopBrands(limit: number): TopBrandCard[] {
  const region = useCatalogCountry();
  const resource = useCustomerAccountResource<readonly TopBrandCard[], unknown>({ fixtureData: webTopBrandCards, resourceId: "topBrand" });
  const apiBaseUrl = useMemo(() => getMobileEnv().apiUrl, []);
  return resolveTopBrands(resource.source, resource.data, webTopBrandCards, null, region, apiBaseUrl, "mobile").slice(0, limit);
}

/** Heart (pick 7): one look everywhere — 32 white circle, 16 heart; saved = filled; touch area 44. */
export function GuideHeart({ brand }: { brand: TopBrandCard }) {
  const tc = useCopy();
  const { isFavorite, toggleFavorite } = useFavoriteBrands();
  const id = resolveFavoriteOfferId({ brand: brand.brand, href: brand.href ?? brandHref(brand.brand), id: brand.id });
  const saved = isFavorite(id);
  return (
    <Pressable
      accessibilityLabel={saved ? tc("Remove from favorites") : tc("Add to favorites")}
      accessibilityRole="button"
      accessibilityState={{ selected: saved }}
      hitSlop={6}
      onPress={(event: GestureResponderEvent) => {
        event.stopPropagation?.();
        event.preventDefault?.();
        toggleFavorite(id, { sourceSection: "guide" });
      }}
      style={{
        alignItems: "center",
        backgroundColor: "rgba(255, 255, 255, 0.92)",
        borderRadius: GUIDE_ROUND,
        bottom: 6,
        height: 32,
        justifyContent: "center",
        position: "absolute",
        right: 6,
        width: 32,
      }}
    >
      <Heart color={GUIDE.green} size={16} weight={saved ? "fill" : "regular"} />
    </Pressable>
  );
}

/** Logo tile (guide 5): 96 square logo, 16 corners, heart; name 12 Ink 2, "สูงสุด x%" 14 Bold Green text. */
export function GuideLogoTile({ brand }: { brand: TopBrandCard }) {
  const tc = useCopy();
  const router = useRouter();
  return (
    <Pressable
      accessibilityLabel={brand.brand}
      accessibilityRole="link"
      onPress={() => router.push((brand.href ?? brandHref(brand.brand)) as never)}
      style={{ flexShrink: 0, width: 96 }}
    >
      <View>
        <Image accessibilityIgnoresInvertColors source={{ uri: brand.logoUri }} style={{ backgroundColor: GUIDE.surface, borderRadius: 16, height: 96, width: 96 }} />
        <GuideHeart brand={brand} />
      </View>
      <GText color={GUIDE.ink2} numberOfLines={1} size={12} style={{ marginTop: 8 }}>
        {brand.brand}
      </GText>
      <GText bold color={GUIDE.greenText} size={14}>
        {tc("Up to {rate}", { rate: brand.cashback })}
      </GText>
    </Pressable>
  );
}

/** A sideways row of logo tiles that runs off the right edge (12 apart). */
export function GuideLogoRow({ brands }: { brands: readonly TopBrandCard[] }) {
  return (
    <ScrollView contentContainerStyle={{ gap: 12, paddingRight: 16 }} horizontal showsHorizontalScrollIndicator={false} style={{ marginRight: -16 }}>
      {brands.map((brand) => (
        <GuideLogoTile brand={brand} key={brand.id ?? brand.brand} />
      ))}
    </ScrollView>
  );
}
