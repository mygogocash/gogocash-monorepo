import { useState, type ReactNode } from "react";
import {
  Image,
  StyleSheet,
  useWindowDimensions,
  View,
  type LayoutChangeEvent,
} from "react-native";
import Animated from "react-native-reanimated";

import golinkResultProductImage from "../../../../assets/golink-result-product-demo.png";
import golinkResultShopBadgeImage from "../../../../assets/golink-result-shop-badge.png";
import type { GoLinkServerDecisionReason } from "@mobile/api/golinkPreview";
import { SpringPressable } from "@mobile/components/SpringPressable";
import { IllustrationCard } from "@mobile/components/v2/IllustrationCard";
import { ServiceArt } from "@mobile/components/v2/serviceArt/ServiceArt";
import { ShimmerBlock } from "@mobile/components/v2/ShimmerBlock";
import { useSessionEntrance } from "@mobile/components/v2/useSessionEntrance";
import { webGoLinkFeature } from "@mobile/design/webDesignParity";
import { useCopy } from "@mobile/i18n/useCopy";
import { Text } from "@mobile/theme/AppText";
import {
  CheckCircle,
  ChevronRight,
  ExternalLink,
  Info,
  Link2,
  Storefront,
  X,
} from "@mobile/theme/icons";
import { motion } from "@mobile/theme/motion";
import { getServiceTone } from "@mobile/theme/serviceColors";
import { useTheme } from "@mobile/theme/ThemeProvider";

import type { GoLinkResultV2, GoLinkResultV2NoticeStatus } from "./goLinkResultV2Model";
import {
  GOLINK_V2,
  GoLinkDecorative,
  GoLinkPrimaryPillV2,
  GoLinkSecondaryPillV2,
  goLinkV2Palette,
  type GoLinkV2Palette,
} from "./goLinkV2Parts";

/** Identity media (dp): skeleton and logo circle, product image, logo, merchant badge. */
const MEDIA_SIZE = 64;
const PRODUCT_SIZE = 72;
const LOGO_SIZE = 44;
const BADGE_SIZE = 28;
const BADGE_RING = 2;
const BADGE_OFFSET = 6;
/** Notice plate (dp): the art breaks the plate's top edge by NOTICE_ART_RISE. */
const NOTICE_PLATE_HEIGHT = 112;
const NOTICE_ART_SIZE = 72;
const NOTICE_ART_RISE = 12;

export type GoLinkResultBodyV2Props = {
  readonly result: GoLinkResultV2;
  /** The "Link pasted successfully!" chip shows until the member dismisses it. */
  readonly successVisible: boolean;
  readonly onDismissSuccess: () => void;
  /** Opens the in-sheet exclusions and T&Cs panel. */
  readonly onOpenTerms: () => void;
  /** The sheet's guarded exit into the screen's Shop Now. */
  readonly onShopNow: () => void;
  /** The notice states' Close pill: the sheet's guarded exit. */
  readonly onCloseAction: () => void;
};

/*
 * The body of the v2 GoGoLink link preview, one layout per outcome:
 *
 * - loading: a shape-matched skeleton (identity row, rate card, pill) and
 *   "Checking store…", exposed as one progress bar;
 * - notice: a flat illustration plate, the legacy dialog's exact honest copy
 *   for that status (#1410), the source host, and a Close pill. No rate;
 * - matched: a success chip, the store identity row (product image with a
 *   merchant badge, or the merchant logo, or a storefront glyph), the rate
 *   card with the screen's own rate label in ink, the terms row, the
 *   disclaimer and Shop Now;
 * - demo (fixtures mode only): the same layout with the legacy demo content;
 * - empty: nothing, like legacy.
 *
 * Presentation only. Every press reports through the handler it was given.
 */
