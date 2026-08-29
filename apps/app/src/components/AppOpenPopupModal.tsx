import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Animated,
  Linking,
  Pressable,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from "react-native";
import { Image } from "expo-image";

import type { AppOpenPopup } from "@gogocash/contracts";

import { safeHttpUrl } from "@mobile/api/safeHttpUrl";
import { getMobileEnv } from "@mobile/config/env";
import { fetchActiveAppOpenPopups } from "@mobile/features/appOpenPopup/appOpenPopupApi";
import {
  appOpenPopupAutoDismissMs,
  resolveAppOpenPopupImageUri,
} from "@mobile/features/appOpenPopup/appOpenPopupMedia";
import { consumeAppOpenPopupSlot } from "@mobile/features/appOpenPopup/appOpenPopupSession";
import { getSharedSessionStore } from "@mobile/auth/sharedSessionStore";
import { resolveCatalogCountry } from "@mobile/i18n/regionCatalogFilter";
import { readStoredRegion } from "@mobile/i18n/regionStorage";
import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import { mobileShellLayout } from "@mobile/design/webDesignParity";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { motion } from "@mobile/theme/motion";
import { spacing, typography } from "@mobile/theme/tokens";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";

export const appOpenPopupCopy = {
  modalLabel: "Promotion",
  closeLabel: "Close promotion",
  openLabel: "Open promotion",
} as const;

const CARD_MAX_WIDTH_MOBILE = 520;
const CARD_MAX_WIDTH_DESKTOP = 880;
const CARD_ASPECT_RATIO_MOBILE = 3 / 4;
const CARD_ASPECT_RATIO_DESKTOP = 16 / 9;
/** Entrance lift, in the same compositor-only vocabulary as theme/motion.ts. */
const ENTRANCE_SCALE_FROM = 0.96;

/**
 * Admin-configured app-open modal, shown on cold start.
 *
 * Self-managing — mount it and it decides whether to show anything. Rules:
 *
 * 1. **At most once per session.** After the stored region resolves, the first
 *    mount claims the session slot (`consumeAppOpenPopupSlot`); a later mount
 *    — a desktop/mobile branch swap on the home screen, a re-navigation back
 *    to home — renders nothing and issues no second request.
 * 2. **It fails silent.** `fetchActiveAppOpenPopups` already resolves `[]` on
 *    every failure; the extra `.catch` here covers a rejection that is not the
 *    network (a mocked/patched module, a future refactor). Nothing about the
 *    home screen may depend on this component succeeding.
 * 3. **Region before consume.** Await stored picker AND session.market so a
 *    VN member with TH still in the globe does not fetch the Thai singleton
 *    and then burn the session slot. Membership market wins. Unknown region
 *    omits `?country=` (Thai public read).
 *
 * Popups render one at a time in the server's `order`. `duration` "3"/"5"
 * auto-advances after that many seconds; "until_close" waits. The close control
 * is present and live for ALL durations — a modal a user cannot close is a trap.
 */
