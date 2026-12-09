import { Image } from "expo-image";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  Linking,
  PanResponder,
  Platform,
  Pressable,
  StyleSheet,
  View,
  type AccessibilityActionEvent,
  type GestureResponderEvent,
  type PanResponderGestureState,
} from "react-native";
import Animated, {
  cancelAnimation,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withSequence,
  withSpring,
  withTiming,
} from "react-native-reanimated";

import {
  floatingWidgetBorderRadius,
  resolveFloatingWidgetAppearance,
  type FloatingWidget,
} from "@gogocash/contracts";

import { trackClientEvent } from "@mobile/analytics/bus";
import { safeHttpUrl } from "@mobile/api/safeHttpUrl";
import { resolveRemoteImageUri } from "@mobile/api/mediaUrl";
import { SpringPressable } from "@mobile/components/SpringPressable";
import { useSessionEntrance } from "@mobile/components/v2/useSessionEntrance";
import { isFloatingWidgetEnabled } from "@mobile/config/featureFlags";
import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import { useCopy } from "@mobile/i18n/useCopy";
import { useOpenCustomerV2Link } from "@mobile/navigation/useOpenCustomerV2Link";
import { useScreenFocused } from "@mobile/navigation/useScreenFocused";
import { X } from "@mobile/theme/icons";
import { motion } from "@mobile/theme/motion";
import { springConfig, timingConfig } from "@mobile/theme/reanimatedMotion";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { v2Shape, v2Surfaces } from "@mobile/theme/v2Tokens";

import { FLOATING_WIDGET_COPY } from "./floatingWidgetCopy";
import {
  FLOATING_WIDGET_CLOSE_HIT,
  FLOATING_WIDGET_MOTION_REST_MS,
  FLOATING_WIDGET_MOTION_RISE_MS,
  FLOATING_WIDGET_MOTION_SETTLE_MS,
  clampDragPoint,
  clampToBounds,
  defaultFloatingWidgetPlacement,
  claimFloatingWidgetView,
  floatingWidgetMotionTransform,
  hasUsableFloatingWidgetBounds,
  isFloatingWidgetTap,
  resolveFloatingWidgetImage,
  resolveFloatingWidgetTarget,
  shouldAutoplayFloatingWidget,
  shouldLoopFloatingWidgetMotion,
  snapToEdge,
  type FloatingWidgetBounds,
  type FloatingWidgetPlacement,
  type FloatingWidgetPoint,
  type FloatingWidgetPosition,
  type FloatingWidgetTarget,
} from "./floatingWidgetModel";
import {
  useAppActive,
  useFloatingWidget,
  useFloatingWidgetPrefs,
} from "./useFloatingWidget";

/** The × badge is 20dp to look at and 44dp to hit. */
const DISMISS_GLYPH = 20;
const DISMISS_HIT = FLOATING_WIDGET_CLOSE_HIT;
/** The glyph's centre sits this far inside the bubble's top-left corner, on its rim. */
const DISMISS_GLYPH_INSET = 8;
/**
 * Room around the bubble for the × hit box. Android delivers no touches
 * outside a parent's bounds, so the draggable frame contains the hit box
 * instead of letting it hang off the bubble.
 *
 * The hit box is centred on the bubble's square corner, not on the glyph, so
 * it reaches only 22dp into the bubble (about 9% of the disc) and a tap on
 * the artwork opens the widget instead of hiding it for the day. The glyph
 * stays wholly inside the hit box.
 */
const FRAME_PAD = DISMISS_HIT / 2;
/** Where the glyph starts inside the hit box, so it lands on the rim. */
const DISMISS_GLYPH_OFFSET = FRAME_PAD + DISMISS_GLYPH_INSET - DISMISS_GLYPH / 2;
const LIFT_SCALE = 1.06;
/** A second tap inside this window is the same tap bouncing: one open, one event. */
const OPEN_REPEAT_MS = 1_000;
const SHADOW_REST = "0 4px 12px rgba(0, 0, 0, 0.18)";
const SHADOW_LIFTED = "0 12px 28px rgba(0, 0, 0, 0.26)";
const isWeb = Platform.OS === "web";