export function GoLinkResultBodyV2({
  onCloseAction,
  onDismissSuccess,
  onOpenTerms,
  onShopNow,
  result,
  successVisible,
}: GoLinkResultBodyV2Props) {
  const { colors } = useTheme();
  const palette = goLinkV2Palette(colors);
  const tc = useCopy();

  switch (result.kind) {
    case "loading":
      return <ResultLoadingV2 palette={palette} />;
    case "notice":
      return (
        <ResultNoticeV2
          onCloseAction={onCloseAction}
          palette={palette}
          reason={result.reason}
          sourceHost={result.sourceHost}
          status={result.status}
        />
      );
    case "matched":
      return (
        <ResultOfferV2
          disclaimer={tc(
            "Cashback rate shown is the store's current maximum. Final approval depends on the store and offer terms.",
          )}
          href={result.href}
          media={
            <MatchedMediaV2
              merchantLogoUri={result.merchantLogoUri}
              merchantName={result.merchantName}
              palette={palette}
              productImageUri={result.productImageUri}
              productTitle={result.productTitle}
            />
          }
          onDismissSuccess={onDismissSuccess}
          onOpenTerms={onOpenTerms}
          onShopNow={onShopNow}
          palette={palette}
          price={
            result.productPriceLabel ? (
              <Text style={[styles.price, { color: palette.inkStrong }]}>
                {result.productPriceLabel}
              </Text>
            ) : null
          }
          rateFigure={
            // #3129 — no member rate, no figure: never "0%" or a partner rate.
            result.cashbackLabel ? (
              <>
                <Text style={[styles.rateUnit, { color: palette.ink }]}>{tc("up to")}</Text>
                <Text style={[styles.rateFigure, { color: palette.inkStrong }]}>
                  {result.cashbackLabel}
                </Text>
              </>
            ) : null
          }
          rateLabel={
            result.cashbackLabel
              ? `${tc("Earn cashback")} ${tc("up to")} ${result.cashbackLabel}`
              : tc("Earn cashback")
          }
          sourceHost={result.sourceHost}
          successVisible={successVisible}
          testID="golink-v2-result-matched"
          title={result.productTitle}
        />
      );
    case "demo":
      return (
        <ResultOfferV2
          disclaimer={tc(
            "Product image, price, and cashback shown here are examples only. Actual rewards depend on the shop and offer terms.",
          )}
          href={null}
          media={<DemoMediaV2 palette={palette} />}
          onDismissSuccess={onDismissSuccess}
          onOpenTerms={onOpenTerms}
          onShopNow={onShopNow}
          palette={palette}
          price={
            <View style={styles.priceRow}>
              <Text style={[styles.price, { color: palette.inkStrong }]}>290</Text>
              <Text style={[styles.rateUnit, { color: palette.ink }]}>{tc("THB")}</Text>
            </View>
          }
          rateFigure={
            <>
              <Text style={[styles.rateFigure, { color: palette.inkStrong }]}>
                {webGoLinkFeature.demoCashbackAmount}
              </Text>
              <Text style={[styles.rateUnit, { color: palette.ink }]}>{tc("THB")}</Text>
              <Text style={[styles.rateUnit, { color: palette.ink }]}>
                {webGoLinkFeature.demoCashbackPercent}
              </Text>
            </>
          }
          rateLabel={`${tc("Earn cashback")} ${webGoLinkFeature.demoCashbackAmount} ${tc("THB")} ${webGoLinkFeature.demoCashbackPercent}`}
          sourceHost={result.sourceHost}
          successVisible={successVisible}
          testID="golink-v2-result-demo"
          title="LA GLACE Pads ลากลาส โทนเนอร์แพด 160ml (Acne Care/Moisturizing/Skin Barrier/Vit C)"
        />
      );
    case "empty":
      return null;
    default: {
      const unreachable: never = result;
      return unreachable;
    }
  }
}

/* ------------------------------------------------------------------ loading */

function ResultLoadingV2({ palette }: { readonly palette: GoLinkV2Palette }) {
  const tc = useCopy();
  return (
    <View
      accessible
      accessibilityLabel={tc("Checking store…")}
      accessibilityRole="progressbar"
      style={styles.top}
      testID="golink-v2-result-loading"
    >
      <View style={styles.identityRow}>
        <ShimmerBlock height={MEDIA_SIZE} radius={GOLINK_V2.fieldRadius} width={MEDIA_SIZE} />
        <View style={styles.skeletonLines}>
          <ShimmerBlock height={17} radius={8} width="70%" />
          <ShimmerBlock height={13} radius={8} width="45%" />
        </View>
      </View>
      <ShimmerBlock height={112} radius={GOLINK_V2.fieldRadius} style={styles.gap16} />
      <Text style={[styles.body, styles.centred, styles.gap16, { color: palette.meta }]}>
        {tc("Checking store…")}
      </Text>
      <ShimmerBlock height={GOLINK_V2.ctaHeight} radius={GOLINK_V2.pillRadius} style={styles.gap16} />
    </View>
  );
}

