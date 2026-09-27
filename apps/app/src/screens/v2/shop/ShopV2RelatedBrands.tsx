import { useMemo } from "react";
import { StyleSheet, View } from "react-native";

import { SectionHeaderV2 } from "@mobile/components/v2/SectionHeaderV2";
import { ShopFeatureGrid, ShopShelfRail } from "@mobile/components/v2/shops/BrandCardV2";
import { useCopy } from "@mobile/i18n/useCopy";
import type { BrandDirectoryStore } from "@mobile/screens/discovery/discoveryTypes";

import { buildShopV2RelatedSections, type ShopV2RelatedKind } from "./shopV2ExtrasModel";

/*
 * v2 "Explore more …" (#503), drawn only with the shared BrandCardV2 kit
 * (brand-card-single-source). The controller's ShopExploreRelated still owns
 * the feeds — brandCatalog for a single brand, brandPlatformShops and
 * brandPlatformDeals for a platform — and hands the same rows here.
 *
 * Layout choice: a single brand ends the page with a two-up ShopFeatureGrid
 * (max four). Under a stack of full-width coupon tickets and list rows, the
 * colourful two-column cards change the rhythm, give each brand a large tap
 * target, and avoid a sideways scroller at the foot of a long vertical page.
 * A platform brand stacks two sections (its shops, then its deals), so those
 * stay compact ShopShelfRails; deal rows carry a banner image, which the
 * wide shelf tile shows better than the small feature-card logo.
 *
 * Every card links through BrandDetailLink with source_section "explore",
 * exactly as the legacy BrandCard rail did.
 */
export function ShopV2RelatedBrands({
  isPlatform,
  platformDeals,
  platformShops,
  relatedBrands,
}: {
  readonly isPlatform: boolean;
  readonly platformDeals: readonly BrandDirectoryStore[];
  readonly platformShops: readonly BrandDirectoryStore[];
  readonly relatedBrands: readonly BrandDirectoryStore[];
}) {
  const tc = useCopy();
  const sections = useMemo(
    () => buildShopV2RelatedSections({ isPlatform, platformDeals, platformShops, relatedBrands }),
    [isPlatform, platformDeals, platformShops, relatedBrands],
  );
  if (sections.length === 0) return null;

  const titleFor = (id: ShopV2RelatedKind): string => {
    switch (id) {
      case "shops":
        return tc("Explore more Shops");
      case "deals":
        return tc("Explore more Deals");
      default:
        return tc("Explore more brands");
    }
  };

  return (
    <View style={styles.stack} testID="shop-detail-v2-related">
      {sections.map((section) => {
        const title = titleFor(section.id);
        return (
          <View
            key={section.id}
            style={styles.section}
            testID={`shop-detail-v2-related-${section.id}`}
          >
            <SectionHeaderV2 title={title} />
            {/* The kit brings its own 16dp gutter; bleed out of the column's. */}
            <View style={styles.bleed}>
              {section.layout === "grid" ? (
                <ShopFeatureGrid
                  entranceKey="shop-detail-v2:related"
                  sourceSection="explore"
                  stores={section.stores}
                />
              ) : (
                <ShopShelfRail
                  accessibilityLabel={title}
                  sourceSection="explore"
                  stores={section.stores}
                />
              )}
            </View>
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  stack: {
    gap: 24,
  },
  section: {
    gap: 12,
  },
  bleed: {
    marginHorizontal: -16,
  },
});
