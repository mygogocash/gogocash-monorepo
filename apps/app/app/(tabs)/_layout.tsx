import { Tabs } from "expo-router";

import { useThemeColors } from "@mobile/theme/ThemeProvider";

export default function TabLayout() {
  const colors = useThemeColors();
  return (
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
        /*
         * The scene hard-cuts, on purpose. This is expo-router's default, so the
         * line changes no behaviour — it is here so the next reader sees a
         * decision instead of an omission, which is what this file used to be.
         *
         * Both animated alternatives were tried on device and both failed for
         * the same structural reason: every screen renders its own
         * CustomerMobileBottomNav, so the dock sits INSIDE the scene and
         * inherits whatever the scene interpolator does to it. `shift`
         * (translateX +/-50) showed two offset tab bars sliding past each other
         * for the length of the transition; `fade` cross-faded two copies of
         * the dock. Neither is acceptable, and no amount of tuning fixes it
         * while the dock is rendered per-screen.
         *
         * The tap feedback lives in the dock instead, where it belongs: it
         * animates its own selection (icon scale, offset and dot) on
         * motion.duration.bottomNavSelection, unaffected by anything here.
         *
         * Revisit only after the dock is hoisted into this layout — once it
         * stops riding the scene, the shift preset gives a directional cue that
         * nothing else can.
         */
        animation: "none",
      }}
    >
      <Tabs.Screen name="index" options={{ title: "Home" }} />
      <Tabs.Screen name="discover" options={{ title: "Discover" }} />
      <Tabs.Screen name="shops" options={{ title: "Shops" }} />
      <Tabs.Screen name="quest" options={{ title: "Quest" }} />
      {/* `profile` requires auth, but it self-guards in `(tabs)/profile.tsx` with a
          <Redirect> to /login (a Tabs.Protected fallback would only reach a sibling tab). */}
      <Tabs.Screen name="profile" options={{ title: "Profile" }} />
    </Tabs>
  );
}
