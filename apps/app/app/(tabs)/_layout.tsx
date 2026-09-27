import { Tabs } from "expo-router";
import { View } from "react-native";

import { BottomNavHostProvider } from "@mobile/navigation/bottomNavHost";
import { HostedBottomNav } from "@mobile/navigation/HostedBottomNav";
import { useThemeColors } from "@mobile/theme/ThemeProvider";
import { useCustomerShellVariant } from "@mobile/navigation/CustomerShellProvider";
import { useReducedMotion } from "@mobile/hooks/useReducedMotion";

export default function TabLayout() {
  const colors = useThemeColors();
  const shellVariant = useCustomerShellVariant();
  const reducedMotion = useReducedMotion();
  // V2 secondary tabs (Shops, Quest, Discover) are reached from Home's content,
  // not from the bar, so they get a soft native crossfade instead of a hard cut;
  // the bar's own destinations stay instant (the sliding marker carries that
  // motion). Legacy keeps its scene shift; Reduce Motion stays instant.
  const secondaryTabMotion =
    shellVariant === "v2" && !reducedMotion
      ? ({ animation: "fade" } as const)
      : null;
  return (
    <BottomNavHostProvider>
      <View style={{ flex: 1 }}>
        <Tabs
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
            // V2 puts motion in the navigation controls; page swaps are instant.
            // Legacy keeps its scene shift unless Reduce Motion is enabled.
            animation:
              shellVariant === "v2" || reducedMotion ? "none" : "shift",
          }}
        >
          <Tabs.Screen name="index" options={{ title: "Home" }} />
          <Tabs.Screen
            name="discover"
            options={{ title: "Discover", ...secondaryTabMotion }}
          />
          <Tabs.Screen
            name="shops"
            options={{ title: "Shops", ...secondaryTabMotion }}
          />
          <Tabs.Screen
            name="quest"
            options={{ title: "Quest", ...secondaryTabMotion }}
          />
          {/* `profile` requires auth, but it self-guards in `(tabs)/profile.tsx` with a
              <Redirect> to /login (a Tabs.Protected fallback would only reach a sibling tab). */}
          <Tabs.Screen name="profile" options={{ title: "Profile" }} />
        </Tabs>
        <HostedBottomNav />
      </View>
    </BottomNavHostProvider>
  );
}