export type HomeV2FloatingWidgetProps = {
  /**
   * The overlay frame in the same coordinate space the widget is mounted in
   * (the phone frame), computed by I-home: `top = headerBottom + 8`,
   * `bottom = overlayBottom`.
   */
  readonly bounds: FloatingWidgetBounds;
  /** A keyboard, the search overlay or a sheet is open. */
  readonly hidden?: boolean;
};

/**
 * Admin-configured floating widget on v2 Home (mobile and tablet only; I-home
 * mounts it in the v2 branch and never on desktop or the legacy shell).
 *
 * Renders nothing unless every gate passes: the build flag, an active widget
 * for the market (the server kill switch answers `{ widget: null }`), a link
 * that still resolves at tap time, a measured frame, not `hidden`, and not
 * dismissed earlier on the current Bangkok day. Nothing renders until the
 * device store has answered, so a dismissed widget never flashes.
 */
export function HomeV2FloatingWidget({
  bounds,
  hidden = false,
}: HomeV2FloatingWidgetProps) {
  const enabled = isFloatingWidgetEnabled();
  const widget = useFloatingWidget(enabled);
  const appearance = resolveFloatingWidgetAppearance(widget?.appearance);
  const sizedBounds = { ...bounds, size: appearance.size };
  const appActive = useAppActive();
  const prefs = useFloatingWidgetPrefs(widget?.id ?? null, appActive);
  const target = useMemo(
    () => (widget ? resolveFloatingWidgetTarget(widget.link) : null),
    [widget],
  );
  // The widget whose image failed to load: an empty bubble with a × looks broken, so it goes.
  const [failedWidgetId, setFailedWidgetId] = useState<string | null>(null);

  if (
    !enabled ||
    !widget ||
    !target ||
    hidden ||
    failedWidgetId === widget.id ||
    !prefs.ready ||
    prefs.dismissed ||
    !hasUsableFloatingWidgetBounds(sizedBounds)
  ) {
    return null;
  }

  return (
    <FloatingWidgetBubble
      appActive={appActive}
      bounds={sizedBounds}
      key={widget.id}
      onDismiss={prefs.dismiss}
      onImageError={() => setFailedWidgetId(widget.id)}
      onMoved={prefs.savePosition}
      savedPosition={prefs.position}
      target={target}
      widget={widget}
    />
  );
}

type FloatingWidgetBubbleProps = {
  readonly widget: FloatingWidget;
  /** Already resolved; the bubble is only mounted for a valid link. */
  readonly target: FloatingWidgetTarget;
  readonly bounds: FloatingWidgetBounds;
  readonly appActive: boolean;
  readonly savedPosition: FloatingWidgetPosition | null;
  readonly onDismiss: () => void;
  /** The image did not load; the parent hides the bubble rather than show it empty. */
  readonly onImageError?: () => void;
  readonly onMoved: (position: FloatingWidgetPosition) => void;
};

/**
 * The draggable bubble itself. A press of 6dp or less is a tap (the
 * `SpringPressable` fires); more movement lets the frame's PanResponder claim
 * the gesture in the capture phase, which cancels the press, so a drag never
 * opens the link. On release the bubble springs to the nearest side edge.
 */
