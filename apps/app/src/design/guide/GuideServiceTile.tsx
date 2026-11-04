import { View } from "react-native";

import { MotionPressable } from "@mobile/components/MotionPressable";
import { motion } from "@mobile/theme/motion";
import { useCustomerAccountResource } from "@mobile/account/customerAccountResource";
import { webHomePromoSections } from "@mobile/design/webDesignParity";
import { useCopy } from "@mobile/i18n/useCopy";
import type { CustomerServiceEntry } from "@mobile/navigation/customerServiceRegistry";
import { homeGuideTopRates } from "@mobile/screens/guide/home/homeGuideModel";
import {
  AirplaneTilt,
  BadgePercent,
  CircleUserRound,
  Gauge,
  Gift,
  Heart,
  Link2,
  MapPin,
  SquaresFour,
  Storefront,
  Trophy,
  Wallet,
  type IconComponent,
} from "@mobile/theme/icons";

import { useGuideTopBrands } from "./GuideShops";
import { GText } from "./GuideText";
import { GUIDE_ROUND } from "./guideTokens";
import { useGuide } from "./useGuide";

const GUIDE_SERVICE_ICONS: Record<string, IconComponent> = {
  "credit-score": Gauge,
  deals: BadgePercent,
  favorite: Heart,
  golink: Link2,
  gototrack: MapPin,
  // GoGoPass and GoGoSpend as the v2 page draws them.
  membership: Gift,
  more: SquaresFour,
  quest: Trophy,
  referral: CircleUserRound,
  shop: Storefront,
  spend: Wallet,
  travel: AirplaneTilt,
};
/** The faded icon on a "soon" tile. */
export const GUIDE_SERVICE_SOON_ICON = "#A3ACA8";

export type GuideServiceRates = { all: string | null; travel: string | null };

/** The service's own icon, or the More squares for one without. */
export function guideServiceIcon(id: string): IconComponent {
  return GUIDE_SERVICE_ICONS[id] ?? SquaresFour;
}

/**
 * Where a tile opens. Shop shows brands, so it opens Explore Brands (owner, 2026-10-11:
 * brand > brand page); the live app's service registry keeps "/shops".
 */
export function guideServiceHref(service: CustomerServiceEntry): string {
  return service.id === "shop" ? "/brand" : service.href;
}

/** "สูงสุด x%" belongs on Shop and Travel only. */
export function guideServiceRate(id: string, rates: GuideServiceRates): string | null {
  return id === "shop" ? rates.all : id === "travel" ? rates.travel : null;
}

/** Today's best rate overall and in Travel, from the same catalog Home reads. */
export function useGuideServiceRates(): GuideServiceRates {
  const catalog = useCustomerAccountResource({ fixtureData: webHomePromoSections, resourceId: "brandCatalog" });
  const topBrands = useGuideTopBrands(40);
  return homeGuideTopRates(catalog.data, topBrands.map((brand) => brand.cashback));
}

/**
 * One Home service tile (drawing "Home"): a quarter of the row, a 52 Tint circle
 * (Surface and faded when soon), 12 words, "สูงสุด x%" over Shop and Travel. All
 * services shows the same tile; a long name there may take two lines.
 */
export function GuideServiceTile({
  label,
  lines = 1,
  onPress,
  rate,
  service,
}: {
  label: string;
  lines?: 1 | 2;
  onPress: () => void;
  rate: string | null;
  service: CustomerServiceEntry;
}) {
  const g = useGuide();
  const tc = useCopy();
  const soon = service.state === "comingSoon";
  const Icon = guideServiceIcon(service.id);
  const rateWords = rate ? tc("Up to {rate}", { rate }) : null;
  // The badge is read with the name, so a screen reader hears the rate too.
  const spoken = soon ? `${label}, ${tc("Coming soon")}` : rateWords ? `${label}, ${rateWords}` : label;
  return (
    <MotionPressable
      hoverLift={false}
      pressScale={motion.scale.tilePress}
      accessibilityLabel={spoken}
      accessibilityRole="button"
      accessibilityState={{ disabled: soon }}
      disabled={soon}
      onPress={onPress}
      style={{ alignItems: "center", gap: 8, width: "25%" }}
    >
      <View style={{ alignItems: "center", backgroundColor: soon ? g.surface : g.tint, borderRadius: GUIDE_ROUND, height: 52, justifyContent: "center", width: 52 }}>
        <Icon color={soon ? GUIDE_SERVICE_SOON_ICON : g.green} size={24} />
        {rateWords ? (
          <View style={{ alignItems: "center", left: -40, position: "absolute", right: -40, top: -8 }}>
            <View style={{ backgroundColor: g.badge, borderRadius: GUIDE_ROUND, paddingHorizontal: 8 }}>
              <GText bold color={g.white} numberOfLines={1} size={10}>
                {rateWords}
              </GText>
            </View>
          </View>
        ) : null}
      </View>
      <GText color={soon ? g.ink3 : g.ink} numberOfLines={lines} size={12} style={lines === 2 ? { paddingHorizontal: 2, textAlign: "center" } : undefined}>
        {label}
      </GText>
    </MotionPressable>
  );
}
