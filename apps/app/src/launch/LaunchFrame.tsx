import { Image, StyleSheet, View } from "react-native";

import logo from "../../assets/splash.png";
import { LAUNCH_FRAME } from "@mobile/launch/launchContract";
import { Text } from "@mobile/theme/AppText";
import { typography } from "@mobile/theme/tokens";
import { LATIN_UI_FONT_FAMILY } from "@mobile/theme/uiFontFamily";

/*
 * Frame 0 building blocks, shared by both launch variants so the first frame of
 * either is the same image as the native splash and `AppLaunchScreen`:
 *
 * - the SAME `assets/splash.png` import at 96×96 dp, centred in the full window
 *   (never `assets/nav/logo.png` — a different raster that would visibly jump);
 * - the "By GoGo" footer box, 200×80 dp, 60 dp above the bottom, DM Sans 17/22
 *   weight 600 in `primaryDark`, not scaled with OS text size (a brand mark).
 *
 * Static on purpose: each variant wraps these in its own `Animated.View`s and
 * animates transform and opacity on the wrapper. Nothing here reads theme or
 * locale — the overlay mounts outside `LocaleProvider`, and native launch is
 * light in both OS modes.
 */

export const launchFrameStyles = StyleSheet.create({
  /** Full-window layer that centres the tile exactly like `AppLaunchScreen`. */
  stage: {
    ...StyleSheet.absoluteFill,
    alignItems: "center",
    justifyContent: "center",
  },
  ground: {
    ...StyleSheet.absoluteFill,
    backgroundColor: LAUNCH_FRAME.ground,
  },
  tile: {
    width: LAUNCH_FRAME.logoSize,
    height: LAUNCH_FRAME.logoSize,
  },
  /** Put this on the footer's (animated) wrapper inside a `stage`. */
  footer: {
    position: "absolute",
    bottom: LAUNCH_FRAME.footerBottom,
    width: LAUNCH_FRAME.footerWidth,
    height: LAUNCH_FRAME.footerHeight,
    alignItems: "center",
    justifyContent: "center",
  },
  /** DM Sans 17/22: the type scale's `action` step, so it cannot drift from it. */
  footerText: {
    fontFamily: LATIN_UI_FONT_FAMILY,
    fontSize: typography.action,
    lineHeight: typography.actionLineHeight,
    fontWeight: "600",
    color: LAUNCH_FRAME.footerColor,
  },
});

/** The splash tile image, 96×96 dp. Decorative: the overlay is hidden from AT. */
export function LaunchTile() {
  return (
    <Image
      accessible={false}
      source={logo}
      resizeMode="contain"
      style={launchFrameStyles.tile}
      testID="launch-tile"
    />
  );
}

/** "By GoGo". Wrap it in a view carrying `launchFrameStyles.footer`. */
export function LaunchFooterText() {
  return (
    <Text allowFontScaling={false} style={launchFrameStyles.footerText}>
      {LAUNCH_FRAME.footerText}
    </Text>
  );
}

/** Solid white full-window ground. The intro's backdrop until it reveals. */
export function LaunchGround() {
  return <View style={launchFrameStyles.ground} testID="launch-ground" />;
}
