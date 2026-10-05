import { Link } from "expo-router";
import { useState } from "react";
import { useIntl } from "react-intl";
import { View } from "react-native";

import { useCustomerAccountResource } from "@mobile/account/customerAccountResource";
import { resolveCategoryIconKeys } from "@mobile/account/directoryCatalogResource";
import { formatUpsizeEndDate } from "@mobile/api/upsizeEndDate";
import { CategoryGlyph } from "@mobile/components/CategoryGlyph";
import { MotionPressable } from "@mobile/components/MotionPressable";
import { resolveListRate } from "@mobile/components/v2/shops/shopListV2Model";
import { useCopy } from "@mobile/i18n/useCopy";
import { compareCopy } from "@mobile/screens/compareCopy";
import { Text } from "@mobile/theme/AppText";
import { Trophy as TrophyIcon } from "@mobile/theme/icons";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { typography } from "@mobile/theme/tokens";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";

import type { ShopDetail } from "./shopDetailModel";
import { createShopDetailScreenStyles } from "./shopDetailStyles";

// #564 — the product-type cashback list collapses to the first 5 rows with a
// "View more" toggle so a long platform-brand list does not dominate the rail.
// Brands with <=5 rates show every row and no control.
const PRODUCT_RATE_COLLAPSED_LIMIT = 5;

