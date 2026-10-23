import { useEffect, useRef } from "react";
import { Animated, Modal, StyleSheet, useWindowDimensions, View, Pressable } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { GuideWebContent } from "@mobile/components/GuideWebContent";
import { MotionPressable } from "@mobile/components/MotionPressable";
import { openExternalUrl } from "@mobile/components/openExternalUrl";
import { mobileShellLayout } from "@mobile/design/webDesignParity";
import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import { useCopy } from "@mobile/i18n/useCopy";
import { X as XIcon } from "@mobile/theme/icons";
import { Text } from "@mobile/theme/AppText";
import { runFadeSlideTiming } from "@mobile/theme/animatedMotion";
import { pickThemed, type ThemeColors } from "@mobile/theme/colorPalettes";
import { motion } from "@mobile/theme/motion";
import { radii, spacing, typography } from "@mobile/theme/tokens";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";

/** How far the sheet/card travels during its fade-slide entrance. */
const VIEWER_SLIDE_OFFSET = 24;

/**
 * In-app Learn Center reader (owner decision 2026-08-15): guides open INSIDE
 * the app so members are not handed to a browser mid-task.
 *
 * - Phone/tablet: design B — a bottom sheet over the dimmed screen (the shape
 *   `CustomerLocaleRegionSheet` established), grabber + 26pt top corners.
 * - Desktop (`mobileShellLayout.desktopBreakpoint` and up): design C — a
 *   centered card with air on all sides.
 *
 * Both carry the approved escape hatch — an underlined "Open in browser" text
 * link — so a misbehaving page can never trap the reader. The body is
 * `GuideWebContent`: iframe on web, react-native-webview in the phone app.
 */
export function LearnCenterViewer({
  onClose,
  url,
}: {
  onClose: () => void;
  url: string;
}) {
  const styles = useThemedStyles(createLearnCenterViewerStyles);
  const tc = useCopy();
  const insets = useSafeAreaInsets();
  const reducedMotion = useReducedMotion();
  const { width } = useWindowDimensions();
  const isDesktop = width >= mobileShellLayout.desktopBreakpoint;

  const opacity = useRef(new Animated.Value(reducedMotion ? 1 : 0)).current;
  const translateY = useRef(
    new Animated.Value(reducedMotion ? 0 : VIEWER_SLIDE_OFFSET),
  ).current;
  useEffect(() => {
    runFadeSlideTiming({
      opacity,
      translateY,
      visible: true,
      durationIn: motion.duration.base,
      slideOffset: VIEWER_SLIDE_OFFSET,
      reducedMotion,
    }).start();
  }, [opacity, reducedMotion, translateY]);

  const title = tc("Learn Center");
  const escapeHatch = (
    <MotionPressable
      hoverLift={false}
      accessibilityRole="link"
      onPress={() => openExternalUrl(url)}
      style={styles.viewerEscapeHatch}
    >
      <Text style={styles.viewerEscapeLink}>{tc("Open in browser")}</Text>
    </MotionPressable>
  );
  const closeButton = (
    <MotionPressable
      accessibilityLabel={tc("Close guide")}
      accessibilityRole="button"
      onPress={onClose}
      pressScale={motion.scale.subtlePress}
      style={styles.viewerCloseButton}
    >
      <XIcon
        color={styles.viewerCloseIcon.color}
        size={18}
        strokeWidth={typography.iconStrokeWidth}
      />
    </MotionPressable>
  );

  return (
    // onRequestClose: Android routes hardware/gesture back exclusively here
    // while a Modal is visible — without it, back dead-ends (repo convention:
    // every other Modal passes it).
    <Modal
      animationType="none"
      onRequestClose={onClose}
      statusBarTranslucent
      transparent
      visible
    >
      <View style={[styles.viewerRoot, isDesktop ? styles.viewerRootDesktop : null]}>
        <Animated.View style={[styles.viewerScrimHolder, { opacity }]}>
          {/* The scrim is the dim behind the guide, not a control: it does not press. */}
          <Pressable
            accessibilityLabel={tc("Close guide")}
            accessibilityRole="button"
            onPress={onClose}
            style={styles.viewerScrim}
          />
        </Animated.View>

        {isDesktop ? (
          <Animated.View
            {...({ role: "dialog" } as const)}
            accessibilityLabel={title}
            style={[styles.viewerModalCard, { opacity, transform: [{ translateY }] }]}
          >
            <View style={styles.viewerHead}>
              <Text numberOfLines={1} style={styles.viewerTitle}>
                {title}
              </Text>
              {closeButton}
            </View>
            <View style={styles.viewerBody}>
              <GuideWebContent title={title} url={url} />
            </View>
            <View style={styles.viewerFoot}>{escapeHatch}</View>
          </Animated.View>
        ) : (
          <Animated.View
            {...({ role: "dialog" } as const)}
            accessibilityLabel={title}
            style={[
              styles.viewerSheet,
              { opacity, transform: [{ translateY }] },
              { paddingBottom: insets.bottom },
            ]}
          >
            <View style={styles.viewerGrabber} />
            <View style={styles.viewerHead}>
              <Text numberOfLines={1} style={styles.viewerTitle}>
                {title}
              </Text>
              {escapeHatch}
              {closeButton}
            </View>
            <View style={styles.viewerBody}>
              <GuideWebContent title={title} url={url} />
            </View>
          </Animated.View>
        )}
      </View>
    </Modal>
  );
}