/* ------------------------------------------------------------------- notice */

function ResultNoticeV2({
  onCloseAction,
  palette,
  reason,
  sourceHost,
  status,
}: {
  readonly onCloseAction: () => void;
  readonly palette: GoLinkV2Palette;
  readonly reason: GoLinkServerDecisionReason | undefined;
  readonly sourceHost: string;
  readonly status: GoLinkResultV2NoticeStatus;
}) {
  const { colors } = useTheme();
  const tc = useCopy();
  const { width } = useWindowDimensions();
  const [measuredWidth, setMeasuredWidth] = useState<number | null>(null);
  const plateWidth =
    measuredWidth ??
    Math.max(0, Math.min(width, GOLINK_V2.sheetMaxWidth) - 2 * GOLINK_V2.gutter);
  const onSlotLayout = (event: LayoutChangeEvent) => {
    const next = Math.round(event.nativeEvent.layout.width);
    if (next > 0 && next !== measuredWidth) setMeasuredWidth(next);
  };

  // Exact legacy copy per status and, with the server resolver on, per server
  // reason (#2587 slice 2). The legacy dialog reads the same words from
  // `goLinkResolutionFailureCopy`; the strings stay literal here so the
  // boundary test can check each one resolves in Thai and Vietnamese, and
  // golink-failure-reason-copy.render.test.tsx holds the two to the same words.
  // A verdict (not supported, not covered) gets the neutral plate and a
  // silhouette; a retryable failure keeps the GoGoLink colour, since trying
  // again may well work.
  let title: string;
  let body: string | null;
  let retryable: boolean;
  switch (status) {
    case "unmatched":
      retryable = false;
      if (reason === "shopee_food_not_supported") {
        title = tc("ShopeeFood links aren't supported by GoGoLink yet.");
        body = tc("GoGoLink can't track cashback on ShopeeFood orders.");
      } else if (reason === "invalid_url") {
        title = tc("This doesn't look like a shop link.");
        body = tc("Copy the full link from the shop's app or website, then paste it again.");
      } else if (reason === "no_brand_token") {
        title = tc("We couldn't tell which store this link is from.");
        body = tc("Paste a link to a product or store page from the shop's app or website.");
      } else {
        title = tc("This store isn't supported by GoGoLink yet.");
        body =
          reason === "no_catalog_match"
            ? tc("Browse shops in GoGoCash to find stores where you can earn cashback.")
            : null;
      }
      break;
    case "product_not_covered":
      title = tc("Cashback isn't available for this shop's products yet.");
      body = tc("You can still buy it — you just won't earn cashback on this link.");
      retryable = false;
      break;
    case "coverage_check_failed":
      title = tc("We couldn't check cashback for this link.");
      body = tc("Please close this and try again in a moment.");
      retryable = true;
      break;
    case "link_unresolved":
      title = tc("We couldn't check where this link leads.");
      body = tc(
        "Copy the link again and retry. Cashback can't be tracked without the destination.",
      );
      retryable = true;
      break;
    default: {
      const unreachable: never = status;
      return unreachable;
    }
  }
  const plateFill = retryable ? palette.tone.tint : getServiceTone(colors, "more").tint;

  return (
    <View style={[styles.top, styles.notice]} testID={`golink-v2-result-notice-${status}`}>
      <View onLayout={onSlotLayout} style={styles.slot}>
        <IllustrationCard
          fill={plateFill}
          height={NOTICE_PLATE_HEIGHT}
          radius={GOLINK_V2.plateRadius}
          width={plateWidth}
        >
          <View
            style={[
              styles.noticeArt,
              { left: (plateWidth - NOTICE_ART_SIZE) / 2, top: -NOTICE_ART_RISE },
            ]}
          >
            <ServiceArt disabled={!retryable} id="golink" size={NOTICE_ART_SIZE} />
          </View>
        </IllustrationCard>
      </View>
      <Text style={[styles.title, styles.centred, styles.gap16, { color: palette.inkStrong }]}>
        {title}
      </Text>
      {body ? (
        <Text style={[styles.body, styles.centred, styles.gap4, { color: palette.ink }]}>
          {body}
        </Text>
      ) : null}
      {sourceHost ? (
        <Text
          numberOfLines={1}
          style={[styles.meta, styles.centred, styles.gap8, { color: palette.meta }]}
        >
          {`${tc("Link from")} ${sourceHost}`}
        </Text>
      ) : null}
      <View style={[styles.stretch, styles.gap24]}>
        <GoLinkSecondaryPillV2
          label={tc("Close")}
          onPress={onCloseAction}
          testID="golink-v2-result-close-action"
        />
      </View>
    </View>
  );
}

