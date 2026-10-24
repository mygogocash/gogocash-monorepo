import { useRouter } from "expo-router";
import { useEffect, useMemo, useRef } from "react";
import { Image, ScrollView, StyleSheet, View, type GestureResponderEvent } from "react-native";

import { MotionPressable } from "@mobile/components/MotionPressable";
import { motion } from "@mobile/theme/motion";
import { useCustomerAccountResource, type CustomerAccountResourceStatus } from "@mobile/account/customerAccountResource";
import { useFavoriteBrands } from "@mobile/account/FavoriteBrandsProvider";
import { resolveFavoriteOfferId } from "@mobile/account/resolveFavoriteOfferId";
import type { SavedKind } from "@mobile/account/savedItemsResource";
import { resolveTopBrands, type TopBrandCard } from "@mobile/account/topBrandResource";
import { useSavedItems } from "@mobile/account/useSavedItems";
import { resolveListRate } from "@mobile/components/v2/shops/shopListV2Model";
import { getMobileEnv } from "@mobile/config/env";
import { webTopBrandCards } from "@mobile/design/webDesignParity";
import { useCatalogCountry } from "@mobile/i18n/useCatalogCountry";
import { useCopy } from "@mobile/i18n/useCopy";
import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import { playHaptic } from "@mobile/lib/hapticMoment";
import { brandHref } from "@mobile/screens/home/homeHelpers";
import { Heart } from "@mobile/theme/icons";

import { GuidePopIn } from "./GuideMotion";
import { guidePop } from "./guideSegmentedModel";
import { GText } from "./GuideText";

import { useGuideFavoriteToggle } from "./useGuideFavoriteToggle";
import { useGuide } from "./useGuide";

/**
 * The shops the app recommends (same list as Home's top brands), first `limit`,
 * with the resource's status: a live catalog maps "still loading" and "nothing
 * here" to the same empty list, and a page that must not show a stand-in for
 * either needs to tell them apart.
 */
export function useGuideTopBrandsResource(limit: number): { brands: TopBrandCard[]; status: CustomerAccountResourceStatus } {
  const region = useCatalogCountry();
  const resource = useCustomerAccountResource<readonly TopBrandCard[], unknown>({ fixtureData: webTopBrandCards, resourceId: "topBrand" });
  const apiBaseUrl = useMemo(() => getMobileEnv().apiUrl, []);
  const brands = resolveTopBrands(resource.source, resource.data, webTopBrandCards, null, region, apiBaseUrl, "mobile").slice(0, limit);
  return { brands, status: resource.status };
}

/** The shops the app recommends (same list as Home's top brands), first `limit`. */
export function useGuideTopBrands(limit: number): TopBrandCard[] {
  return useGuideTopBrandsResource(limit).brands;
}

/**
 * Heart (owner picked H2, 2026-10-10): a bare white heart, no circle, 20 at 8
 * from the logo's corner, with a soft shadow so it shows on any logo; saved =
 * the same white rim filled bright red. The touch area stays 44.
 */
export function GuideHeart({ brand }: { brand: TopBrandCard }) {
  const { isFavorite } = useFavoriteBrands();
  const toggle = useGuideFavoriteToggle();
  const id = resolveFavoriteOfferId({ brand: brand.brand, href: brand.href ?? brandHref(brand.brand), id: brand.id });
  return <GuideHeartButton onPress={() => toggle(id, "guide")} saved={isFavorite(id)} />;
}

/**
 * The same heart for an Xtra shop or a product (รายการโปรด, owner 2026-10-11): it saves
 * the shop or product itself, never its brand (useSavedItems).
 */
export function GuideSavedHeart({ kind, refId }: { kind: SavedKind; refId: string }) {
  const { isSaved, toggle } = useSavedItems(kind);
  return <GuideHeartButton onPress={() => toggle(refId)} saved={isSaved(refId)} />;
}

/**
 * A tap ticks (toggle). Saving pops the red fill on the good-news spring
 * (owner ask, 2026-10-18); un-saving is quiet, and a heart that loads saved
 * simply shows filled. `savedAtTap` is the heart as the tap found it, until
 * the change lands.
 */
function GuideHeartButton({ onPress, saved }: { onPress(): void; saved: boolean }) {
  const g = useGuide();
  const tc = useCopy();
  const reducedMotion = useReducedMotion();
  const savedAtTap = useRef<boolean | undefined>(undefined);
  const pop = guidePop({ now: saved, reducedMotion, was: savedAtTap.current });
  useEffect(() => {
    savedAtTap.current = undefined;
  }, [saved]);
  return (
    <MotionPressable
      hoverLift={false}
      accessibilityLabel={saved ? tc("Remove from favorites") : tc("Add to favorites")}
      accessibilityRole="button"
      accessibilityState={{ selected: saved }}
      onPress={(event: GestureResponderEvent) => {
        event.stopPropagation?.();
        event.preventDefault?.();
        savedAtTap.current = saved;
        playHaptic("toggle");
        onPress();
      }}
      style={heartStyles.touch}
    >
      <View style={heartStyles.heart}>
        {saved ? (
          <GuidePopIn from={0.4} pop={pop} spring="bouncy" style={heartStyles.layer} testID="guide-heart-pop">
            <Heart color={g.heart} size={20} testID="guide-heart-fill" weight="fill" />
          </GuidePopIn>
        ) : null}
        <View style={heartStyles.layer}>
          <Heart color={g.white} size={20} testID="guide-heart-rim" weight="bold" />
        </View>
      </View>
    </MotionPressable>
  );
}

const heartStyles = StyleSheet.create({
  // The heart's own outline casts the shadow (a box shadow would draw a square).
  heart: { filter: "drop-shadow(0px 1px 2px rgba(0, 0, 0, 0.45))", height: 20, width: 20 },
  layer: { left: 0, position: "absolute", top: 0 },
  // 44 square in the logo's corner; the heart sits at its bottom-right, 8 in.
  touch: { alignItems: "flex-end", bottom: 0, height: 44, justifyContent: "flex-end", padding: 8, position: "absolute", right: 0, width: 44 },
});

/** Logo tile (guide 5): 96 square logo, 16 corners, heart; name 12 Ink 2, "สูงสุด x%" 14 Bold Green text. */
export function GuideLogoTile({ brand }: { brand: TopBrandCard }) {
  const g = useGuide();
  const tc = useCopy();
  const router = useRouter();
  return (
    <MotionPressable
      hoverLift={false}
      pressScale={motion.scale.tilePress}
      accessibilityLabel={brand.brand}
      accessibilityRole="link"
      onPress={() => router.push((brand.href ?? brandHref(brand.brand)) as never)}
      style={{ flexShrink: 0, width: 96 }}
    >
      <View>
        <Image accessibilityIgnoresInvertColors source={{ uri: brand.logoUri }} style={{ backgroundColor: g.surface, borderRadius: 16, height: 96, width: 96 }} />
        <GuideHeart brand={brand} />
      </View>
      <GText color={g.ink2} numberOfLines={1} size={12} style={{ marginTop: 8 }}>
        {brand.brand}
      </GText>
      <GText bold color={g.greenText} size={14}>
        {/* #3129 — no member rate ('' from the API): "Earn cashback", no figure. */}
        {resolveListRate(brand.cashback) === null
          ? tc("Earn cashback")
          : tc("Up to {rate}", { rate: brand.cashback })}
      </GText>
    </MotionPressable>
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
