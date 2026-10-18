import { useEffect, useRef } from "react";
import { Pressable, View, type ViewStyle } from "react-native";
import Animated from "react-native-reanimated";

import { useReducedMotion } from "@mobile/hooks/useReducedMotion";

import { useCopy } from "@mobile/i18n/useCopy";
import { bottomNavRouteIdFromHref, type BottomNavRouteId } from "@mobile/navigation/bottomNavActiveRoute";
import type { MobileBottomNavItem } from "@mobile/navigation/bottomNavMarketItems";
import { Home, SquaresFour, Trophy, User, Wallet, type IconComponent } from "@mobile/theme/icons";

import { GuidePopIn } from "./GuideMotion";
import { guidePop } from "./guideSegmentedModel";
import { GText } from "./GuideText";
import { useGuide, useGuideIsDark } from "./useGuide";
import { useSlidingThumb } from "./useSlidingThumb";

const DOCK_ICONS: Partial<Record<BottomNavRouteId, IconComponent>> = { home: Home, profile: User, quest: Trophy, wallet: Wallet };
/** The drawing's glass: white 52% over a blur, a light rim and a soft drop shadow. */
const GLASS = {
  backdropFilter: "blur(18px) saturate(150%)",
  backgroundColor: "rgba(255, 255, 255, 0.52)",
  borderColor: "rgba(255, 255, 255, 0.55)",
  boxShadow: "0px 8px 26px rgba(0, 0, 0, 0.4), inset 0px 1px 0px rgba(255, 255, 255, 0.16)",
} as unknown as ViewStyle;
/** The same glass at night: the dark card colour, a hairline edge, so it never reads as a grey slab on a dark page. */
const GLASS_DARK = {
  backdropFilter: "blur(18px) saturate(150%)",
  backgroundColor: "rgba(26, 31, 29, 0.72)",
  borderColor: "rgba(255, 255, 255, 0.08)",
  boxShadow: "0px 8px 26px rgba(0, 0, 0, 0.6), inset 0px 1px 0px rgba(255, 255, 255, 0.06)",
} as unknown as ViewStyle;
/** The selected tab's quiet stadium. */
const SELECTED_BG = "rgba(16, 34, 23, 0.06)";
const SELECTED_BG_DARK = "rgba(255, 255, 255, 0.08)";
/** As drawn: 62 high, 16 from the sides, 24 above the bottom (or the phone's own safe area). */
export const GUIDE_DOCK_HEIGHT = 62;

/**
 * Bottom bar (guide 6, drawn on every page): four tabs on glass; the selected one's icon (filled) and word both Green.
 * The quiet stadium slides between tabs on the segment spring (as the guide tabs' pill), and a newly picked
 * tab's icon grows into place (owner ask, 2026-10-18). The tap's own selection haptic lives in the nav's press.
 */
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
  const g = useGuide();
  const dark = useGuideIsDark();
  const selectedBg = dark ? SELECTED_BG_DARK : SELECTED_BG;
  const reducedMotion = useReducedMotion();
  const thumb = useSlidingThumb(activeRouteId);
  // The tab picked before this render; null on the first, so nothing pops as a page opens.
  const previous = useRef<BottomNavRouteId | undefined | null>(null);
  const before = previous.current;
  useEffect(() => {
    previous.current = activeRouteId;
  }, [activeRouteId]);
  return (
    <View
      accessibilityLabel={tc("Main menu")}
      accessibilityRole="tablist"
      style={[
        { borderRadius: 31, borderWidth: 1, bottom: Math.max(24, bottomInset), flexDirection: "row", height: GUIDE_DOCK_HEIGHT, left: 16, padding: 3, position: "absolute", right: 16 },
        dark ? GLASS_DARK : GLASS,
      ]}
      testID="guide-dock"
    >
      <Animated.View
        aria-hidden
        importantForAccessibility="no-hide-descendants"
        style={[{ backgroundColor: selectedBg, borderRadius: 27, bottom: 3, left: 0, pointerEvents: "none", position: "absolute", top: 3 }, thumb.style]}
        testID="guide-dock-thumb"
      />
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
            onLayout={routeId ? thumb.measure(routeId) : undefined}
            onPress={() => {
              if (routeId) thumb.slideTo(routeId);
              onPress(item);
            }}
            style={{
              alignItems: "center",
              // The stadium takes over once it knows where this tab is.
              backgroundColor: on && !thumb.measured ? selectedBg : "transparent",
              borderRadius: 27,
              flex: 1,
              gap: 2,
              height: 54,
              justifyContent: "center",
            }}
          >
            {/* Keyed by the state: the picked icon mounts fresh and grows into place. */}
            <GuidePopIn
              from={0.82}
              key={on ? "on" : "off"}
              pop={guidePop({ now: on, reducedMotion, was: before === null ? undefined : before === routeId })}
              testID="guide-dock-icon"
            >
              <Icon color={on ? g.green : g.ink2} size={24} weight={on ? "fill" : "regular"} />
            </GuidePopIn>
            <GText bold={on} color={on ? g.green : g.ink2} numberOfLines={1} size={12}>
              {label}
            </GText>
          </Pressable>
        );
      })}
    </View>
  );
}