export function FloatingWidgetBubble({
  widget,
  target,
  bounds,
  appActive,
  savedPosition,
  onDismiss,
  onImageError,
  onMoved,
}: FloatingWidgetBubbleProps) {
  const appearance = resolveFloatingWidgetAppearance(widget.appearance);
  const { size, shape, corner } = appearance;
  const frameDimensions = { width: size + FRAME_PAD, height: size + FRAME_PAD };
  const bubbleDimensions = { width: size, height: size };
  const artwork = shape === "artwork";
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const tc = useCopy();
  const reduced = useReducedMotion();
  const focused = useScreenFocused();
  const openLink = useOpenCustomerV2Link();
  const { style: entrance } = useSessionEntrance(
    "home:floating-widget",
    0,
    "pop",
  );

  // Desired = the member's last drop; placed = desired clamped to the frame.
  // Null is intentional: an unsaved widget keeps following admin corners.
  const desiredRef = useRef<FloatingWidgetPosition | null>(savedPosition);
  const [initial] = useState<FloatingWidgetPlacement>(
    () =>
      (savedPosition
        ? clampToBounds(savedPosition, { ...bounds, size })
        : defaultFloatingWidgetPlacement({ ...bounds, size }, corner)) ?? {
        side: "right",
        x: 0,
        y: 0,
      },
  );
  const placedRef = useRef<FloatingWidgetPlacement>(initial);
  const translateX = useSharedValue(initial.x);
  const translateY = useSharedValue(initial.y);
  const lift = useSharedValue(0);
  const phase = useSharedValue(0);
  const [lifted, setLifted] = useState(false);
  /*
   * Set when the current gesture became a drag. react-native-web fires
   * `onPress` from the DOM `click`, not from the responder system, so a mouse
   * drag that ends on the bubble still clicks it; this latch swallows that
   * press. Cleared at the start of every gesture (capture phase).
   */
  const draggedRef = useRef(false);
  /** Bubble corner at the lift, including the slop already travelled. */
  const dragStartRef = useRef<FloatingWidgetPoint>({ x: 0, y: 0 });
  /**
   * PanResponder zeroes dx/dy at the grant, so the distance travelled before
   * the drag was recognised is kept here; without it the bubble would trail
   * the finger by the slop.
   */
  const slopRef = useRef<FloatingWidgetPoint>({ x: 0, y: 0 });
  /** Device time of the last open, so a double tap pushes one screen and counts one click. */
  const lastOpenAtRef = useRef<number | null>(null);
  /** × already handled: taps that land before the bubble unmounts report nothing more. */
  const dismissedRef = useRef(false);

  const boundsRef = useRef(bounds);
  boundsRef.current = { ...bounds, size };
  const reducedRef = useRef(reduced);
  reducedRef.current = reduced;
  const onMovedRef = useRef(onMoved);
  onMovedRef.current = onMoved;

  useEffect(() => {
    if (claimFloatingWidgetView(widget.id)) {
      trackClientEvent("floating_widget_viewed", { widget_id: widget.id });
    }
  }, [widget.id]);

  // A new frame (rotation, a taller tab bar, the Flash Sale bar showing or
  // hiding) re-places the remembered side and height inside it.
  const { width, height, top, bottom } = bounds;
  useEffect(() => {
    desiredRef.current = savedPosition;
  }, [savedPosition]);
  useEffect(() => {
    const frame = { width, height, top, bottom, size };
    const next = desiredRef.current
      ? clampToBounds(desiredRef.current, frame)
      : defaultFloatingWidgetPlacement(frame, corner);
    if (!next) return;
    const previous = placedRef.current;
    placedRef.current = next;
    if (previous.x === next.x && previous.y === next.y) return;
    const still = reducedRef.current;
    translateX.value = still ? next.x : withSpring(next.x, springConfig("gentle"));
    translateY.value = still ? next.y : withSpring(next.y, springConfig("gentle"));
  }, [bottom, corner, height, savedPosition, size, top, translateX, translateY, width]);

  const loop = shouldLoopFloatingWidgetMotion({
    motion: widget.motion,
    reduced,
    focused,
    appActive,
  });
  useEffect(() => {
    if (!loop) {
      cancelAnimation(phase);
      phase.value = 0;
      return undefined;
    }
    phase.value = 0;
    phase.value = withRepeat(
      withSequence(
        withTiming(1, timingConfig(FLOATING_WIDGET_MOTION_RISE_MS, "standard")),
        withTiming(0, timingConfig(FLOATING_WIDGET_MOTION_SETTLE_MS, "standard")),
        // Holding at 0 is the rest between runs.
        withTiming(0, timingConfig(FLOATING_WIDGET_MOTION_REST_MS, "standard")),
      ),
      -1,
      false,
    );
    return () => cancelAnimation(phase);
  }, [loop, phase]);

  const panResponder = useMemo(() => {
    const isDrag = (
      _event: GestureResponderEvent,
      gesture: PanResponderGestureState,
    ) => {
      if (isFloatingWidgetTap(gesture.dx, gesture.dy)) return false;
      slopRef.current = { x: gesture.dx, y: gesture.dy };
      return true;
    };
    const settle = (
      _event: GestureResponderEvent,
      gesture: PanResponderGestureState,
    ) => {
      const still = reducedRef.current;
      setLifted(false);
      lift.value = still ? 0 : withSpring(0, springConfig("press"));
      const start = dragStartRef.current;
      const snapped = snapToEdge(
        { x: start.x + gesture.dx, y: start.y + gesture.dy },
        boundsRef.current,
      );
      if (!snapped) return;
      placedRef.current = snapped;
      desiredRef.current = { side: snapped.side, y: snapped.y };
      translateX.value = still
        ? snapped.x
        : withSpring(snapped.x, springConfig("snappy"));
      translateY.value = still
        ? snapped.y
        : withSpring(snapped.y, springConfig("snappy"));
      onMovedRef.current({ side: snapped.side, y: snapped.y });
    };
    return PanResponder.create({
      // Every touch-down starts a fresh gesture; never claims it.
      onStartShouldSetPanResponderCapture: () => {
        draggedRef.current = false;
        return false;
      },
      // The press starts on the bubble; only movement past the slop lifts it.
      onStartShouldSetPanResponder: () => false,
      onMoveShouldSetPanResponder: isDrag,
      onMoveShouldSetPanResponderCapture: isDrag,
      onPanResponderGrant: () => {
        draggedRef.current = true;
        dragStartRef.current = {
          x: placedRef.current.x + slopRef.current.x,
          y: placedRef.current.y + slopRef.current.y,
        };
        setLifted(true);
        lift.value = reducedRef.current
          ? 0
          : withSpring(1, springConfig("snappy"));
      },
      onPanResponderMove: (_event, gesture) => {
        const start = dragStartRef.current;
        const next = clampDragPoint(
          { x: start.x + gesture.dx, y: start.y + gesture.dy },
          boundsRef.current,
        );
        translateX.value = next.x;
        translateY.value = next.y;
      },
      onPanResponderRelease: settle,
      onPanResponderTerminate: settle,
      // Once lifted, the bubble keeps the gesture until the finger lifts.
      onPanResponderTerminationRequest: () => false,
    });
  }, [lift, translateX, translateY]);

  const frameStyle = useAnimatedStyle(
    () => ({
      transform: [
        { translateX: translateX.value - FRAME_PAD },
        { translateY: translateY.value - FRAME_PAD },
      ],
    }),
    isWeb ? [] : undefined,
  );
  const liftStyle = useAnimatedStyle(
    () => ({ transform: [{ scale: 1 + (LIFT_SCALE - 1) * lift.value }] }),
    isWeb ? [] : undefined,
  );
  const preset = widget.motion;
  const motionStyle = useAnimatedStyle(
    () => ({ transform: floatingWidgetMotionTransform(preset, phase.value) }),
    isWeb ? [preset] : undefined,
  );

  const image = resolveFloatingWidgetImage(widget, reduced);
  const imageUri = resolveRemoteImageUri(image.uri) ?? image.uri;
  const autoplay = shouldAutoplayFloatingWidget({
    animated: image.animated,
    reduced,
    focused,
    appActive,
  });

  const open = () => {
    if (draggedRef.current) {
      draggedRef.current = false;
      return;
    }
    const now = Date.now();
    const last = lastOpenAtRef.current;
    if (last !== null && now >= last && now - last < OPEN_REPEAT_MS) return;
    lastOpenAtRef.current = now;
    trackClientEvent("floating_widget_clicked", {
      widget_id: widget.id,
      destination_kind: target.kind,
    });
    if (target.kind === "app") {
      openLink(target.href);
      return;
    }
    const safeUrl = safeHttpUrl(target.url);
    if (safeUrl) {
      void Linking.openURL(safeUrl).catch(() => undefined);
    }
  };

  const dismiss = () => {
    if (dismissedRef.current) return;
    dismissedRef.current = true;
    trackClientEvent("floating_widget_dismissed", { widget_id: widget.id });
    onDismiss();
  };

  const onAccessibilityAction = (event: AccessibilityActionEvent) => {
    if (event.nativeEvent.actionName === "dismiss") dismiss();
  };

  return (
    <Animated.View
      style={[styles.frame, frameDimensions, frameStyle]}
      testID="home-v2-floating-widget"
      {...panResponder.panHandlers}
    >
      <Animated.View style={[styles.fill, frameDimensions, entrance]}>
        <Animated.View style={[styles.fill, frameDimensions, liftStyle]}>
          <Animated.View style={[styles.fill, frameDimensions, motionStyle]}>
            <SpringPressable
              accessibilityActions={[
                {
                  name: "dismiss",
                  label: tc(FLOATING_WIDGET_COPY.dismissAction),
                },
              ]}
              accessibilityLabel={widget.label}
              accessibilityRole="link"
              contentStyle={[
                styles.bubble,
                bubbleDimensions,
                {
                  borderRadius: floatingWidgetBorderRadius(appearance),
                  borderWidth: artwork ? 0 : 1,
                  backgroundColor: artwork ? "transparent" : colors.card,
                  borderColor: surfaces.borderSubtle,
                  boxShadow: artwork ? "none" : lifted ? SHADOW_LIFTED : SHADOW_REST,
                },
              ]}
              onAccessibilityAction={onAccessibilityAction}
              onPress={open}
              pressScale={motion.scale.subtlePress}
              style={[styles.bubbleSlot, bubbleDimensions]}
              testID="home-v2-floating-widget-open"
            >
              <Image
                accessible={false}
                autoplay={autoplay}
                contentFit={artwork ? "contain" : "cover"}
                onError={onImageError}
                source={{ uri: imageUri }}
                style={styles.image}
                testID="home-v2-floating-widget-image"
              />
            </SpringPressable>
            <Pressable
              accessibilityLabel={tc(FLOATING_WIDGET_COPY.dismiss)}
              accessibilityRole="button"
              onPress={dismiss}
              style={styles.dismissHit}
              testID="home-v2-floating-widget-dismiss"
            >
              <View
                accessibilityElementsHidden
                aria-hidden
                importantForAccessibility="no-hide-descendants"
                style={[
                  styles.dismissGlyph,
                  {
                    backgroundColor: surfaces.inkStrong,
                    borderColor: colors.card,
                  },
                ]}
                testID="home-v2-floating-widget-dismiss-glyph"
              >
                <X color={colors.card} size={12} weight="bold" />
              </View>
            </Pressable>
          </Animated.View>
        </Animated.View>
      </Animated.View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  // box-none: only the bubble and the × take touches; the transparent frame
  // padding never blocks Home behind it. PanResponder still sees gestures
  // that start on a child, because responder events pass through ancestors.
  frame: {
    position: "absolute",
    left: 0,
    top: 0,
    zIndex: 60,
    pointerEvents: "box-none",
  },
  fill: {
    pointerEvents: "box-none",
  },
  bubbleSlot: {
    position: "absolute",
    left: FRAME_PAD,
    top: FRAME_PAD,
  },
  bubble: {
    overflow: "hidden",
  },
  image: {
    width: "100%",
    height: "100%",
  },
  dismissHit: {
    position: "absolute",
    left: 0,
    top: 0,
    width: DISMISS_HIT,
    height: DISMISS_HIT,
    alignItems: "flex-start",
    justifyContent: "flex-start",
    paddingLeft: DISMISS_GLYPH_OFFSET,
    paddingTop: DISMISS_GLYPH_OFFSET,
  },
  dismissGlyph: {
    width: DISMISS_GLYPH,
    height: DISMISS_GLYPH,
    borderRadius: v2Shape.pill,
    borderWidth: 1.5,
    alignItems: "center",
    justifyContent: "center",
  },
});
