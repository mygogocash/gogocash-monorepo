import { Image, ScrollView, View } from "react-native";

import type { ProgrammeShopLink } from "@mobile/api/programmeShopLinksModel";
import { MotionPressable } from "@mobile/components/MotionPressable";
import { GuideSection } from "@mobile/design/guide/GuideControls";
import { GText } from "@mobile/design/guide/GuideText";
import { useGuide } from "@mobile/design/guide/useGuide";
import { useCopy } from "@mobile/i18n/useCopy";
import { playHaptic } from "@mobile/lib/hapticMoment";
import { ShoppingBag } from "@mobile/theme/icons";

/**
 * #2835 (D15): the programme's shops inside Shopee or Lazada. A tap runs the
 * screen's own click-out with that shop's page as the deeplink. Nothing is
 * drawn without shops, so while SHOP_LINKS_MEMBER_ENABLED is off the page is
 * as before. No rate is shown: nothing pays a per-shop rate yet.
 */
export function ShopLinksSection({
  brand,
  onOpenShop,
  shops,
}: {
  brand: string;
  onOpenShop: (shopLink: ProgrammeShopLink) => void;
  shops: readonly ProgrammeShopLink[];
}) {
  const g = useGuide();
  const tc = useCopy();
  if (shops.length === 0) return null;
  return (
    <GuideSection
      testID="shop-links-section"
      title={tc("Shops inside {brand}", { brand })}
    >
      <ScrollView
        contentContainerStyle={{ gap: 12 }}
        horizontal
        showsHorizontalScrollIndicator={false}
      >
        {shops.map((shopLink) => (
          <MotionPressable
            accessibilityLabel={tc("Shop at {shop}", {
              shop: shopLink.shopName,
            })}
            accessibilityRole="button"
            hoverLift={false}
            key={shopLink.id}
            onPress={() => {
              playHaptic("primaryPress");
              onOpenShop(shopLink);
            }}
            pressedTint={g.surface}
            style={{
              alignItems: "center",
              backgroundColor: g.card,
              borderColor: g.line,
              borderRadius: 14,
              borderWidth: 1,
              gap: 8,
              paddingHorizontal: 8,
              paddingVertical: 12,
              width: 104,
            }}
            testID={`shop-link-${shopLink.id}`}
          >
            {shopLink.logoUrl ? (
              <Image
                accessibilityIgnoresInvertColors
                resizeMode="cover"
                source={{ uri: shopLink.logoUrl }}
                style={{
                  backgroundColor: g.surface,
                  borderRadius: 28,
                  height: 56,
                  width: 56,
                }}
              />
            ) : (
              <View
                style={{
                  alignItems: "center",
                  backgroundColor: g.surface,
                  borderRadius: 28,
                  height: 56,
                  justifyContent: "center",
                  width: 56,
                }}
              >
                <ShoppingBag color={g.green} size={24} />
              </View>
            )}
            <GText numberOfLines={2} size={12} style={{ textAlign: "center" }}>
              {shopLink.shopName}
            </GText>
          </MotionPressable>
        ))}
      </ScrollView>
    </GuideSection>
  );
}