/* ------------------------------------------------------- matched and demo */

function ResultOfferV2({
  disclaimer,
  href,
  media,
  onDismissSuccess,
  onOpenTerms,
  onShopNow,
  palette,
  price,
  rateFigure,
  rateLabel,
  sourceHost,
  successVisible,
  testID,
  title,
}: {
  readonly disclaimer: string;
  /** The pasted link, shown under the host (matched only). */
  readonly href: string | null;
  readonly media: ReactNode;
  readonly onDismissSuccess: () => void;
  readonly onOpenTerms: () => void;
  readonly onShopNow: () => void;
  readonly palette: GoLinkV2Palette;
  readonly price: ReactNode;
  /** Null when the offer has no member rate (#3129): the card shows no figure row. */
  readonly rateFigure: ReactNode | null;
  /** One spoken line for the whole figure row. */
  readonly rateLabel: string;
  readonly sourceHost: string;
  readonly successVisible: boolean;
  readonly testID: string;
  readonly title: string;
}) {
  const tc = useCopy();
  const identity = useSessionEntrance("golink-v2:result-identity", 0, "pop");

  return (
    <View style={styles.top} testID={testID}>
      {successVisible ? (
        <View
          style={[styles.success, { backgroundColor: palette.success.tint }]}
          testID="golink-v2-result-success"
        >
          <GoLinkDecorative>
            <CheckCircle color={palette.success.fg} size={18} weight="fill" />
          </GoLinkDecorative>
          <Text style={[styles.label, styles.fill, { color: palette.success.fg }]}>
            {tc("Link pasted successfully!")}
          </Text>
          <SpringPressable
            accessibilityLabel={tc("Dismiss success message")}
            accessibilityRole="button"
            contentStyle={styles.target}
            onPress={() => onDismissSuccess()}
            pressScale={motion.scale.subtlePress}
            testID="golink-v2-result-success-dismiss"
          >
            <GoLinkDecorative>
              <X color={palette.success.fg} size={16} weight="bold" />
            </GoLinkDecorative>
          </SpringPressable>
        </View>
      ) : null}

      <Animated.View
        style={[styles.identityRow, successVisible ? styles.gap16 : null, identity.style]}
        testID="golink-v2-result-identity"
      >
        {media}
        <View style={styles.identityText}>
          <Text numberOfLines={2} style={[styles.title, { color: palette.inkStrong }]}>
            {title}
          </Text>
          {sourceHost ? (
            <View style={styles.hostRow}>
              <GoLinkDecorative>
                <Link2 color={palette.meta} size={14} weight="bold" />
              </GoLinkDecorative>
              <Text numberOfLines={1} style={[styles.meta, styles.shrink, { color: palette.meta }]}>
                {`${tc("Link from")} ${sourceHost}`}
              </Text>
            </View>
          ) : null}
          {href ? (
            <Text
              ellipsizeMode="middle"
              numberOfLines={1}
              style={[styles.meta, { color: palette.meta }]}
            >
              {href}
            </Text>
          ) : null}
          {price}
        </View>
      </Animated.View>

      <View style={[styles.rateCard, styles.gap16, { backgroundColor: palette.tone.tint }]}>
        {rateFigure ? (
          <>
            {/* The figure row below speaks this label as part of its own line. */}
            <View
              accessibilityElementsHidden
              aria-hidden
              importantForAccessibility="no-hide-descendants"
            >
              <Text style={[styles.label, { color: palette.ink }]}>{tc("Earn cashback")}</Text>
            </View>
            <View
              accessible
              accessibilityLabel={rateLabel}
              accessibilityRole="text"
              style={styles.figureRow}
              testID="golink-v2-result-rate"
            >
              {rateFigure}
            </View>
          </>
        ) : (
          // No figure row to speak it, so the label is read as itself.
          <Text style={[styles.label, { color: palette.ink }]}>{tc("Earn cashback")}</Text>
        )}
        {/*
         * Card-coloured hairline: it reads on the violet tint in both themes,
         * where the v2 subtle border all but vanishes.
         */}
        <View style={[styles.divider, { backgroundColor: palette.sheet }]} />
        <SpringPressable
          accessibilityLabel={tc("Check exclusions and T&Cs")}
          accessibilityRole="button"
          contentStyle={styles.termsRow}
          haptic="sheetOpen"
          onPress={() => onOpenTerms()}
          pressScale={motion.scale.subtlePress}
          testID="golink-v2-result-terms"
        >
          <GoLinkDecorative>
            <Info color={palette.tone.fg} size={16} weight="bold" />
          </GoLinkDecorative>
          <Text numberOfLines={2} style={[styles.termsText, { color: palette.ink }]}>
            {tc("Check exclusions and T&Cs")}
          </Text>
          <GoLinkDecorative>
            <ChevronRight color={palette.tone.fg} size={16} weight="bold" />
          </GoLinkDecorative>
        </SpringPressable>
      </View>

      <Text
        style={[styles.meta, styles.gap12, { color: palette.meta }]}
        testID="golink-v2-result-disclaimer"
      >
        {disclaimer}
      </Text>

      <View style={[styles.stretch, styles.gap16]}>
        <GoLinkPrimaryPillV2
          label={tc("Shop Now")}
          onPress={onShopNow}
          testID="golink-v2-result-shop-now"
          trailingIcon={ExternalLink}
        />
      </View>
    </View>
  );
}

