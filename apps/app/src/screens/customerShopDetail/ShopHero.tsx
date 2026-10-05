import { Image as ExpoImage } from "expo-image";
import { useEffect, useState } from "react";
import { Image, StyleSheet, View } from "react-native";

import { useFavoriteBrands } from "@mobile/account/FavoriteBrandsProvider";
import { useAuthGuardSession } from "@mobile/auth/useAuthGuardSession";
import { MotionPressable } from "@mobile/components/MotionPressable";
import { useCopy } from "@mobile/i18n/useCopy";
import { Text } from "@mobile/theme/AppText";
import { ChevronLeft as ChevronLeftIcon, Heart as HeartIcon } from "@mobile/theme/icons";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { TAP_TARGET_HIT_SLOP } from "@mobile/theme/tapTarget";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";

import { shopBannerAssets, type ShopDetail } from "./shopDetailModel";
import { createShopDetailScreenStyles } from "./shopDetailStyles";

export function ShopHero({
  isDesktop,
  onBack,
  onShopNow,
  shop,
  wideSummaryCard,
}: {
  isDesktop: boolean;
  /** Back to the previous page; Home when there is no history. */
  onBack: () => void;
  onShopNow: () => void;
  shop: ShopDetail;
  /** Tablet and up: the card takes its desktop sizing. */
  wideSummaryCard: boolean;
}) {
  const styles = useThemedStyles(createShopDetailScreenStyles);
  const { colors } = useTheme();
  const tc = useCopy();
  const [bannerFailed, setBannerFailed] = useState(false);
  useEffect(() => {
    setBannerFailed(false);
  }, [shop.bannerUri]);
  const showBannerPhoto = Boolean(shop.bannerUri) && !bannerFailed;
  // #2840 — a live shop with no (or a broken) cover keeps the neutral grey
  // frame; the demo cover art belongs to the design-parity fixture only.
  const fixtureBanner = shop.bannerAsset
    ? shopBannerAssets[shop.bannerAsset]
    : undefined;

  return (
    <View style={[styles.heroWrap, isDesktop ? null : styles.heroWrapMobile]}>
      <View style={styles.heroBanner}>
        {showBannerPhoto && shop.bannerUri ? (
          <ExpoImage
            accessibilityLabel={`${shop.brand} promotion banner`}
            cachePolicy="memory-disk"
            contentFit="cover"
            onError={() => setBannerFailed(true)}
            recyclingKey={shop.bannerUri}
            source={{ uri: shop.bannerUri }}
            style={styles.heroImage}
          />
        ) : fixtureBanner ? (
          <Image
            accessibilityLabel={`${shop.brand} promotion banner`}
            alt={`${shop.brand} promotion banner`}
            resizeMode="cover"
            source={fixtureBanner}
            style={styles.heroImage}
          />
        ) : (
          <View
            importantForAccessibility="no-hide-descendants"
            style={styles.heroImage}
            testID="shop-detail-hero-placeholder"
          />
        )}
        {/* Owner, 2026-10-03: a back button top-left on the cover. This
            supersedes #1090, which had removed it and left the OS gesture and
            the bottom nav as the only exits. Desktop keeps browser back and
            its header. */}
        {!isDesktop ? (
          <MotionPressable
            accessibilityLabel={tc("Back")}
            accessibilityRole="button"
            hitSlop={TAP_TARGET_HIT_SLOP}
            onPress={onBack}
            pressScale={0.96}
            style={styles.heroBackButton}
            testID="shop-detail-back"
          >
            <ChevronLeftIcon color={colors.ink} size={22} />
          </MotionPressable>
        ) : null}
      </View>
      <ShopHeroSummaryCard
        onShopNow={onShopNow}
        shop={shop}
        wideSummaryCard={wideSummaryCard}
      />
    </View>
  );
}

function ShopHeroSummaryCard({
  onShopNow,
  shop,
  wideSummaryCard,
}: {
  onShopNow: () => void;
  shop: ShopDetail;
  /** Tablet and up: desktop sizing for the card, its name and its button. */
  wideSummaryCard: boolean;
}) {
  const styles = useThemedStyles(createShopDetailScreenStyles);
  const { colors } = useTheme();
  const tc = useCopy();
  const { isAuthed, ready: authReady } = useAuthGuardSession();
  const { isFavorite, toggleFavorite } = useFavoriteBrands();
  const favorited = isFavorite(shop.id);
  // #432 — Favorite is unavailable when logged out (hide, don't tease login).
  const showFavorite = authReady && isAuthed;
  const handleToggleFavorite = () => {
    if (!showFavorite) {
      return;
    }
    toggleFavorite(shop.id, { sourceSection: "shop_detail" });
  };
  // #427 — banner already represents the brand on this page; do not show the
  // 1:1 logo chip before the name (cards still use the square logo).
  const brandIdentity = (
    <View
      style={[
        styles.summaryTitleWrap,
        wideSummaryCard ? styles.summaryTitleWrapDesktop : null,
      ]}
    >
      <Text
        numberOfLines={wideSummaryCard ? 1 : 2}
        style={[
          styles.summaryTitle,
          wideSummaryCard ? null : styles.summaryTitleMobile,
        ]}
        testID="shop-detail-brand-name"
      >
        {shop.brand}
      </Text>
    </View>
  );
  const favoriteButton = (
    <MotionPressable
      accessibilityLabel={
        favorited
          ? `Remove from saved brands: ${shop.brand}`
          : `Save brand: ${shop.brand}`
      }
      accessibilityRole="button"
      accessibilityState={{ selected: favorited }}
      onPress={handleToggleFavorite}
      pressScale={0.96}
      style={StyleSheet.flatten([
        styles.favoriteButton,
        wideSummaryCard ? null : styles.favoriteButtonCompact,
      ])}
    >
      <HeartIcon
        color={favorited ? colors.primary : colors.primaryDark}
        fill={favorited ? colors.primary : undefined}
        size={20}
        strokeWidth={favorited ? 0 : 2}
      />
    </MotionPressable>
  );
  const shopNowButton = (
    <MotionPressable
      accessibilityLabel={`Shop now at ${shop.brand}`}
      accessibilityRole="button"
      onPress={onShopNow}
      pressScale={0.98}
      style={StyleSheet.flatten([
        styles.shopNowButton,
        wideSummaryCard
          ? styles.shopNowButtonDesktop
          : styles.shopNowButtonCompact,
      ])}
    >
      <Text
        style={[
          styles.shopNowText,
          wideSummaryCard ? null : styles.shopNowTextCompact,
        ]}
      >
        {tc(shop.shopNowLabel)}
      </Text>
    </MotionPressable>
  );

  // Mobile is ONE row — logo → name (flex) → heart → Shop Now. The previous
  // stacked layout (identity row above a right-aligned actions row) left a
  // dead zone bottom-left for short brand names (design feedback 2026-07-10).
  return (
    <View
      style={[
        styles.summaryCard,
        wideSummaryCard ? styles.summaryCardDesktop : styles.summaryCardMobile,
      ]}
    >
      {wideSummaryCard ? (
        <>
          {brandIdentity}
          {showFavorite ? favoriteButton : null}
          {shopNowButton}
        </>
      ) : (
        <View style={styles.summaryMobileRow}>
          {brandIdentity}
          {showFavorite ? favoriteButton : null}
          {shopNowButton}
        </View>
      )}
    </View>
  );
}