export function AppOpenPopupModal() {
  const styles = useThemedStyles(createAppOpenPopupStyles);
  const reducedMotion = useReducedMotion();
  const { width: viewportWidth } = useWindowDimensions();

  const [popups, setPopups] = useState<readonly AppOpenPopup[]>([]);
  const [index, setIndex] = useState(0);

  useEffect(() => {
    let active = true;
    void (async () => {
      let region: string | null = null;
      try {
        const storedRegion = await readStoredRegion();
        const sessionStore = await getSharedSessionStore();
        const session = (await sessionStore?.getSession()) ?? null;
        const catalogCountry = resolveCatalogCountry(
          typeof session?.market === "string" ? session.market : undefined,
          storedRegion ?? "",
        );
        region = catalogCountry || null;
      } catch {
        region = null;
      }
      if (!active) {
        return;
      }
      if (!consumeAppOpenPopupSlot()) {
        return;
      }
      try {
        const resolved = await fetchActiveAppOpenPopups(
          getMobileEnv().apiUrl,
          fetch,
          region,
        );
        if (active) {
          setPopups(resolved);
        }
      } catch {
        if (active) {
          setPopups([]);
        }
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  const current = popups[index];

  const dismiss = useCallback(() => {
    setIndex((previous) => previous + 1);
  }, []);

  useEffect(() => {
    if (!current) {
      return undefined;
    }
    const autoDismissMs = appOpenPopupAutoDismissMs(current.duration);
    if (autoDismissMs === null) {
      return undefined;
    }
    const timer = setTimeout(dismiss, autoDismissMs);
    return () => clearTimeout(timer);
  }, [current, dismiss]);

  const isDesktop = viewportWidth >= mobileShellLayout.desktopBreakpoint;
  const imageUri = useMemo(
    () => (current ? resolveAppOpenPopupImageUri(current, viewportWidth) : ""),
    [current, viewportWidth],
  );
  const destination = current ? safeHttpUrl(current.link) : null;

  // Compositor-only entrance: opacity + scale, never layout or colour. Reduce
  // motion snaps straight to the end state (duration 0), per theme/motion.ts.
  const entrance = useRef(new Animated.Value(reducedMotion ? 1 : 0)).current;
  const entranceKey = current?.id ?? "";
  useEffect(() => {
    if (!entranceKey) {
      return;
    }
    if (reducedMotion) {
      entrance.setValue(1);
      return;
    }
    entrance.setValue(0);
    Animated.timing(entrance, {
      duration: motion.duration.base,
      toValue: 1,
      useNativeDriver: motion.useNativeDriver,
    }).start();
  }, [entrance, entranceKey, reducedMotion]);

  if (!current || !imageUri) {
    return null;
  }

  const openDestination = () => {
    if (destination) {
      void Linking.openURL(destination).catch(() => undefined);
    }
    dismiss();
  };

  const artwork = (
    <Image
      accessibilityIgnoresInvertColors
      contentFit="contain"
      source={{ uri: imageUri }}
      style={styles.artwork}
    />
  );

  return (
    <View style={styles.overlay}>
      <Pressable
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        onPress={dismiss}
        style={styles.backdrop}
      />
      <Animated.View
        accessibilityLabel={appOpenPopupCopy.modalLabel}
        accessibilityRole="alert"
        style={[
          styles.card,
          {
            aspectRatio: isDesktop
              ? CARD_ASPECT_RATIO_DESKTOP
              : CARD_ASPECT_RATIO_MOBILE,
            maxWidth: isDesktop
              ? CARD_MAX_WIDTH_DESKTOP
              : CARD_MAX_WIDTH_MOBILE,
            opacity: entrance,
            transform: [
              {
                scale: entrance.interpolate({
                  inputRange: [0, 1],
                  outputRange: [ENTRANCE_SCALE_FROM, 1],
                }),
              },
            ],
          },
        ]}
      >
        {destination ? (
          <Pressable
            accessibilityLabel={appOpenPopupCopy.openLabel}
            accessibilityRole="button"
            onPress={openDestination}
            style={styles.artworkPress}
          >
            {artwork}
          </Pressable>
        ) : (
          artwork
        )}
        <Pressable
          accessibilityLabel={appOpenPopupCopy.closeLabel}
          accessibilityRole="button"
          hitSlop={10}
          onPress={dismiss}
          style={styles.closeButton}
        >
          <Text style={styles.closeIcon}>✕</Text>
        </Pressable>
      </Animated.View>
    </View>
  );
}

function createAppOpenPopupStyles(colors: ThemeColors) {
  return StyleSheet.create({
    overlay: {
      alignItems: "center",
      bottom: 0,
      justifyContent: "center",
      left: 0,
      paddingHorizontal: spacing.lg,
      position: "absolute",
      right: 0,
      top: 0,
      zIndex: 110,
    },
    backdrop: {
      backgroundColor: "rgba(0, 0, 0, 0.6)",
      bottom: 0,
      left: 0,
      position: "absolute",
      right: 0,
      top: 0,
    },
    card: {
      backgroundColor: colors.card,
      borderRadius: 24,
      boxShadow: "0 18px 48px rgba(0, 0, 0, 0.28)",
      overflow: "hidden",
      width: "100%",
    },
    artworkPress: {
      height: "100%",
      width: "100%",
    },
    artwork: {
      height: "100%",
      width: "100%",
    },
    closeButton: {
      alignItems: "center",
      backgroundColor: colors.card,
      borderRadius: 999,
      height: 44,
      justifyContent: "center",
      position: "absolute",
      right: 12,
      top: 12,
      width: 44,
    },
    closeIcon: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 18,
      fontWeight: "600",
      lineHeight: 20,
    },
  });
}