function MatchedMediaV2({
  merchantLogoUri,
  merchantName,
  palette,
  productImageUri,
  productTitle,
}: {
  readonly merchantLogoUri: string | undefined;
  readonly merchantName: string;
  readonly palette: GoLinkV2Palette;
  readonly productImageUri: string | undefined;
  readonly productTitle: string;
}) {
  if (productImageUri) {
    return (
      <View style={styles.productFrame}>
        <Image
          accessibilityIgnoresInvertColors
          accessibilityLabel={productTitle}
          alt={productTitle}
          resizeMode="cover"
          source={{ uri: productImageUri }}
          style={[styles.productImage, { backgroundColor: palette.tone.tint }]}
        />
        {merchantLogoUri ? (
          <View
            style={[styles.badge, { backgroundColor: palette.sheet, borderColor: palette.sheet }]}
          >
            <Image
              accessibilityIgnoresInvertColors
              accessibilityLabel={merchantName}
              alt={merchantName}
              resizeMode="contain"
              source={{ uri: merchantLogoUri }}
              style={styles.badgeImage}
            />
          </View>
        ) : null}
      </View>
    );
  }
  if (merchantLogoUri) {
    return (
      <View
        style={[
          styles.logoCircle,
          styles.logoCircleBordered,
          { backgroundColor: palette.sheet, borderColor: palette.borderSubtle },
        ]}
      >
        <Image
          accessibilityIgnoresInvertColors
          accessibilityLabel={merchantName}
          alt={merchantName}
          resizeMode="contain"
          source={{ uri: merchantLogoUri }}
          style={styles.logoImage}
        />
      </View>
    );
  }
  return (
    <GoLinkDecorative>
      <View style={[styles.logoCircle, { backgroundColor: palette.tone.tint }]}>
        <Storefront color={palette.tone.fg} size={28} weight="bold" />
      </View>
    </GoLinkDecorative>
  );
}

