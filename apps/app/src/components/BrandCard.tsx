import { memo } from "react";
import type { BrandDetailSourceSection } from "@gogocash/analytics-schema";
import { useFavoriteBrands } from "@mobile/account/FavoriteBrandsProvider";
import { resolveFavoriteOfferId } from "@mobile/account/resolveFavoriteOfferId";
import { Link } from "expo-router";
import {
  Pressable,
  StyleSheet,
  View,
  type GestureResponderEvent,
  type ImageSourcePropType,
} from "react-native";

import lazadaLogo from "../../assets/partner-lazada.png";
import sheinLogo from "../../assets/partner-shein.png";
import shopeeLogo from "../../assets/partner-shopee.png";
import type { TopBrandCard } from "@mobile/account/topBrandResource";
import { BrandDetailLink } from "@mobile/components/BrandDetailLink";
import { BrandLogoTile, brandInitials } from "@mobile/components/BrandLogoTile";
import {
  getScaledCompactBrandCardMetrics,
  getScaledLargeBrandCardMetrics,
  PHONE_CARD_SCALE,
} from "@mobile/components/brandCardMetrics";
import { MotionPressable } from "@mobile/components/MotionPressable";
import { resolveListRate } from "@mobile/components/v2/shops/shopListV2Model";
import { getTopBrandHref } from "@mobile/design/webDesignParity";
import { useCopy } from "@mobile/i18n/useCopy";
import { playHaptic } from "@mobile/lib/hapticMoment";
import { Heart as HeartIcon } from "@mobile/theme/icons";
import { Text } from "@mobile/theme/AppText";
import { pickThemed, type ThemeColors } from "@mobile/theme/colorPalettes";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { radii, shadows, spacing, typography } from "@mobile/theme/tokens";

const brandLogoAssets: Record<string, ImageSourcePropType> = {
  lazada: lazadaLogo,
  shein: sheinLogo,
  shopee: shopeeLogo,
};

export type CompactBrandCardContent = {
  readonly brand: string;
  readonly cashback: string;
  readonly href?: string;
  readonly logoAsset?: keyof typeof brandLogoAssets;
  readonly logoFallbackText?: string;
  readonly logoUri?: string;
  readonly tint: string;
};

export type BrandCardProps =
  // Coupon label + logo are optional: promo-section cards carry neither, and
  // the L branch already renders a tinted fallback tile / hides the chip.
  | (Omit<TopBrandCard, "cashback" | "label" | "logoUri" | "showGrabCoupon"> & {
      /**
       * The figure after "Cashback up to". `null` means the surface has no real
       * rate for this brand (a Flash Sale or feed item the server sent without
       * one): the caption row is left out instead of printing a blank or "0%".
       */
      readonly cashback: string | null;
      readonly size: "L";
      readonly cardHeight: number;
      readonly cardWidth: number;
      /**
       * Phones only: let type, heart and padding grow past the canonical card
       * width instead of freezing while the logo keeps growing. The surface owns
       * this decision because it also reserves the row height (see
       * PHONE_CARD_SCALE), and the two must agree.
       */
      readonly scaleWithWidth?: boolean;
      readonly label?: string;
      readonly logoUri?: string;
      readonly showGrabCoupon?: boolean;
      readonly expireInDays?: number | null;
      /** #3885 — Brand info "Platform brand" tag. */
      readonly isPlatform?: boolean;
      /** #3885 — Brand info "Top brand" tag. */
      readonly isTopBrand?: boolean;
      readonly accessibilityLabel?: string;
      readonly onPress?: () => void;
      readonly testID?: string;
      /** Emits brand_detail_opened when this card crosses into /shop/:offerId. */
      readonly brandDetailSourceSection?: BrandDetailSourceSection;
      /**
       * Surface analytics fired with that brand-detail navigation (the link still
       * navigates, unlike `onPress`). Needs `brandDetailSourceSection`.
       */
      readonly onOpenDetail?: () => void;
      /** Analytics source_section for favorite_added / favorite_removed. */
      readonly sourceSection?: string;
    })
  | (CompactBrandCardContent & {
      readonly size: "S";
      readonly cardHeight: number;
      readonly cardWidth: number;
      /**
       * Phones only: let type, heart and padding grow past the canonical card
       * width instead of freezing while the logo keeps growing. The surface owns
       * this decision because it also reserves the row height (see
       * PHONE_CARD_SCALE), and the two must agree.
       */
      readonly scaleWithWidth?: boolean;
      /** Optional surface-specific caption; shared compact cards retain the legacy default. */
      readonly cashbackCaption?: string;
      readonly accessibilityLabel?: string;
      /** Stable offer id for the favorite heart (falls back to href/brand). */
      readonly id?: string;
      readonly onPress?: () => void;
      /** Render the same favorite heart the L card carries. */
      readonly showFavoriteHeart?: boolean;
      /** #496 — the offer/tag chip the L card carries, pinned to the image top-left. */
      readonly label?: string;
      readonly showGrabCoupon?: boolean;
      readonly expireInDays?: number | null;
      /** #3885 — Brand info "Platform brand" tag. */
      readonly isPlatform?: boolean;
      /** #3885 — Brand info "Top brand" tag. */
      readonly isTopBrand?: boolean;
      readonly testID?: string;
      /** Emits brand_detail_opened when this card crosses into /shop/:offerId. */
      readonly brandDetailSourceSection?: BrandDetailSourceSection;
      /** Analytics source_section for favorite_added / favorite_removed. */
      readonly sourceSection?: string;
    });