function createLearnCenterViewerStyles(colors: ThemeColors) {
  return StyleSheet.create({
    viewerRoot: {
      flex: 1,
      justifyContent: "flex-end",
    },
    viewerRootDesktop: {
      alignItems: "center",
      justifyContent: "center",
      padding: spacing.lg,
    },
    viewerScrimHolder: {
      bottom: 0,
      left: 0,
      position: "absolute",
      right: 0,
      top: 0,
    },
    viewerScrim: {
      backgroundColor: "rgba(10, 20, 16, 0.45)",
      flex: 1,
    },
    viewerSheet: {
      backgroundColor: colors.card,
      borderTopLeftRadius: 26,
      borderTopRightRadius: 26,
      height: "88%",
      overflow: "hidden",
      width: "100%",
    },
    viewerModalCard: {
      backgroundColor: colors.card,
      borderRadius: 24,
      height: "86%",
      maxWidth: 720,
      overflow: "hidden",
      width: "100%",
    },
    viewerGrabber: {
      alignSelf: "center",
      backgroundColor: pickThemed(colors, "#D5DEDA", "rgba(255, 255, 255, 0.28)"),
      borderRadius: radii.chip,
      height: 5,
      marginBottom: spacing.xs,
      marginTop: spacing.sm,
      width: 44,
    },
    viewerHead: {
      alignItems: "center",
      flexDirection: "row",
      gap: spacing.sm,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm,
    },
    viewerTitle: {
      color: colors.ink,
      flex: 1,
      fontFamily: typography.family,
      fontSize: 20,
      fontWeight: typography.actionWeight,
    },
    viewerEscapeHatch: {
      justifyContent: "center",
      minHeight: 24,
    },
    viewerEscapeLink: {
      color: colors.link,
      fontFamily: typography.family,
      fontSize: typography.caption,
      textDecorationLine: "underline",
    },
    viewerCloseButton: {
      alignItems: "center",
      backgroundColor: pickThemed(colors, "#F0F3F2", "rgba(255, 255, 255, 0.12)"),
      borderRadius: radii.chip,
      height: 40,
      justifyContent: "center",
      width: 40,
    },
    viewerCloseIcon: {
      color: colors.ink,
    },
    viewerBody: {
      borderTopColor: colors.border,
      borderTopWidth: StyleSheet.hairlineWidth,
      flex: 1,
    },
    viewerFoot: {
      alignItems: "center",
      borderTopColor: colors.border,
      borderTopWidth: StyleSheet.hairlineWidth,
      paddingVertical: spacing.sm,
    },
  });
}
