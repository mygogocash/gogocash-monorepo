import { useWindowDimensions } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { CustomerMobileBottomNav } from "@mobile/components/CustomerMobileBottomNav";
import {
  shouldRenderHostedBottomNav,
  useHostedActiveTabPressDispatch,
  useHostedBottomNavSuppressed,
} from "@mobile/navigation/bottomNavHost";

/**
 * The one dock for every tab, rendered OUTSIDE the scene.
 *
 * Its root is `position: "absolute"; bottom: 0`, so as a sibling of <Tabs> it
 * takes no layout space and lands exactly where the per-screen copies did —
 * the screens keep the bottom padding they already reserve for it.
 */
export function HostedBottomNav() {
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const onActiveTabPress = useHostedActiveTabPressDispatch();
  // A screen-level overlay that owns the bottom of the window (the cookie
  // consent banner) would be painted over by this sibling, whatever zIndex it
  // asks for — different stacking context. It stands the dock down instead.
  const suppressed = useHostedBottomNavSuppressed();
  if (!shouldRenderHostedBottomNav({ suppressed, viewportWidth: width })) {
    return null;
  }
  return (
    <CustomerMobileBottomNav
      bottomInset={insets.bottom}
      onActiveTabPress={onActiveTabPress}
    />
  );
}
