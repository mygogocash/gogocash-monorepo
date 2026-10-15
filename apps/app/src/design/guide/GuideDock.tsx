import { Pressable, View, type ViewStyle } from "react-native";

import { useCopy } from "@mobile/i18n/useCopy";
import { bottomNavRouteIdFromHref, type BottomNavRouteId } from "@mobile/navigation/bottomNavActiveRoute";
import type { MobileBottomNavItem } from "@mobile/navigation/bottomNavMarketItems";
import { Home, SquaresFour, Trophy, User, Wallet, type IconComponent } from "@mobile/theme/icons";

import { GText } from "./GuideText";
import { GUIDE } from "./guideTokens";

const DOCK_ICONS: Partial<Record<BottomNavRouteId, IconComponent>> = { home: Home, profile: User, quest: Trophy, wallet: Wallet };
/** The drawing's glass: white 52% over a blur, a light rim and a soft drop shadow. */
const GLASS = {
  backdropFilter: "blur(18px) saturate(150%)",
  backgroundColor: "rgba(255, 255, 255, 0.52)",
  borderColor: "rgba(255, 255, 255, 0.55)",
  boxShadow: "0px 8px 26px rgba(0, 0, 0, 0.4), inset 0px 1px 0px rgba(255, 255, 255, 0.16)",
} as unknown as ViewStyle;
/** The selected tab's quiet stadium. */
const SELECTED_BG = "rgba(16, 34, 23, 0.06)";
/** As drawn: 62 high, 16 from the sides, 24 above the bottom (or the phone's own safe area). */
export const GUIDE_DOCK_HEIGHT = 62;

/** Bottom bar (guide 6, drawn on every page): four tabs on glass; the selected one's icon (filled) and word both Green. */
export function GuideDock({
  activeRouteId,
  bottomInset,
  items,
  onPress,
}: {
  /** None on pages outside the four tabs (a brand page): nothing is selected. */
  activeRouteId: BottomNavRouteId | undefined;
  bottomInset: number;
  items: readonly MobileBottomNavItem[];
  onPress: (item: MobileBottomNavItem) => void;
}) {
  const tc = useCopy();
  return (
    <View
      accessibilityLabel={tc("Main menu")}
      accessibilityRole="tablist"
      style={[
        { borderRadius: 31, borderWidth: 1, bottom: Math.max(24, bottomInset), flexDirection: "row", height: GUIDE_DOCK_HEIGHT, left: 16, padding: 3, position: "absolute", right: 16 },
        GLASS,
      ]}
      testID="guide-dock"
    >
      {items.map((item) => {
        const routeId = bottomNavRouteIdFromHref(item.href);
        const on = routeId === activeRouteId;
        const Icon = DOCK_ICONS[routeId] ?? SquaresFour;
        const label = tc(item.label);
        return (
          <Pressable
            accessibilityLabel={label}
            accessibilityRole="tab"
            accessibilityState={{ selected: on }}
            aria-selected={on}
            key={item.href}
            onPress={() => onPress(item)}
            style={{ alignItems: "center", backgroundColor: on ? SELECTED_BG : "transparent", borderRadius: 27, flex: 1, gap: 2, height: 54, justifyContent: "center" }}
          >
            <Icon color={on ? GUIDE.green : GUIDE.ink2} size={24} weight={on ? "fill" : "regular"} />
            <GText bold={on} color={on ? GUIDE.green : GUIDE.ink2} numberOfLines={1} size={12}>
              {label}
            </GText>
          </Pressable>
        );
      })}
    </View>
  );
}