export function ShopCashbackRail({
  bestRate,
  shop,
}: {
  /** Our listed ceiling matches or beats Shopback's saved rate. */
  bestRate: boolean;
  shop: ShopDetail;
}) {
  const styles = useThemedStyles(createShopDetailScreenStyles);
  const { colors } = useTheme();
  const tc = useCopy();
  const { locale } = useIntl();
  // Owner, 2026-09-05: the category chip wears the icon admin set for that
  // category, exactly like the directory and category screens do.
  const categoryIconResource = useCustomerAccountResource({
    fixtureData: undefined,
    resourceId: "categoryList",
  });
  const categoryIconKeys = resolveCategoryIconKeys(
    categoryIconResource.source,
    categoryIconResource.data,
  );
  const [showAllRates, setShowAllRates] = useState(false);
  const productRates = shop.productRates;
  // Upsize highlight (owner, 2026-09-04): the upsized lines head the SAME rate
  // list and never collapse; only the normal lines below them do.
  const upsizeRates = shop.upsizeRates ?? [];
  // The chip shows even on an "All product types" brand: the per-type list stays
  // suppressed there, but the promo the admin configured must still be visible.
  const showUpsize = upsizeRates.length > 0;
  const upsizeEndsOn = showUpsize
    ? formatUpsizeEndDate(shop.upsizeEndsOn, locale)
    : null;
  const canCollapseRates = productRates.length > PRODUCT_RATE_COLLAPSED_LIMIT;
  const visibleRates =
    canCollapseRates && !showAllRates
      ? productRates.slice(0, PRODUCT_RATE_COLLAPSED_LIMIT)
      : productRates;
  const hiddenRateCount = productRates.length - PRODUCT_RATE_COLLAPSED_LIMIT;
  // No % row (a rate-less or fixed-amount-only offer, #3129) maps to a
  // "0%"–"0%" summary: draw no summary line then, as the v2 rates card does.
  const showRateSummary = resolveListRate(shop.rateSummary.upTo) !== null;
  // #955 — labeled Max cap from live offer; fixture prose only when no structured cap.
  const maxCapRow =
    shop.maxCap != null ? (
      <Text style={styles.maxCapText} testID="shop-detail-max-cap">
        {tc("Max cap")} {shop.maxCap} {shop.maxCapCurrency ?? "THB"}
      </Text>
    ) : null;
  // The claim and the window ride one chip, in the shape of the Extra Cashback
  // tag a few rows above, so nothing new has to be learned to read it.
  const upsizeTag = showUpsize ? (
    <View
      style={[styles.extraTag, styles.upsizeTag]}
      testID="shop-detail-upsize-tag"
    >
      <Text style={styles.fireIcon}>🔥</Text>
      <Text style={styles.tagText}>
        {tc("Upsized")}{" "}
        {upsizeEndsOn ? (
          <Text style={styles.tagStrong}>
            {tc("Now to {date}", { date: upsizeEndsOn })}
          </Text>
        ) : null}
      </Text>
    </View>
  ) : null;
  // A boosted line keeps the row it always had; only its rate changes, and the
  // rate it replaced stays beside it, struck through.
  const upsizeRows = upsizeRates.map((rate) => (
    <View key={`upsize-${rate.name}`} style={styles.productRateRow}>
      <Text style={[styles.productRateName, styles.productRateNameUp]}>
        {rate.name}
      </Text>
      <View style={styles.productRateValueGroup}>
        {rate.previousRate ? (
          <Text style={styles.productRateWas} testID="shop-detail-rate-was">
            {rate.previousRate}
          </Text>
        ) : null}
        <Text style={[styles.productRateValue, styles.productRateValueUp]}>
          {rate.rate}
        </Text>
      </View>
    </View>
  ));
  return (
    <View style={styles.cashbackRail}>
      <View style={styles.cashbackHeader}>
        <Text style={styles.cashbackLabel}>{tc("Cashback up to")}</Text>
        <Text style={styles.cashbackValue}>{shop.cashback}</Text>
      </View>
      <View style={styles.tagRow} accessibilityLabel={tc("Offer highlights")}>
        <Link
          asChild
          href={`/category/${encodeURIComponent(shop.category)}` as never}
        >
          <MotionPressable pressScale={0.98} style={styles.categoryTag}>
            <CategoryGlyph
              category={shop.category}
              color={colors.ink}
              iconKey={categoryIconKeys[shop.category]}
              size={18}
            />
            <Text style={styles.tagText}>{shop.category}</Text>
          </MotionPressable>
        </Link>
        {bestRate ? (
          <View style={styles.extraTag} testID="shop-detail-best-rate-tag">
            <TrophyIcon
              color={colors.primaryDark}
              size={18}
              strokeWidth={typography.iconStrokeWidth}
            />
            <Text style={[styles.tagText, styles.tagStrong]}>
              {tc(compareCopy.bestRateNow)}
            </Text>
          </View>
        ) : null}
        {shop.showExtraCashbackTag === true ? (
          <View style={styles.extraTag} testID="shop-detail-extra-cashback-tag">
            <Text style={styles.fireIcon}>🔥</Text>
            <Text style={styles.tagText}>
              {tc("Extra Cashback")}{" "}
              <Text style={styles.tagStrong}>{shop.extraCashback}</Text>
            </Text>
          </View>
        ) : null}
        {typeof shop.expireInDays === "number" && shop.expireInDays > 0 ? (
          <View style={styles.extraTag} testID="shop-detail-expire-tag">
            <Text style={styles.fireIcon}>⏳</Text>
            <Text style={styles.tagText}>
              {tc("Expire in")}{" "}
              <Text style={styles.tagStrong}>{shop.expireInDays}</Text>{" "}
              {tc("days")}
            </Text>
          </View>
        ) : null}
      </View>
      <View style={styles.rateDetails}>
        <Text style={styles.disclaimer}>{tc(shop.disclaimer)}</Text>
        {shop.maxCap == null && shop.maxPerTransaction ? (
          <Text style={styles.disclaimer}>{tc(shop.maxPerTransaction)}</Text>
        ) : null}
        {shop.allProductTypes ? (
          <>
            {maxCapRow}
            {upsizeTag}
            {upsizeRows.length === 0 ? null : (
              <View
                style={styles.productRateList}
                testID="shop-detail-product-rate-list"
              >
                {upsizeRows}
              </View>
            )}
          </>
        ) : (
          <>
            {showRateSummary ? (
              <View style={styles.rateSummaryRow}>
                <Text style={styles.rateSummaryText}>
                  {tc("Cashback starting from")} {shop.rateSummary.from}
                </Text>
                <Text style={styles.rateSummaryText}>
                  {tc("up to")} {shop.rateSummary.upTo}
                </Text>
              </View>
            ) : null}
            {maxCapRow}
            {upsizeTag}
            {upsizeRows.length + visibleRates.length === 0 ? null : (
              <View
                style={styles.productRateList}
                testID="shop-detail-product-rate-list"
              >
                {upsizeRows}
                {visibleRates.map((rate) => (
                  <View key={rate.name} style={styles.productRateRow}>
                    <Text style={styles.productRateName}>{rate.name}</Text>
                    <Text style={styles.productRateValue}>{rate.rate}</Text>
                  </View>
                ))}
                {canCollapseRates ? (
                  <MotionPressable
                    accessibilityRole="button"
                    onPress={() => setShowAllRates((prev) => !prev)}
                    pressScale={0.98}
                    style={styles.productRateToggle}
                    testID="shop-detail-product-rate-toggle"
                  >
                    <Text style={styles.productRateToggleText}>
                      {showAllRates
                        ? tc("View less")
                        : `${tc("View more")} (${hiddenRateCount})`}
                    </Text>
                  </MotionPressable>
                ) : null}
              </View>
            )}
          </>
        )}
        <View style={styles.noteBox}>
          <Text style={styles.noteTitle}>{tc("NOTE")}</Text>
          <Text style={styles.noteBody}>{tc(shop.note)}</Text>
        </View>
      </View>
    </View>
  );
}
