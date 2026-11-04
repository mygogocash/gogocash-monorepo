import { StyleSheet, useWindowDimensions, View } from "react-native";
import { useIntl } from "react-intl";

import { MotionPressable } from "@mobile/components/MotionPressable";
import { motion } from "@mobile/theme/motion";
import { BrandDetailLink } from "@mobile/components/BrandDetailLink";
import { GuideSavedHeart } from "@mobile/design/guide/GuideShops";
import { GText } from "@mobile/design/guide/GuideText";
import { GUIDE_EDGE, type GuidePalette } from "@mobile/design/guide/guideTokens";
import { webProductDiscovery } from "@mobile/design/webDesignParity";
import { useCopy } from "@mobile/i18n/useCopy";
import {
  GuideDirectoryFrame,
  GuideDirectoryNotice,
  type GuideDirectoryFrameProps,
  type GuideDirectoryStatus,
} from "@mobile/screens/guide/shops/ShopsGuide";
import {
  Backpack,
  Bicycle,
  Book,
  Camera,
  Coffee,
  CookingPot,
  Dress,
  Drop,
  Eyeglasses,
  GameController,
  Headphones,
  Laptop,
  SneakerMove,
  SuitcaseRolling,
  Television,
  Watch,
  type IconComponent,
} from "@mobile/theme/icons";
import { useGuide, useGuideStyles } from "@mobile/design/guide/useGuide";

import { discountPercent, formatSatang, type DiscoverIcon, type DiscoverProduct } from "./discoverGuideModel";

export type DiscoverGuideProps = Omit<GuideDirectoryFrameProps, "children" | "testID" | "words"> & {
  words: GuideDirectoryFrameProps["words"] & { emptyTitle: string };
  /** Already searched, filtered and sorted by the screen. */
  products: readonly DiscoverProduct[];
  /** Today's shop list, which lends each card its shop's rate and page. */
  status: GuideDirectoryStatus;
  onRetry(): void;
};

const ICONS: Record<DiscoverIcon, IconComponent> = {
  Backpack,
  Bicycle,
  Book,
  Camera,
  Coffee,
  CookingPot,
  Dress,
  Drop,
  Eyeglasses,
  GameController,
  Headphones,
  Laptop,
  SneakerMove,
  SuitcaseRolling,
  Television,
  Watch,
};

/** Today's Discover words, titled "Discover" as drawn ("ค้นพบ", not today's "Product Discovery"). */
export const DISCOVER_GUIDE_WORDS = { ...webProductDiscovery, title: "Discover" };

const COLUMNS = 2;
const GAP = 12;

/**
 * Discover, layout 1 (owner picked 2026-10-11, "go with 1, without % filter"):
 * the All shops frame, without the cashback % chips, over two product cards a
 * row. Presentation only: the search, category and sort stay in the screen.
 */
export function DiscoverGuide({ onRetry, products, status, ...frame }: DiscoverGuideProps) {
  const styles = useGuideStyles(createStyles);
  const { width } = useWindowDimensions();
  const side = Math.floor((width - GUIDE_EDGE * 2 - GAP * (COLUMNS - 1)) / COLUMNS);
  return (
    <GuideDirectoryFrame {...frame} testID="discover-guide-screen">
      <GuideDirectoryNotice emptyTitle={frame.words.emptyTitle} isEmpty={products.length === 0} onRetry={onRetry} status={status} />
      {products.length > 0 ? (
        <View style={styles.grid}>
          {products.map((product) => (
            <DiscoverGuideCard key={product.id} product={product} side={side} />
          ))}
        </View>
      ) : null}
    </GuideDirectoryFrame>
  );
}

/**
 * The owner's product card, V2 with the small pill (2026-10-11): the picture
 * (a "-N%" tag only with an old price, and the heart, which saves the product),
 * the shop, the name in two lines at most, "Cashback up to X%" in a green
 * pill, then the price and the old price. Cashback is a rate, never baht.
 */
export function DiscoverGuideCard({ product, side }: { product: DiscoverProduct; side: number }) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const tc = useCopy();
  const { locale } = useIntl();
  const name = locale.startsWith("th") ? product.name.th : product.name.en;
  const rate = `${tc("Cashback up to")} ${product.cashback}`;
  const off = discountPercent(product.price, product.oldPrice);
  const Picture = ICONS[product.icon];
  return (
    <View style={{ width: side }} testID={`discover-card-${product.id}`}>
      <BrandDetailLink href={product.href} sourceSection="explore">
        <MotionPressable hoverLift={false} pressScale={motion.scale.tilePress} accessibilityLabel={`${name}, ${product.shop}, ${rate}`} accessibilityRole="link" testID={`discover-card-link-${product.id}`}>
          <View style={[styles.picture, { backgroundColor: product.tint, height: side, width: side }]}>
            <Picture color={g.ink2} duotoneColor={g.greenText} duotoneOpacity={0.18} size={Math.floor(side / 2)} weight="duotone" />
            {off !== null ? (
              <View style={styles.tag} testID="discover-card-tag">
                <GText bold color={g.white} size={12}>
                  {`-${off}%`}
                </GText>
              </View>
            ) : null}
          </View>
          <View style={styles.words}>
            <GText color={g.ink3} numberOfLines={1} size={12}>
              {product.shop}
            </GText>
            <GText numberOfLines={2} size={14}>
              {name}
            </GText>
            <View style={styles.pill}>
              <GText bold color={g.green} numberOfLines={1} size={10} testID="discover-card-rate">
                {rate}
              </GText>
            </View>
            <View style={styles.prices}>
              <GText bold size={16} testID="discover-card-price">
                {formatSatang(product.price)}
              </GText>
              {product.oldPrice !== null ? (
                <GText color={g.ink3} size={12} style={styles.struck} testID="discover-card-old-price">
                  {formatSatang(product.oldPrice)}
                </GText>
              ) : null}
            </View>
          </View>
        </MotionPressable>
      </BrandDetailLink>
      {/* A sibling of the link, never inside it (no button in a button), over the picture's corner.
          รายการโปรด (owner picked 1, 2026-10-11): the heart saves the product itself. */}
      <View style={[styles.heartLayer, { height: side, width: side }]}>
        <GuideSavedHeart kind="product" refId={product.id} />
      </View>
    </View>
  );
}

const createStyles = (g: GuidePalette) =>
  StyleSheet.create({
    grid: { flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", rowGap: 24 },
    heartLayer: { left: 0, pointerEvents: "box-none", position: "absolute", top: 0 },
    picture: { alignItems: "center", borderRadius: 16, justifyContent: "center" },
    pill: {
      alignItems: "center",
      alignSelf: "flex-start",
      backgroundColor: g.tint,
      borderRadius: 999,
      height: 20,
      justifyContent: "center",
      paddingHorizontal: 6,
    },
    prices: { alignItems: "baseline", columnGap: 6, flexDirection: "row", flexWrap: "wrap" },
    struck: { textDecorationLine: "line-through" },
    tag: {
      alignItems: "center",
      backgroundColor: g.heart,
      borderRadius: 999,
      height: 24,
      justifyContent: "center",
      left: 8,
      paddingHorizontal: 8,
      position: "absolute",
      top: 8,
    },
    words: { gap: 4, marginTop: 12 },
  });
