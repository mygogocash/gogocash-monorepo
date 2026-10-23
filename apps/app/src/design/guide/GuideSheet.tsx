import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { Modal, Platform, Pressable, ScrollView, StyleSheet, View, useWindowDimensions, type LayoutChangeEvent } from "react-native";
import Animated, { useAnimatedStyle, useSharedValue, withSpring, withTiming } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { scheduleOnRN } from "react-native-worklets";

import { ToastSheetSlot } from "@mobile/components/Toast";
import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import { useCopy } from "@mobile/i18n/useCopy";
import { X } from "@mobile/theme/icons";
import { motion } from "@mobile/theme/motion";
import { springConfig, timingConfig } from "@mobile/theme/reanimatedMotion";

import { GuideRoundButton } from "./GuideControls";
import { GText } from "./GuideText";
import { GUIDE_ROUND } from "./guideTokens";
import { useGuide } from "./useGuide";

/** A sheet closes on a short timed slide (not a spring), so it ends on a known schedule. */
export const GUIDE_SHEET_CLOSE_MS = motion.duration.base;

/**
 * Sheet (guide 6): white, 24 top corners, a 36×5 Line-strong handle, a 44
 * round close button, Dim 45% behind. With a title the close sits on the
 * title row; without one it sits alone on the right.
 *
 * Motion (founder option B, 2026-10-23): it slides up on the sheet spring
 * while the dim fades in, and slides down on a short timed exit before the
 * Modal goes. `onDismissed` fires once the sheet has fully left, on every
 * platform (on iOS after the Modal's own dismissal). Reduce Motion shows and
 * hides it at once.
 */
export function GuideSheet({
  centerTitle = false,
  children,
  fromTop,
  gap = 16,
  headGap,
  onClose,
  onDismissed,
  paddingBottom = 32,
  testID,
  title,
  visible,
}: {
  /** The title in the middle of its row, as the Missing orders pop-ups draw it. */
  centerTitle?: boolean;
  children: ReactNode;
  /** A tall sheet: its top edge sits this far from the top of the screen and the body scrolls. */
  fromTop?: number;
  gap?: number;
  /** Handle to title row, when it differs from `gap` (the sign-in sheet: 12, then 0 below). */
  headGap?: number;
  testID?: string;
  onClose: () => void;
  /** The sheet has fully left the screen after `visible` went false (every platform). */
  onDismissed?: () => void;
  paddingBottom?: number;
  title?: string;
  visible: boolean;
}) {
  const tc = useCopy();
  const g = useGuide();
  const insets = useSafeAreaInsets();
  const { height: screenHeight } = useWindowDimensions();
  const reducedMotion = useReducedMotion();
  const [mounted, setMounted] = useState(visible);
  const mountedRef = useRef(visible);
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  const aliveRef = useRef(true);
  const onDismissedRef = useRef(onDismissed);
  onDismissedRef.current = onDismissed;
  const panelHeight = useRef(0);
  const offset = useSharedValue(visible && !reducedMotion ? screenHeight : 0);
  const dimShown = useSharedValue(visible && reducedMotion ? 1 : 0);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  /** The exit finished: drop the Modal, unless the sheet was reopened or the screen is gone. */
  const finishExit = useCallback(() => {
    if (!aliveRef.current || visibleRef.current) return;
    mountedRef.current = false;
    setMounted(false);
    // iOS reports the Modal's own dismissal (onDismiss below); elsewhere this is the moment.
    if (Platform.OS !== "ios") onDismissedRef.current?.();
  }, []);

  useEffect(() => {
    if (visible) {
      mountedRef.current = true;
      setMounted(true);
      if (reducedMotion) {
        offset.value = 0;
        dimShown.value = 1;
        return;
      }
      offset.value = withSpring(0, springConfig("sheet"));
      dimShown.value = withTiming(1, timingConfig(motion.duration.base, "out"));
      return;
    }
    if (!mountedRef.current) return;
    const distance = panelHeight.current || screenHeight;
    if (reducedMotion) {
      offset.value = distance;
      dimShown.value = 0;
      finishExit();
      return;
    }
    dimShown.value = withTiming(0, timingConfig(GUIDE_SHEET_CLOSE_MS, "in"));
    offset.value = withTiming(distance, timingConfig(GUIDE_SHEET_CLOSE_MS, "in"), (finished) => {
      if (finished) scheduleOnRN(finishExit);
    });
    // Driven by `visible` and the motion setting only; the shared values and refs are stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, reducedMotion]);

  const dimStyle = useAnimatedStyle(() => ({ opacity: dimShown.value }));
  const panelStyle = useAnimatedStyle(() => ({ transform: [{ translateY: offset.value }] }));
  const onPanelLayout = (event: LayoutChangeEvent) => {
    panelHeight.current = event.nativeEvent.layout.height;
  };

  return (
    <Modal
      animationType="none"
      onDismiss={Platform.OS === "ios" ? () => (aliveRef.current && !visibleRef.current ? onDismissedRef.current?.() : undefined) : undefined}
      onRequestClose={onClose}
      transparent
      visible={mounted}
    >
      <View style={{ flex: 1, justifyContent: "flex-end" }}>
        <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: g.dim, pointerEvents: "none" }, dimStyle]} testID="guide-sheet-dim-layer" />
        {/* Tapping the dim area closes too; screen readers use the close button. */}
        <Pressable accessible={false} onPress={onClose} style={{ flex: 1 }} testID="guide-sheet-dim" />
        <Animated.View
          onLayout={onPanelLayout}
          style={[{
            backgroundColor: g.card,
            borderTopLeftRadius: 24,
            borderTopRightRadius: 24,
            gap,
            height: fromTop != null ? Math.max(0, screenHeight - fromTop) : undefined,
            paddingBottom: fromTop != null ? 0 : paddingBottom + insets.bottom,
            paddingHorizontal: 16,
            paddingTop: 8,
          }, panelStyle]}
          testID={testID ?? "guide-sheet-panel"}
        >
          <View
            style={{
              alignSelf: "center",
              backgroundColor: g.lineStrong,
              borderRadius: GUIDE_ROUND,
              height: 5,
              marginBottom: headGap != null ? headGap - gap : 0,
              width: 36,
            }}
            testID="guide-sheet-handle"
          />
          <View style={{ alignItems: "center", flexDirection: "row", justifyContent: title ? "space-between" : "flex-end" }}>
            {/* A centred title keeps a close-sized space on its left so it sits in the middle. */}
            {title && centerTitle ? <View style={{ width: 44 }} /> : null}
            {title ? (
              <GText accessibilityRole="header" bold size={16} style={centerTitle ? { flex: 1, textAlign: "center" } : undefined}>
                {title}
              </GText>
            ) : null}
            <GuideRoundButton accessibilityLabel={tc("Close")} icon={X} onPress={onClose} />
          </View>
          {fromTop != null ? (
            <ScrollView contentContainerStyle={{ gap, paddingBottom: paddingBottom + insets.bottom }} showsVerticalScrollIndicator={false} style={{ flex: 1 }}>
              {children}
            </ScrollView>
          ) : (
            children
          )}
          {/* A pop-up while the sheet is open sits just above its top edge, not behind the modal. */}
          {visible ? <ToastSheetSlot /> : null}
        </Animated.View>
      </View>
    </Modal>
  );
}
