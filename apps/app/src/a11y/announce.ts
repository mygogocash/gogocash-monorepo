import { AccessibilityInfo, Platform } from "react-native";

/**
 * A polite screen-reader announcement (chat plan §10.8, now shared by every
 * surface that speaks a status change): queued behind whatever VoiceOver is
 * reading instead of cutting it off. The
 * queued form exists on iOS only (react-native-web has none), so everywhere
 * else this is the plain announcement.
 */
export function announcePolitely(message: string): void {
  if (!message) return;
  if (
    Platform.OS === "ios" &&
    typeof AccessibilityInfo.announceForAccessibilityWithOptions === "function"
  ) {
    AccessibilityInfo.announceForAccessibilityWithOptions(message, {
      queue: true,
    });
    return;
  }
  AccessibilityInfo.announceForAccessibility(message);
}