function DemoMediaV2({ palette }: { readonly palette: GoLinkV2Palette }) {
  const tc = useCopy();
  return (
    <View style={styles.productFrame}>
      <Image
        accessibilityIgnoresInvertColors
        accessibilityLabel={tc("Example product image for illustration")}
        alt={tc("Example product image for illustration")}
        resizeMode="cover"
        source={golinkResultProductImage}
        style={[styles.productImage, { backgroundColor: palette.tone.tint }]}
      />
      <View style={[styles.badge, { backgroundColor: palette.sheet, borderColor: palette.sheet }]}>
        <Image
          accessibilityIgnoresInvertColors
          accessibilityLabel={tc("Example marketplace badge")}
          alt={tc("Example marketplace badge")}
          resizeMode="contain"
          source={golinkResultShopBadgeImage}
          style={styles.badgeImage}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  /*
   * The scaffold pads its body for the entry sheet's rising hero art. The
   * preview needs less room above it (24dp), so its body starts higher.
   */
  top: {
    marginTop: 24 - GOLINK_V2.sheetTopPadding,
  },
  notice: {
    alignItems: "center",
  },
  slot: {
    alignSelf: "stretch",
  },
  stretch: {
    alignSelf: "stretch",
  },
  fill: {
    flex: 1,
  },
  shrink: {
    flexShrink: 1,
  },
  centred: {
    textAlign: "center",
  },
  gap4: { marginTop: 4 },
  gap8: { marginTop: 8 },
  gap12: { marginTop: 12 },
  gap16: { marginTop: 16 },
  gap24: { marginTop: 24 },
  title: {
    fontSize: 17,
    fontWeight: "700",
    lineHeight: 24,
  },
  body: {
    fontSize: 15,
    lineHeight: 22,
  },
  meta: {
    fontSize: 13,
    lineHeight: 18,
  },
  label: {
    fontSize: 13,
    fontWeight: "600",
    lineHeight: 18,
  },
  skeletonLines: {
    flex: 1,
    gap: 8,
    justifyContent: "center",
  },
  noticeArt: {
    height: NOTICE_ART_SIZE,
    pointerEvents: "none",
    position: "absolute",
    width: NOTICE_ART_SIZE,
  },
  success: {
    alignItems: "center",
    borderRadius: 12,
    flexDirection: "row",
    gap: 8,
    minHeight: GOLINK_V2.target,
    paddingLeft: 12,
  },
  target: {
    alignItems: "center",
    height: GOLINK_V2.target,
    justifyContent: "center",
    width: GOLINK_V2.target,
  },
  identityRow: {
    alignItems: "flex-start",
    flexDirection: "row",
    gap: 12,
  },
  identityText: {
    flex: 1,
    gap: 2,
  },
  hostRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: 4,
  },
  priceRow: {
    alignItems: "baseline",
    flexDirection: "row",
    gap: 4,
  },
  price: {
    fontSize: 17,
    fontVariant: ["tabular-nums"],
    fontWeight: "700",
    lineHeight: 24,
  },
  productFrame: {
    height: PRODUCT_SIZE,
    width: PRODUCT_SIZE,
  },
  productImage: {
    borderRadius: GOLINK_V2.fieldRadius,
    height: PRODUCT_SIZE,
    width: PRODUCT_SIZE,
  },
  badge: {
    alignItems: "center",
    borderRadius: BADGE_SIZE / 2,
    borderWidth: BADGE_RING,
    bottom: -BADGE_OFFSET,
    height: BADGE_SIZE,
    justifyContent: "center",
    overflow: "hidden",
    position: "absolute",
    right: -BADGE_OFFSET,
    width: BADGE_SIZE,
  },
  badgeImage: {
    height: BADGE_SIZE - 2 * BADGE_RING,
    width: BADGE_SIZE - 2 * BADGE_RING,
  },
  logoCircle: {
    alignItems: "center",
    borderRadius: MEDIA_SIZE / 2,
    height: MEDIA_SIZE,
    justifyContent: "center",
    width: MEDIA_SIZE,
  },
  logoCircleBordered: {
    borderWidth: 1,
    overflow: "hidden",
  },
  logoImage: {
    height: LOGO_SIZE,
    width: LOGO_SIZE,
  },
  rateCard: {
    borderRadius: GOLINK_V2.fieldRadius,
    padding: 16,
  },
  figureRow: {
    alignItems: "baseline",
    columnGap: 6,
    flexDirection: "row",
    flexWrap: "wrap",
    marginTop: 2,
  },
  rateUnit: {
    fontSize: 15,
    lineHeight: 22,
  },
  rateFigure: {
    fontSize: 28,
    fontVariant: ["tabular-nums"],
    fontWeight: "800",
    lineHeight: 34,
  },
  divider: {
    height: 1,
    marginBottom: 4,
    marginTop: 12,
  },
  termsRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: 8,
    minHeight: GOLINK_V2.target,
  },
  termsText: {
    flex: 1,
    fontSize: 15,
    fontWeight: "600",
    lineHeight: 22,
  },
});