function brandHref(brand: string) {
  return getTopBrandHref(brand);
}

function resolveCompactLogoSource(
  props: Extract<BrandCardProps, { size: "S" }>
): ImageSourcePropType | null {
  if (props.logoUri) {
    return { uri: props.logoUri };
  }

  if (props.logoAsset) {
    return brandLogoAssets[props.logoAsset] ?? null;
  }

  return null;
}

export const BrandCard = memo(function BrandCard(props: BrandCardProps) {
  const styles = useThemedStyles(createBrandCardStyles);
  const { colors } = useTheme();
  const tc = useCopy();
  const { brand, cashback, href, tint } = props;
  const wide = props.size === "L" && props.cardWidth >= 200;
  const { isFavorite: isBrandFavorite, toggleFavorite } = useFavoriteBrands();
  const wantsFavoriteHeart =
    props.size === "L" || (props.size === "S" && props.showFavoriteHeart === true);
  const favoriteOfferId = wantsFavoriteHeart
    ? resolveFavoriteOfferId({
        id: props.id,
        href: href ?? brandHref(brand),
        brand,
      })
    : "";
  const isFavorite = wantsFavoriteHeart ? isBrandFavorite(favoriteOfferId) : false;
  const logoSourceKey =
    props.size === "L"
      ? props.logoUri
      : props.logoUri ?? props.logoAsset ?? props.logoFallbackText;
  const onToggleFavorite = (event: GestureResponderEvent) => {
    event.stopPropagation?.();
    event.preventDefault?.();
    if (wantsFavoriteHeart) {
      // A heart flipped is a value changed (the heart updates at once).
      playHaptic("toggle");
      toggleFavorite(favoriteOfferId, { sourceSection: props.sourceSection });
    }
  };
  const compactLogoSource =
    props.size === "S" ? resolveCompactLogoSource(props) : null;
  // #3129 — a rate string with no real figure ('' from the API when the shop has
  // no member rate, or the catalog's "0%" sentinel) says "Earn cashback" with no
  // number: never a bare "Cashback up to" or "Cashback up to 0%". `null` still
  // leaves the row out (Flash Sale and the More feed pass it on purpose).
  const cashbackFigure = cashback === null ? null : resolveListRate(cashback);
  const cashbackCaption =
    cashbackFigure === null
      ? "Earn cashback"
      : // #1090 — one wording everywhere ("Cashback up to", per the reference design).
        // Search already passed this string explicitly while every other surface said
        // "Cashback upto", so the same grid showed two spellings depending on route.
        props.size === "S"
        ? props.cashbackCaption ?? "Cashback up to"
        : "Cashback up to";

  const scaleOptions = props.scaleWithWidth ? PHONE_CARD_SCALE : undefined;
  const largeMetrics =
    props.size === "L"
      ? getScaledLargeBrandCardMetrics(props.cardWidth, scaleOptions)
      : null;
  const compactMetrics =
    props.size === "S"
      ? getScaledCompactBrandCardMetrics(props.cardWidth, scaleOptions)
      : null;
  const chrome = largeMetrics ?? compactMetrics;
  if (!chrome) {
    throw new Error("BrandCard chrome metrics missing");
  }

  // #496 / #3885 — chips pin to the image top-left for both sizes. Brand-info
  // tags (Platform / Top) stack above Grab Coupon / Expire so they never hide
  // those older chips while the Brand info redesign is mid-rollout.
  const expireDays =
    typeof props.expireInDays === "number" && props.expireInDays > 0
      ? props.expireInDays
      : null;
  const chipBaseStyle = {
    gap: chrome.couponGap,
    height: chrome.couponChipHeight,
    paddingHorizontal: chrome.couponPaddingHorizontal,
  };
  const brandInfoChips: { key: string; label: string; testID: string }[] = [];
  if (props.isPlatform === true) {
    brandInfoChips.push({
      key: "platform",
      label: tc("Platform brand"),
      testID: "brand-card-platform-brand-tag",
    });
  }
  if (props.isTopBrand === true) {
    brandInfoChips.push({
      key: "top",
      label: tc("Top brand"),
      testID: "brand-card-top-brand-tag",
    });
  }
  const promoChip =
    props.showGrabCoupon && props.label ? (
      <View
        key="coupon"
        style={[styles.couponChip, chipBaseStyle]}
        testID="brand-card-grab-coupon-tag"
      >
        <Text
          style={[
            styles.couponIcon,
            { fontSize: chrome.couponIconSize, lineHeight: chrome.couponIconSize + 2 },
          ]}
        >
          🧧
        </Text>
        <Text numberOfLines={1} style={[styles.couponText, { fontSize: chrome.couponFontSize }]}>
          {tc(props.label)}
        </Text>
      </View>
    ) : expireDays != null ? (
      // Grab-coupon takes the promo chip slot; the expiry pill shows only when
      // no coupon chip is present (#724-adjacent expire_in_days wiring).
      <View
        key="expire"
        style={[styles.couponChip, chipBaseStyle]}
        testID="brand-card-expire-tag"
      >
        <Text
          style={[
            styles.couponIcon,
            { fontSize: chrome.couponIconSize, lineHeight: chrome.couponIconSize + 2 },
          ]}
        >
          ⏳
        </Text>
        <Text numberOfLines={1} style={[styles.couponText, { fontSize: chrome.couponFontSize }]}>
          {`${tc("Expire in")} ${expireDays} ${tc("days")}`}
        </Text>
      </View>
    ) : null;
  const logoChips =
    brandInfoChips.length > 0 || promoChip ? (
      <View
        style={[
          styles.logoChipStack,
          { left: chrome.couponInset, top: chrome.couponInset, gap: chrome.couponGap },
        ]}
      >
        {brandInfoChips.map((chip) => (
          <View
            key={chip.key}
            style={[styles.couponChip, chipBaseStyle]}
            testID={chip.testID}
          >
            <Text numberOfLines={1} style={[styles.couponText, { fontSize: chrome.couponFontSize }]}>
              {chip.label}
            </Text>
          </View>
        ))}
        {promoChip}
      </View>
    ) : null;

  const heartMetrics = wantsFavoriteHeart
    ? props.size === "L"
      ? largeMetrics
      : compactMetrics
    : null;

  const card = (
    <MotionPressable
      // #3885 — the button label hides its children from screen readers, so
      // the shown Brand info tags ride on it (already translated by tc()).
      accessibilityLabel={[
        props.accessibilityLabel ?? brand,
        ...brandInfoChips.map((chip) => chip.label),
      ].join(", ")}
      accessibilityRole="button"
      onPress={props.onPress}
      style={StyleSheet.flatten([
        props.size === "L" ? styles.brandCard : styles.compactBrandCard,
        {
          height: props.cardHeight,
          width: props.cardWidth,
          padding: chrome.padding,
          gap: props.size === "S" ? compactMetrics!.metaGap : undefined,
        },
      ])}
      testID={props.testID}
    >
        {props.size === "L" ? (
          <BrandLogoTile
            brand={brand}
            containerStyle={styles.brandVisual}
            source={props.logoUri ? { uri: props.logoUri } : null}
            sourceKey={logoSourceKey}
            tint={tint}
          >
            {logoChips}
          </BrandLogoTile>
        ) : (
          <BrandLogoTile
            brand={brand}
            containerStyle={styles.brandVisual}
            fallbackText={props.logoFallbackText ?? brandInitials(brand)}
            fallbackTextStyle={styles.compactBrandLogoFallback}
            source={props.logoFallbackText ? null : compactLogoSource}
            sourceKey={logoSourceKey}
            tint={tint}
          >
            {logoChips}
          </BrandLogoTile>
        )}
        <Text
          numberOfLines={1}
          style={
            props.size === "L"
              ? [
                  styles.lShopCardTitle,
                  {
                    fontSize: largeMetrics!.titleFontSize,
                    lineHeight: largeMetrics!.titleLineHeight,
                    marginTop: largeMetrics!.metaSpacing,
                  },
                ]
              : [
                  styles.compactBrandName,
                  {
                    fontSize: compactMetrics!.titleFontSize,
                    lineHeight: compactMetrics!.titleLineHeight,
                  },
                ]
          }
        >
          {brand}
        </Text>
        {cashback === null ? null : (
          <View
            style={
              props.size === "L"
                ? [
                    styles.brandCashbackRow,
                    {
                      gap: largeMetrics!.cashbackRowGap,
                      marginTop: largeMetrics!.metaSpacing,
                    },
                  ]
                : styles.compactCashbackRow
            }
          >
            <Text
              numberOfLines={1}
              style={
                props.size === "L"
                  ? [
                      styles.brandCashbackCaption,
                      { fontSize: largeMetrics!.cashbackCaptionFontSize },
                    ]
                  : [
                      styles.compactCashbackCaption,
                      {
                        fontSize: compactMetrics!.cashbackCaptionFontSize,
                        lineHeight: compactMetrics!.cashbackCaptionFontSize,
                      },
                    ]
              }
            >
              {tc(cashbackCaption)}
            </Text>
            {cashbackFigure === null ? null : (
              <Text
                style={
                  props.size === "L"
                    ? [
                        styles.brandCashback,
                        {
                          fontSize: largeMetrics!.cashbackValueFontSize,
                          lineHeight: largeMetrics!.cashbackValueLineHeight,
                        },
                        // brandCashbackLarge is a static 18px FLOOR for wide cards,
                        // written when scale could not exceed 1 so 18 was also the
                        // ceiling. Once a phone card grows past canonical the scaled
                        // value is already >= 18, and this override would drag the
                        // cashback figure — the one number on the card — back down.
                        wide && !props.scaleWithWidth
                          ? styles.brandCashbackLarge
                          : null,
                      ]
                    : [
                        styles.compactCashbackValue,
                        {
                          fontSize: compactMetrics!.cashbackValueFontSize,
                          lineHeight: compactMetrics!.cashbackValueLineHeight,
                        },
                      ]
                }
              >
                {cashbackFigure}
              </Text>
            )}
          </View>
        )}
      </MotionPressable>
  );

  const cardHref = href ?? brandHref(brand);
  const linkedCard = props.onPress ? (
    card
  ) : props.brandDetailSourceSection ? (
    <BrandDetailLink
      href={cardHref}
      onPress={props.size === "L" ? props.onOpenDetail : undefined}
      sourceSection={props.brandDetailSourceSection}
    >
      {card}
    </BrandDetailLink>
  ) : (
    <Link asChild href={cardHref as never}>
      {card}
    </Link>
  );

  if (!heartMetrics) {
    return linkedCard;
  }

  // Heart is a sibling of the card button, not a child. Nesting a <button>
  // (favorite) inside the Link/Pressable <button> logs a React hydration
  // error on react-native-web and is invalid HTML.
  const logoSize = props.cardWidth - chrome.padding * 2;
  return (
    <View style={{ height: props.cardHeight, width: props.cardWidth }}>
      {linkedCard}
      <Pressable
        accessibilityLabel={
          isFavorite
            ? `${tc("Remove from saved brands")}: ${brand}`
            : `${tc("Save brand")}: ${brand}`
        }
        accessibilityRole="button"
        accessibilityState={{ selected: isFavorite }}
        hitSlop={heartMetrics.heartHitSlop}
        onPress={onToggleFavorite}
        style={[
          styles.heartCircle,
          {
            height: heartMetrics.heartSize,
            right: chrome.padding + heartMetrics.heartInset,
            top:
              chrome.padding +
              logoSize -
              heartMetrics.heartSize -
              heartMetrics.heartInset,
            width: heartMetrics.heartSize,
          },
        ]}
      >
        <HeartIcon
          color={isFavorite ? colors.primary : colors.primaryDark}
          fill={isFavorite ? colors.primary : undefined}
          size={heartMetrics.heartIconSize}
          strokeWidth={isFavorite ? 0 : 2}
        />
      </Pressable>
    </View>
  );
});

