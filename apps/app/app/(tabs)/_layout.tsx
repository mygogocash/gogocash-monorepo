import { Tabs } from "expo-router";
import { Platform, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { CustomerMobileBottomNav } from "@mobile/components/CustomerMobileBottomNav";
import {
  BottomNavHostProvider,
  shouldRenderHostedBottomNav,
  useHostedActiveTabPressDispatch,
  useHostedBottomNavSuppressed,
} from "@mobile/navigation/bottomNavHost";
import { useThemeColors } from "@mobile/theme/ThemeProvider";

/**
 * The one dock for every tab, rendered OUTSIDE the scene.
 *
 * Its root is `position: "absolute"; bottom: 0`, so as a sibling of <Tabs> it
 * takes no layout space and lands exactly where the per-screen copies did —
 * the screens keep the bottom padding they already reserve for it.
 */
function HostedBottomNav() {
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

export default function TabLayout() {
  const colors = useThemeColors();
  return (
    <BottomNavHostProvider>
      <View style={{ flex: 1 }}>
        <Tabs
          /*
           * iOS keeps every visited tab attached. `shift` below fades as well
           * as slides, so an inactive scene sits at opacity 0, and a tab to the
           * right of the focused one (Quest, Profile) is also detached once its
           * fade-out ends. Re-attaching it on return raced the native fade-in:
           * about 1 return in 6, the tab came back fully transparent (grey
           * page, dock only) until the next switch. An attached scene at
           * opacity 0 behind the focused one is neither drawn nor hit-tested.
           */
          detachInactiveScreens={Platform.OS !== "ios"}
          screenOptions={{
            headerShown: false,
            tabBarActiveTintColor: colors.primaryDark,
            tabBarInactiveTintColor: colors.muted,
            // Theme the tab scene background (React Navigation defaults to light #F2F2F2).
            sceneStyle: { backgroundColor: colors.background },
            tabBarStyle: {
              borderTopColor: colors.border,
              display: "none",
            },
            /*
             * A directional cue, finally affordable.
             *
             * `shift` and `fade` were both tried before and both failed for one
             * structural reason: every screen rendered its OWN
             * CustomerMobileBottomNav, so the dock sat inside the scene and
             * inherited whatever the interpolator did to it — `shift` showed
             * two offset docks sliding past each other, `fade` cross-faded two
             * copies. The file then settled on `animation: "none"` and said to
             * revisit once the dock was hoisted into this layout.
             *
             * It is hoisted now (see HostedBottomNav above), so the scene can
             * move without dragging the chrome with it: one dock, held still,
             * while the content slides in the direction of travel.
             */
            animation: "shift",
          }}
        >
          <Tabs.Screen name="index" options={{ title: "Home" }} />
          {/* A dock destination like its neighbours, so it swaps in place with one
              dock held still. Self-guards in `(tabs)/wallet.tsx`, as profile does. */}
          <Tabs.Screen name="wallet" options={{ title: "Wallet" }} />
          <Tabs.Screen name="discover" options={{ title: "Discover" }} />
          <Tabs.Screen name="shops" options={{ title: "Shops" }} />
          <Tabs.Screen name="quest" options={{ title: "Quest" }} />
          {/* `profile` requires auth, but it self-guards in `(tabs)/profile.tsx` with a
              <Redirect> to /login (a Tabs.Protected fallback would only reach a sibling tab). */}
          <Tabs.Screen name="profile" options={{ title: "Profile" }} />
        </Tabs>
        <HostedBottomNav />
      </View>
    </BottomNavHostProvider>
  );
}
