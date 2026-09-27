import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Animated,
  Linking,
  Pressable,
  StyleSheet,
  useWindowDimensions,
  View,
} from "react-native";
import { Image } from "expo-image";
import type { ImageLoadEventData } from "expo-image";

import type { AppOpenPopup } from "@gogocash/contracts";

import { safeHttpUrl } from "@mobile/api/safeHttpUrl";
import { getMobileEnv } from "@mobile/config/env";
import { fetchActiveAppOpenPopups } from "@mobile/features/appOpenPopup/appOpenPopupApi";
import {
  APP_OPEN_POPUP_CLOSE_INSET,
  appOpenPopupCardFrame,
  appOpenPopupCloseControl,
  appOpenPopupImageRatio,
  appOpenPopupTapFollowsResize,
} from "@mobile/features/appOpenPopup/appOpenPopupLayout";
import {
  appOpenPopupAutoDismissMs,
  resolveAppOpenPopupImageUri,
} from "@mobile/features/appOpenPopup/appOpenPopupMedia";
import { consumeAppOpenPopupSlot } from "@mobile/features/appOpenPopup/appOpenPopupSession";
import { getSharedSessionStore } from "@mobile/auth/sharedSessionStore";
import { resolveCatalogCountry } from "@mobile/i18n/regionCatalogFilter";
import { readStoredRegion } from "@mobile/i18n/regionStorage";
import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import { useLaunchRevealed } from "@mobile/launch/launchStore";
import {
  useConsentPromptBlockedByOthers,
  useConsentPromptBlocker,
} from "@mobile/pdpa/consentPromptBlockers";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { motion } from "@mobile/theme/motion";
import { Text } from "@mobile/theme/AppText";
import { spacing, typography } from "@mobile/theme/tokens";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";

export const appOpenPopupCopy = {
  modalLabel: "Promotion",
  closeLabel: "Close promotion",
  openLabel: "Open promotion",
} as const;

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
 * The card takes the SHAPE OF THE ARTWORK rather than a fixed frame — see
 * `appOpenPopupLayout` for the sizing rule and why it reserves what it does.
 *
 * Popups render one at a time in the server's `order`. `duration` "3"/"5"
 * auto-advances after that many seconds on screen; "until_close" waits. The
 * close control is present and live for ALL durations — a modal a user cannot
 * close is a trap.
 *
 * Never on top of another prompt: each popup waits for the Launch V2 reveal
 * and for every other consent blocker (the Terms notice, a sign-in screen, a
 * sheet) to clear before it first shows; once on screen it stays until closed.
 * The first-run consent alert, in turn, waits for this popup from mount until
 * the fetch settles with nothing (left) to show.
 */
