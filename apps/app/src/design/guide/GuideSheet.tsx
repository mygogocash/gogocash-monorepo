import { createContext, type ReactElement, type ReactNode, useCallback, useContext, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { Modal, Platform, Pressable, ScrollView, StyleSheet, View, useWindowDimensions, type LayoutChangeEvent } from "react-native";
import Animated, { useAnimatedStyle, useSharedValue, withSequence, withSpring, withTiming } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { scheduleOnRN } from "react-native-worklets";

import { ToastSheetSlot } from "@mobile/components/Toast";
import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import { useCopy } from "@mobile/i18n/useCopy";
import { X } from "@mobile/theme/icons";
import { motion } from "@mobile/theme/motion";
import { springConfig, timingConfig } from "@mobile/theme/reanimatedMotion";

import { GuideRoundButton } from "./GuideControls";
import { guideSheetOpenFrom } from "./guideSheetModel";
import { GText } from "./GuideText";
import { GUIDE_ROUND } from "./guideTokens";
import { useGuide } from "./useGuide";

export type GuideSheetProps = {
  /** The title in the middle of its row, as the Missing orders pop-ups draw it. */
  centerTitle?: boolean;
  children: ReactNode;
  /** A tall sheet: its top edge sits this far from the top of the screen and the body scrolls. */
  fromTop?: number;
  gap?: number;
  /** Handle to title row, when it differs from `gap` (the sign-in sheet: 12, then 0 below). */
  headGap?: number;
  /** A tall sheet with a search: "handled" lets a row tapped while typing act at once. */
  keyboardShouldPersistTaps?: "handled";
  testID?: string;
  onClose: () => void;
  /** The sheet has fully left the screen after `visible` went false (every platform). */
  onDismissed?: () => void;
  paddingBottom?: number;
  title?: string;
  visible: boolean;
};

/** A sheet closes on a short timed slide (not a spring), so it ends on a known schedule. */
export const GUIDE_SHEET_CLOSE_MS = motion.duration.base;

/** How long a presence keeps a removed sheet if no sheet inside reports its exit (a wrapper that drew none). */
const GUIDE_PRESENCE_FALLBACK_MS = GUIDE_SHEET_CLOSE_MS * 4;

type GuideSheetPresenceValue = { onExited: () => void; present: boolean };
const GuideSheetPresenceContext = createContext<GuideSheetPresenceValue | null>(null);

/**
 * For a sheet the screen closes by removing it (`{open ? <BankSheet/> : null}`):
 * wrap that conditional in this, and the sheet slides out instead of
 * vanishing. When the child goes, the last child stays on screen, frozen, and
 * the GuideSheet inside it (however deep) closes; once its exit ends the child
 * is dropped. Opening again after that mounts a fresh sheet, as before.
 */
export function GuideSheetPresence({ children }: { children: ReactElement | null | false | undefined }) {
  const live = children || null;
  const lastRef = useRef<ReactElement | null>(live);
  if (live) lastRef.current = live;
  const present = live !== null;
  const presentRef = useRef(present);
  presentRef.current = present;
  const [, drop] = useReducer((n: number) => n + 1, 0);
  const onExited = useCallback(() => {
    if (presentRef.current || lastRef.current === null) return;
    lastRef.current = null;
    drop();
  }, []);
  useEffect(() => {
    if (present || lastRef.current === null) return;
    const fallback = setTimeout(onExited, GUIDE_PRESENCE_FALLBACK_MS);
    return () => clearTimeout(fallback);
  }, [onExited, present]);
  const value = useMemo(() => ({ onExited, present }), [onExited, present]);
  const shown = live ?? lastRef.current;
  return shown ? <GuideSheetPresenceContext.Provider value={value}>{shown}</GuideSheetPresenceContext.Provider> : null;
}

/** The presence a sheet sits in, if any: for a sheet-like surface that animates its own exit. */
export function useGuideSheetPresence(): GuideSheetPresenceValue | null {
  return useContext(GuideSheetPresenceContext);
}

/**
 * A bottom sheet's motion, shared by GuideSheet and the sheets that draw their
 * own layout (the password sheet): mount, slide up on the sheet spring with the
 * dim fading in, and on close slide down on a timed exit, then unmount and
 * report `onDismissed` (and the presence, when the screen removed the sheet).
 * Spread `onModalDismiss` and `mounted` onto the Modal, `dimStyle` onto the dim
 * layer, and `panelStyle` / `onPanelLayout` onto the panel.
 */
export function useGuideSheetMotion({ onDismissed, visible: visibleProp }: { onDismissed?: () => void; visible: boolean }) {
  const { height: screenHeight } = useWindowDimensions();
  const reducedMotion = useReducedMotion();
  // Inside a GuideSheetPresence, a removed sheet keeps rendering while it closes.
  const presence = useContext(GuideSheetPresenceContext);
  const presenceRef = useRef(presence);
  presenceRef.current = presence;
  const visible = visibleProp && (presence?.present ?? true);
  const [mounted, setMounted] = useState(visible);
  const mountedRef = useRef(visible);
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  const aliveRef = useRef(true);
  const onDismissedRef = useRef(onDismissed);
  onDismissedRef.current = onDismissed;
  const panelHeight = useRef(0);
  // Each close gets a number; only the latest close's exit may end the sheet. An
  // earlier exit can finish late, after a reopen and a second close.
  const closeGeneration = useRef(0);
  // A closed sheet's panel waits below the screen; each opening starts from guideSheetOpenFrom.
  const offset = useSharedValue(reducedMotion ? 0 : screenHeight);
  const dimShown = useSharedValue(visible && reducedMotion ? 1 : 0);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  /** The sheet has fully left: tell the caller, and the presence (if any) that it may drop it. */
  const reportDismissed = () => {
    onDismissedRef.current?.();
    presenceRef.current?.onExited();
  };

  /** The exit finished: drop the Modal, unless the sheet was reopened, closed again since, or the screen is gone. */
  const finishExit = useCallback((generation: number) => {
    if (!aliveRef.current || visibleRef.current || generation !== closeGeneration.current) return;
    mountedRef.current = false;
    setMounted(false);
    // iOS reports the Modal's own dismissal (onDismiss below); elsewhere this is the moment.
    if (Platform.OS !== "ios") reportDismissed();
  }, []);

  useEffect(() => {
    if (visible) {
      // A sheet opening from closed starts below the screen; one reopened mid-exit carries on from where it is.
      const from = guideSheetOpenFrom({ mounted: mountedRef.current, panelHeight: panelHeight.current, windowHeight: screenHeight });
      mountedRef.current = true;
      setMounted(true);
      if (reducedMotion) {
        offset.value = 0;
        dimShown.value = 1;
        return;
      }
      offset.value =
        from === null
          ? withSpring(0, springConfig("sheet"))
          : withSequence(withTiming(from, { duration: 0 }), withSpring(0, springConfig("sheet")));
      dimShown.value = withTiming(1, timingConfig(motion.duration.base, "out"));
      return;
    }
    if (!mountedRef.current) return;
    const distance = panelHeight.current || screenHeight;
    closeGeneration.current += 1;
    const generation = closeGeneration.current;
    if (reducedMotion) {
      offset.value = distance;
      dimShown.value = 0;
      finishExit(generation);
      return;
    }
    dimShown.value = withTiming(0, timingConfig(GUIDE_SHEET_CLOSE_MS, "in"));
    offset.value = withTiming(distance, timingConfig(GUIDE_SHEET_CLOSE_MS, "in"), (finished) => {
      if (finished) scheduleOnRN(finishExit, generation);
    });
    // Driven by `visible` and the motion setting only; the shared values and refs are stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, reducedMotion]);

  const dimStyle = useAnimatedStyle(() => ({ opacity: dimShown.value }));
  const panelStyle = useAnimatedStyle(() => ({ transform: [{ translateY: offset.value }] }));
  const onPanelLayout = (event: LayoutChangeEvent) => {
    panelHeight.current = event.nativeEvent.layout.height;
  };

  return {
    dimStyle,
    mounted,
    onModalDismiss: Platform.OS === "ios" ? () => (aliveRef.current && !visibleRef.current ? reportDismissed() : undefined) : undefined,
    onPanelLayout,
    panelStyle,
    /** Whether the sheet is (still) meant to be open: false while it slides out. */
    visible,
  };
}

/** How long a sheet shown at once (Reduce Motion) waits for its area to fill the window before showing anyway. */
const FIRST_FRAME_FALLBACK_MS = 120;

/**
 * Reduce Motion shows a sheet at once, so nothing hides the Modal's first
 * frame, which Android lays out short of the screen and corrects a frame later
 * (device check, 2026-10-23: the sheet appeared about 75 dp high, then
 * dropped). Hold the sheet's area invisible until its layout fills the window,
 * or a short wait passes, so it never stays hidden. With motion on, the slide
 * from below the screen already covers that frame.
 */
function useSheetFirstFrame({ mounted, reducedMotion, windowHeight }: { mounted: boolean; reducedMotion: boolean; windowHeight: number }) {
  const [filled, setFilled] = useState(false);
  // Each opening waits for its own window.
  useEffect(() => {
    if (!mounted) setFilled(false);
  }, [mounted]);
  useEffect(() => {
    if (!reducedMotion || !mounted || filled) return;
    const timer = setTimeout(() => setFilled(true), FIRST_FRAME_FALLBACK_MS);
    return () => clearTimeout(timer);
  }, [filled, mounted, reducedMotion]);
  const onAreaLayout = (event: LayoutChangeEvent) => {
    if (event.nativeEvent.layout.height >= windowHeight - 1) setFilled(true);
  };
  return { hidden: reducedMotion && !filled, onAreaLayout };
}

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
  keyboardShouldPersistTaps,
  onClose,
  onDismissed,
  paddingBottom = 32,
  testID,
  title,
  visible: visibleProp,
}: GuideSheetProps) {
  const tc = useCopy();
  const g = useGuide();
  const insets = useSafeAreaInsets();
  const { height: screenHeight } = useWindowDimensions();
  const sheetMotion = useGuideSheetMotion({ onDismissed, visible: visibleProp });
  const reducedMotion = useReducedMotion();
  const firstFrame = useSheetFirstFrame({ mounted: sheetMotion.mounted, reducedMotion, windowHeight: screenHeight });

  return (
    <Modal
      animationType="none"
      // Android: the window is edge to edge from its first frame, as the panel's
      // inset padding assumes. Without these it became so a frame later, and a
      // sheet shown at once (Reduce Motion) jumped down into place.
      navigationBarTranslucent
      onDismiss={sheetMotion.onModalDismiss}
      onRequestClose={onClose}
      statusBarTranslucent
      transparent
      visible={sheetMotion.mounted}
    >
      {/* A sheet sliding out takes no taps: its buttons would act on a sheet the member already left. */}
      <View
        onLayout={firstFrame.onAreaLayout}
        style={{ flex: 1, justifyContent: "flex-end", opacity: firstFrame.hidden ? 0 : 1, pointerEvents: sheetMotion.visible ? "auto" : "none" }}
        testID="guide-sheet-root"
      >
        <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: g.dim, pointerEvents: "none" }, sheetMotion.dimStyle]} testID="guide-sheet-dim-layer" />
        {/* Tapping the dim area closes too; screen readers use the close button. */}
        <Pressable accessible={false} onPress={onClose} style={{ flex: 1 }} testID="guide-sheet-dim" />
        <Animated.View
          onLayout={sheetMotion.onPanelLayout}
          style={[{
            backgroundColor: g.card,
            borderTopLeftRadius: 24,
            borderTopRightRadius: 24,
            gap,
            height: fromTop != null ? Math.max(0, screenHeight - fromTop) : undefined,
            paddingBottom: fromTop != null ? 0 : paddingBottom + insets.bottom,
            paddingHorizontal: 16,
            paddingTop: 8,
          }, sheetMotion.panelStyle]}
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
            <ScrollView
              contentContainerStyle={{ gap, paddingBottom: paddingBottom + insets.bottom }}
              keyboardShouldPersistTaps={keyboardShouldPersistTaps}
              showsVerticalScrollIndicator={false}
              style={{ flex: 1 }}
            >
              {children}
            </ScrollView>
          ) : (
            children
          )}
          {/* A pop-up while the sheet is open sits just above its top edge, not behind the modal. */}
          {sheetMotion.visible ? <ToastSheetSlot /> : null}
        </Animated.View>
      </View>
    </Modal>
  );
}
