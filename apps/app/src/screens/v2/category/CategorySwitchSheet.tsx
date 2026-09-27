import { useEffect, useMemo, useRef, useState } from "react";
import {
  Modal,
  PanResponder,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
} from "react-native";
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import type { CategoryDirectoryCard } from "@mobile/account/directoryCatalogResource";
import {
  CategoryCircleGrid,
  type CategoryCircleItem,
} from "@mobile/components/v2/shops/CategoryCircle";
import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import { useCopy } from "@mobile/i18n/useCopy";
import { playHaptic } from "@mobile/lib/hapticMoment";
import { Text } from "@mobile/theme/AppText";
import { motion } from "@mobile/theme/motion";
import { springConfig, timingConfig } from "@mobile/theme/reanimatedMotion";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { v2Shape, v2Space, v2Surfaces } from "@mobile/theme/v2Tokens";

const DISMISS_DISTANCE = 80;
const DISMISS_VELOCITY = 0.8;
/** The grid scrolls inside the sheet past this share of the window. */
const MAX_GRID_SHARE = 0.6;

function sameCategory(a: string, b: string): boolean {
  return a.trim().toLocaleLowerCase() === b.trim().toLocaleLowerCase();
}

export type CategorySwitchSheetProps = {
  readonly visible: boolean;
  readonly cards: readonly CategoryDirectoryCard[];
  /** The category on screen; its circle is drawn selected. */
  readonly current: string;
  /** Called with the chosen category title (never the current one). */
  readonly onSelect: (category: string) => void;
  readonly onClose: () => void;
  readonly testID?: string;
};

/*
 * Category switcher (replaces the legacy CategoryAside and GoFood's
 * "Cuisines ▾" chip): a bottom sheet with a 3-column CategoryCircle grid, the
 * current category ringed. Choosing another one hands it to the screen, which
 * router.replace()s so the stack does not grow. Same sheet grammar as the kit
 * SortSheet (radius 24, grabber, spring.sheet in, quick timing out, Reduce
 * Motion snaps); Android back, the scrim and a swipe down on the header close
 * it. Kept mounted with visible=false so the exit can play.
 */
export function CategorySwitchSheet({
  visible,
  cards,
  current,
  onSelect,
  onClose,
  testID = "category-switch-sheet",
}: CategorySwitchSheetProps) {
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const tc = useCopy();
  const insets = useSafeAreaInsets();
  const { height: windowHeight } = useWindowDimensions();
  const reducedMotion = useReducedMotion();
  const [mounted, setMounted] = useState(visible);
  const offset = useSharedValue(visible ? 0 : windowHeight);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const wasVisible = useRef(false);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const opening = visible && !wasVisible.current;
    const closing = !visible && wasVisible.current;
    wasVisible.current = visible;
    if (!opening && !closing) return;
    if (closeTimer.current) {
      clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
    if (opening) {
      setMounted(true);
      if (reducedMotion) {
        offset.value = 0;
      } else {
        offset.value = windowHeight;
        offset.value = withSpring(0, springConfig("sheet"));
      }
      playHaptic("sheetOpen");
      return;
    }
    if (reducedMotion) {
      offset.value = windowHeight;
      setMounted(false);
      return;
    }
    offset.value = withTiming(windowHeight, timingConfig(motion.duration.base, "in"));
    closeTimer.current = setTimeout(() => {
      closeTimer.current = null;
      setMounted(false);
    }, motion.duration.base);
  }, [offset, reducedMotion, visible, windowHeight]);

  useEffect(
    () => () => {
      if (closeTimer.current) clearTimeout(closeTimer.current);
    },
    [],
  );

  const panResponder = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponder: (_event, gesture) =>
          gesture.dy > 4 && Math.abs(gesture.dy) > Math.abs(gesture.dx),
        onPanResponderMove: (_event, gesture) => {
          offset.value = Math.max(0, gesture.dy);
        },
        onPanResponderRelease: (_event, gesture) => {
          if (gesture.dy > DISMISS_DISTANCE || gesture.vy > DISMISS_VELOCITY) {
            onCloseRef.current();
            return;
          }
          offset.value = reducedMotion ? 0 : withSpring(0, springConfig("sheet"));
        },
        onPanResponderTerminate: () => {
          offset.value = reducedMotion ? 0 : withSpring(0, springConfig("sheet"));
        },
      }),
    [offset, reducedMotion],
  );

  const sheetStyle = useAnimatedStyle(
    () => ({ transform: [{ translateY: offset.value }] }),
    Platform.OS === "web" ? [] : undefined,
  );

  const items = useMemo<CategoryCircleItem[]>(
    () =>
      cards.map((card) => {
        const selected = sameCategory(card.title, current);
        return {
          id: card.title,
          label: tc(card.title),
          iconKey: card.iconKey,
          imageUri: card.imageUri,
          selected,
          onPress: () => {
            if (selected) {
              onCloseRef.current();
              return;
            }
            playHaptic("segmentChange");
            onSelect(card.title);
          },
          testID: `${testID}-option-${card.title}`,
        };
      }),
    [cards, current, onSelect, tc, testID],
  );

  if (!mounted) return null;

  const heading = tc("Browse by category");

  return (
    <Modal animationType="none" onRequestClose={onClose} statusBarTranslucent transparent visible>
      <View style={styles.root}>
        <Pressable
          accessibilityLabel={tc("Close")}
          accessibilityRole="button"
          onPress={onClose}
          style={[styles.scrim, { backgroundColor: surfaces.scrim }]}
          testID={`${testID}-scrim`}
        />
        <Animated.View
          {...({ role: "dialog" } as const)}
          accessibilityLabel={heading}
          accessibilityViewIsModal
          style={[
            styles.sheet,
            {
              backgroundColor: colors.card,
              borderColor: surfaces.borderSubtle,
              borderWidth: colors.isDark ? 1 : 0,
              paddingBottom: insets.bottom + v2Space.md,
            },
            sheetStyle,
          ]}
          testID={testID}
        >
          <View style={styles.header} {...panResponder.panHandlers}>
            <View
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
              style={[styles.grabber, { backgroundColor: colors.border }]}
            />
            <Text accessibilityRole="header" style={[styles.title, { color: surfaces.inkStrong }]}>
              {heading}
            </Text>
          </View>
          <ScrollView
            contentContainerStyle={styles.gridBox}
            showsVerticalScrollIndicator={false}
            style={{ maxHeight: windowHeight * MAX_GRID_SHARE }}
          >
            <CategoryCircleGrid
              columns={3}
              entranceKey="category:switch"
              items={items}
              testID={`${testID}-grid`}
            />
          </ScrollView>
        </Animated.View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    justifyContent: "flex-end",
  },
  scrim: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
  },
  sheet: {
    alignSelf: "center",
    width: "100%",
    maxWidth: 640,
    paddingTop: v2Space.xs,
    borderTopLeftRadius: v2Shape.sheet,
    borderTopRightRadius: v2Shape.sheet,
  },
  header: {
    paddingHorizontal: v2Space.gutter,
  },
  grabber: {
    alignSelf: "center",
    width: 36,
    height: 4,
    borderRadius: v2Shape.pill,
    marginBottom: v2Space.md,
  },
  title: {
    fontSize: 20,
    lineHeight: 26,
    fontWeight: "700",
    marginBottom: v2Space.md,
  },
  gridBox: {
    paddingBottom: v2Space.xs,
  },
});