function createBrandCardStyles(colors: ThemeColors) {
  return StyleSheet.create({
    brandCard: {
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderRadius: radii.md,
      borderWidth: 1,
      overflow: "hidden",
      boxShadow: shadows.cardCss,
    },
    // #1091 — one logo stage for both sizes: 1:1 against the card's inner
    // content width. aspectRatio (not a computed height) keeps the stage square
    // against the width the layout actually resolves, so a rounding difference
    // between the grid's card width and our metrics cannot un-square the logo.
    brandVisual: {
      aspectRatio: 1,
    },
    logoChipStack: {
      alignItems: "flex-start",
      maxWidth: "78%",
      position: "absolute",
      zIndex: 2,
    },
    couponChip: {
      alignItems: "center",
      backgroundColor: pickThemed(colors, "rgba(255,255,255,0.92)", colors.card),
      borderColor: colors.border,
      borderRadius: radii.chip,
      borderWidth: 1,
      flexDirection: "row",
      gap: 4,
      height: 20,
      maxWidth: "100%",
      paddingHorizontal: 6,
    },
    couponIcon: {
      fontSize: 13,
      lineHeight: 14,
    },
    couponText: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 13,
      fontWeight: typography.bodyWeight,
    },
    heartCircle: {
      alignItems: "center",
      backgroundColor: pickThemed(colors, "rgba(255,255,255,0.92)", colors.card),
      borderRadius: radii.chip,
      height: 28,
      justifyContent: "center",
      position: "absolute",
      width: 28,
      zIndex: 2,
    },
    lShopCardTitle: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 17,
      fontWeight: typography.labelWeight,
      lineHeight: 20,
      marginTop: spacing.xs,
    },
    brandCashbackRow: {
      alignItems: "baseline",
      flexDirection: "row",
      gap: spacing.sm,
      justifyContent: "space-between",
      marginTop: spacing.xs,
    },
    brandCashbackCaption: {
      color: colors.muted,
      flex: 1,
      fontFamily: typography.family,
      fontSize: 13,
      fontWeight: typography.bodyWeight,
    },
    brandCashback: {
      color: colors.primaryDark,
      flexShrink: 0,
      fontFamily: typography.family,
      fontSize: 20,
      fontWeight: "700",
      lineHeight: 25,
    },
    brandCashbackLarge: {
      fontSize: 20,
      lineHeight: 25,
    },
    compactBrandCard: {
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderRadius: radii.md,
      borderWidth: 1,
      overflow: "hidden",
      boxShadow: shadows.cardCss,
    },
    compactBrandLogoFallback: {
      color: colors.accent,
      fontFamily: typography.family,
      fontSize: 17,
      fontWeight: typography.bodyWeight,
      lineHeight: 24,
      width: "72%",
    },
    compactBrandName: {
      color: colors.ink,
      flexShrink: 0,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: typography.labelWeight,
      lineHeight: 17.5,
    },
    compactCashbackRow: {
      alignItems: "baseline",
      flexDirection: "row",
      flexShrink: 0,
      gap: spacing.xs,
      justifyContent: "space-between",
    },
    compactCashbackCaption: {
      color: colors.muted,
      flex: 1,
      fontFamily: typography.family,
      fontSize: 13,
      fontWeight: typography.bodyWeight,
      lineHeight: 18,
    },
    compactCashbackValue: {
      color: colors.primaryDark,
      flexShrink: 0,
      fontFamily: typography.family,
      fontSize: 17,
      fontWeight: "700",
      lineHeight: 22,
    },
  });
}
