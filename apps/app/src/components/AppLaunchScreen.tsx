import { StatusBar } from "expo-status-bar";
import { Image, Platform, StyleSheet, View } from "react-native";

import logo from "../../assets/splash.png";
import { Text } from "@mobile/theme/AppText";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { darkColors, lightColors } from "@mobile/theme/colorPalettes";
import { LATIN_UI_FONT_FAMILY } from "@mobile/theme/uiFontFamily";

/*
 * Brand-only first paint, shown while fonts, session and locale hydrate. It must
 * continue the native splash seamlessly, so it copies the native layout rather
 * than the app's:
 *
 * - Day mode is the app default, so the launch is light unless a stored choice
 *   is readable before first paint:
 *   - Native: always light. The native splash is white in both OS modes
 *     (app.config.js), and the stored preference loads asynchronously from
 *     SecureStore, so following it would flip white <-> #0F1110 mid-launch for
 *     members who chose dark or system.
 *   - Web: follows the in-app theme. It has no native frame and reads a stored
 *     explicit preference synchronously (cookie/localStorage), so a member who
 *     chose dark (or system on a dark OS) gets the dark ground from the first
 *     frame; with nothing stored it resolves to the light default.
 * - The footer box mirrors Android 12+'s branding view: 200x80dp, fixed 60dp
 *   above the physical bottom (splash_screen_view.xml), text centred so the
 *   baseline lands at y~46 like assets/launch/attribution.xml. It is a brand
 *   mark like the vector, so it does not scale with OS text size.
 * - DM Sans is embedded natively at build time (expo-font plugin), so the brand
 *   face is available before JS; web falls back to the system stack.
 *
 * Expo Router hides the native splash one frame after the root layout's first
 * commit, which already contains this screen — no manual hide() is needed.
 */
export function AppLaunchScreen() {
  const { resolved } = useTheme();
  const dark = Platform.OS === "web" && resolved === "dark";
  const palette = dark ? darkColors : lightColors;

  return (
    <View
      accessible
      accessibilityLabel="GoGoCash"
      accessibilityRole="progressbar"
      accessibilityState={{ busy: true }}
      aria-busy
      style={[
        styles.screen,
        { backgroundColor: dark ? palette.background : palette.white },
      ]}
    >
      <StatusBar style={dark ? "light" : "dark"} />
      <Image
        accessible={false}
        source={logo}
        resizeMode="contain"
        style={styles.logo}
      />
      <View style={styles.footer}>
        <Text
          allowFontScaling={false}
          style={[styles.attribution, { color: palette.primaryDark }]}
        >
          By GoGo
        </Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  logo: {
    width: 96,
    height: 96,
  },
  footer: {
    position: "absolute",
    bottom: 60,
    width: 200,
    height: 80,
    alignItems: "center",
    justifyContent: "center",
  },
  // 17 is the nearest type-scale rung to the 18dp native vector.
  attribution: {
    fontFamily: LATIN_UI_FONT_FAMILY,
    fontSize: 17,
    lineHeight: 22,
    fontWeight: "600",
  },
});