export function AppOpenPopupModal() {
  const styles = useThemedStyles(createAppOpenPopupStyles);
  const reducedMotion = useReducedMotion();
  const { height: viewportHeight, width: viewportWidth } =
    useWindowDimensions();

  const [popups, setPopups] = useState<readonly AppOpenPopup[]>([]);
  /** The region read and the fetch are over (or this mount lost the slot). */
  const [settled, setSettled] = useState(false);
  const [index, setIndex] = useState(0);
  /** The popup (by index) that has been on screen; it stays up until closed. */
  const [shownIndex, setShownIndex] = useState<number | null>(null);
  /** Artwork width-over-height once expo-image reports it; null until then. */
  const [imageRatio, setImageRatio] = useState<number | null>(null);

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
        setSettled(true);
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
          setSettled(true);
        }
      } catch {
        if (active) {
          setPopups([]);
          setSettled(true);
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

  const imageUri = useMemo(
    () => (current ? resolveAppOpenPopupImageUri(current, viewportWidth) : ""),
    [current, viewportWidth],
  );
  const destination = current ? safeHttpUrl(current.link) : null;

  // The consent alert waits from mount until the fetch settles with nothing
  // to show, and while any popup still ahead can show. Android stacks this
  // popup's Dialog over the OS AlertDialog, so a fetch in flight must hold it.
  const showableAhead = useMemo(
    () =>
      popups
        .slice(index)
        .some((popup) => resolveAppOpenPopupImageUri(popup, viewportWidth) !== ""),
    [index, popups, viewportWidth],
  );
  const consentToken = useConsentPromptBlocker(!settled || showableAhead);
  // Its turn comes after the launch reveal and every OTHER prompt (the Terms
  // notice, a sign-in screen, a sheet); never its own hold above.
  const blockedByOthers = useConsentPromptBlockedByOthers(consentToken);
  const revealed = useLaunchRevealed();
  const visible = Boolean(
    current &&
      imageUri &&
      (shownIndex === index || (revealed && !blockedByOthers)),
  );
  // Latched per popup: once on screen it stays up until closed, even if a
  // later prompt (a Terms status re-poll) starts holding.
  useEffect(() => {
    if (visible) setShownIndex(index);
  }, [index, visible]);

  // A popup with no artwork at all is never rendered; move past it so the
  // popups after it still get their turn.
  useEffect(() => {
    if (current && !imageUri) {
      setIndex((previous) => (previous === index ? previous + 1 : previous));
    }
  }, [current, imageUri, index]);

  // The clock runs only while it is on screen, not while it waits its turn.
  useEffect(() => {
    if (!current || !visible) {
      return undefined;
    }
    const autoDismissMs = appOpenPopupAutoDismissMs(current.duration);
    if (autoDismissMs === null) {
      return undefined;
    }
    const timer = setTimeout(dismiss, autoDismissMs);
    return () => clearTimeout(timer);
  }, [current, dismiss, visible]);

  // Keyed on the URI, not on the popup: crossing the desktop breakpoint swaps
  // mobile artwork for desktop artwork under the SAME popup id, and a ratio
  // left over from the other file would shape the card for a picture that is
  // no longer on screen.
  useEffect(() => {
    setImageRatio(null);
  }, [imageUri]);

  const handleImageLoad = useCallback((event: ImageLoadEventData) => {
    setImageRatio(appOpenPopupImageRatio(event));
  }, []);

  const cardFrame = appOpenPopupCardFrame({
    imageRatio,
    viewportHeight,
    viewportWidth,
  });
  const closeControl = appOpenPopupCloseControl(viewportWidth);

  // When the artwork's true shape lands the card resizes around its centre, so
  // the close control moves — and for tall artwork the promo link takes over
  // the corner it left. Remember when that happened so a reach already in
  // flight cannot navigate the member out to the advertiser.
  const cardFrameKey = `${cardFrame.width}x${cardFrame.height}`;
  const lastCardFrameKey = useRef<string | null>(null);
  const cardResizedAt = useRef(0);
  useEffect(() => {
    if (
      lastCardFrameKey.current !== null &&
      lastCardFrameKey.current !== cardFrameKey
    ) {
      cardResizedAt.current = Date.now();
    }
    lastCardFrameKey.current = cardFrameKey;
  }, [cardFrameKey]);

  // Compositor-only entrance: opacity + scale, never layout or colour. Reduce
  // motion snaps straight to the end state (duration 0), per theme/motion.ts.
  const entrance = useRef(new Animated.Value(reducedMotion ? 1 : 0)).current;
  // Plays when the popup first shows, not while it waits its turn.
  const entranceKey = visible && current ? current.id : "";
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

  if (!current || !imageUri || !visible) {
    return null;
  }

  const openDestination = () => {
    if (appOpenPopupTapFollowsResize(Date.now(), cardResizedAt.current)) {
      return;
    }
    if (destination) {
      void Linking.openURL(destination).catch(() => undefined);
    }
    dismiss();
  };

  const artwork = (
    <Image
      accessibilityIgnoresInvertColors
      contentFit="contain"
      onLoad={handleImageLoad}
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
            height: cardFrame.height,
            opacity: entrance,
            transform: [
              {
                scale: entrance.interpolate({
                  inputRange: [0, 1],
                  outputRange: [ENTRANCE_SCALE_FROM, 1],
                }),
              },
            ],
            width: cardFrame.width,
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
          hitSlop={closeControl.hitSlop}
          onPress={dismiss}
          style={[
            styles.closeButton,
            { height: closeControl.size, width: closeControl.size },
          ]}
        >
          <Text
            style={[
              styles.closeIcon,
              {
                fontSize: closeControl.glyph,
                height: closeControl.lineHeight,
                lineHeight: closeControl.lineHeight,
                width: closeControl.glyph,
              },
            ]}
          >
            ✕
          </Text>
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
    },
    artworkPress: {
      height: "100%",
      width: "100%",
    },
    artwork: {
      height: "100%",
      width: "100%",
    },
    // Size and glyph come from `appOpenPopupCloseControl` at render, because
    // they differ by tier and this sheet never sees the viewport.
    closeButton: {
      alignItems: "center",
      backgroundColor: colors.card,
      borderRadius: 999,
      justifyContent: "center",
      position: "absolute",
      right: APP_OPEN_POPUP_CLOSE_INSET,
      top: APP_OPEN_POPUP_CLOSE_INSET,
    },
    // fontSize / lineHeight are per-tier, applied at render.
    closeIcon: {
      color: colors.ink,
      fontFamily: typography.family,
      fontWeight: "600",
      textAlign: "center",
    },
  });
}
