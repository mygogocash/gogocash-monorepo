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

import type { DailyCheckinScheduleDay } from "@gogocash/contracts";

import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import { useCopy } from "@mobile/i18n/useCopy";
import { playHaptic } from "@mobile/lib/hapticMoment";
import { deviceUtcOffsetMinutes, formatQuestDailyResetTime } from "@mobile/quest/questDailyReset";
import { DAILY_REWARDS_COPY, DAILY_REWARDS_SHARED_COPY } from "@mobile/rewards/dailyCheckin/dailyCheckinCopy";
import { Text } from "@mobile/theme/AppText";
import { X } from "@mobile/theme/icons";
import { motion } from "@mobile/theme/motion";
import { springConfig, timingConfig } from "@mobile/theme/reanimatedMotion";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { v2Shape, v2Space, v2StatusTone, v2Surfaces } from "@mobile/theme/v2Tokens";

/*
 * "How Daily Rewards work" bottom sheet, opened from the card's (i) button.
 *
 * Every number is the server's: the schedule table is the response's own days
 * and cap, and the reset time is derived from the fixed Bangkok rollover for
 * this device's offset (00:00 in TH/VN, 01:00 in PH/SG/MY). No coupon lifetime
 * is stated, because the response does not carry one; the card shows the real
 * expiry date once a coupon exists.
 *
 * Motion and dismissal follow SortSheet: spring.sheet in, a quick timing out,
 * Reduce Motion snaps both; Android back, the scrim, the close button and a
 * swipe down on the grabber all close it. The drag lives on the grabber row
 * only, so the rules list keeps its own scroll.
 */

const DISMISS_DISTANCE = 80;
const DISMISS_VELOCITY = 0.8;
const CLOSE_SIZE = 44;

export type DailyRewardsRulesSheetProps = {
  readonly visible: boolean;
  readonly onClose: () => void;
  /** The server schedule, or null when it is not known (no table then). */
  readonly days: readonly DailyCheckinScheduleDay[] | null;
  readonly dailyPointCap: number | null;
  /** Day 7 currently includes the free-withdrawal coupon. */
  readonly couponOffered: boolean;
  /** The optional ad boost is offered to this member on this device. */
  readonly boostOffered: boolean;
};

export function DailyRewardsRulesSheet({
  visible,
  onClose,
  days,
  dailyPointCap,
  couponOffered,
  boostOffered,
}: DailyRewardsRulesSheetProps) {
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const meta = v2StatusTone(colors, "neutral").fg;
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

  if (!mounted) return null;

  const heading = tc(DAILY_REWARDS_COPY.rulesTitle);
  const resetTime = formatQuestDailyResetTime(deviceUtcOffsetMinutes());
  const rules: string[] = [
    ...(dailyPointCap !== null ? [tc(DAILY_REWARDS_COPY.rulesCap, { cap: dailyPointCap })] : []),
    ...(resetTime ? [tc(DAILY_REWARDS_COPY.rulesReset, { time: resetTime })] : []),
    tc(DAILY_REWARDS_COPY.rulesStreak),
    tc(DAILY_REWARDS_COPY.rulesNotCash),
    tc(DAILY_REWARDS_COPY.rulesNoRanking),
    ...(couponOffered
      ? [
          tc(DAILY_REWARDS_COPY.rulesCoupon),
          tc(DAILY_REWARDS_COPY.rulesCouponPhone),
          tc(DAILY_REWARDS_COPY.rulesCouponGoGoPass),
        ]
      : []),
    ...(boostOffered ? [tc(DAILY_REWARDS_COPY.rulesBoost)] : []),
  ];

  return (
    <Modal animationType="none" onRequestClose={onClose} statusBarTranslucent transparent visible>
      <View style={styles.root}>
        <Pressable
          accessibilityLabel={tc(DAILY_REWARDS_SHARED_COPY.close)}
          accessibilityRole="button"
          onPress={onClose}
          style={StyleSheet.flatten([styles.scrim, { backgroundColor: surfaces.scrim }])}
          testID="daily-rewards-rules-scrim"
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
              maxHeight: Math.round(windowHeight * 0.85),
              paddingBottom: insets.bottom + v2Space.md,
            },
            sheetStyle,
          ]}
          testID="daily-rewards-rules-sheet"
        >
          <View {...panResponder.panHandlers} style={styles.dragZone}>
            <View
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
              style={[styles.grabber, { backgroundColor: colors.border }]}
            />
            <View style={styles.titleRow}>
              <Text accessibilityRole="header" style={[styles.title, { color: surfaces.inkStrong }]}>
                {heading}
              </Text>
              <Pressable
                accessibilityLabel={tc(DAILY_REWARDS_SHARED_COPY.close)}
                accessibilityRole="button"
                onPress={onClose}
                style={styles.close}
                testID="daily-rewards-rules-close"
              >
                <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
                  <X color={colors.ink} size={20} />
                </View>
              </Pressable>
            </View>
          </View>
          <ScrollView contentContainerStyle={styles.body} showsVerticalScrollIndicator={false}>
            {days && days.length > 0 ? (
              <View style={styles.section}>
                <Text accessibilityRole="header" style={[styles.sectionTitle, { color: surfaces.inkStrong }]}>
                  {tc(DAILY_REWARDS_COPY.rulesScheduleHeading)}
                </Text>
                <View accessibilityRole="list" style={[styles.table, { borderColor: surfaces.borderSubtle }]}>
                  {days.map((day, index) => (
                    <View
                      key={day.day}
                      role="listitem"
                      style={[
                        styles.tableRow,
                        index > 0 ? { borderTopColor: surfaces.borderSubtle, borderTopWidth: 1 } : null,
                      ]}
                      testID={`daily-rewards-rules-day-${day.day}`}
                    >
                      <Text style={[styles.rowLabel, { color: colors.ink }]}>
                        {tc(DAILY_REWARDS_COPY.rulesDay, { day: day.day })}
                      </Text>
                      <Text style={[styles.rowValue, { color: surfaces.inkStrong }]}>
                        {day.reward === "points_and_withdraw_fee_waiver" && couponOffered
                          ? tc(DAILY_REWARDS_COPY.rulesDayPointsVoucher, { points: day.points })
                          : tc(DAILY_REWARDS_COPY.rulesDayPoints, { points: day.points })}
                      </Text>
                    </View>
                  ))}
                </View>
              </View>
            ) : null}
            <View accessibilityRole="list" style={styles.rules}>
              {rules.map((rule) => (
                <View key={rule} role="listitem" style={styles.ruleRow}>
                  <View
                    accessibilityElementsHidden
                    importantForAccessibility="no-hide-descendants"
                    style={[styles.bullet, { backgroundColor: meta }]}
                  />
                  <Text style={[styles.ruleText, { color: colors.ink }]}>{rule}</Text>
                </View>
              ))}
            </View>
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
  dragZone: {
    paddingHorizontal: v2Space.gutter,
  },
  grabber: {
    alignSelf: "center",
    width: 36,
    height: 4,
    borderRadius: v2Shape.pill,
    marginBottom: v2Space.xs,
  },
  titleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: v2Space.xs,
  },
  title: {
    flex: 1,
    fontSize: 20,
    lineHeight: 26,
    fontWeight: "700",
  },
  close: {
    width: CLOSE_SIZE,
    height: CLOSE_SIZE,
    alignItems: "center",
    justifyContent: "center",
  },
  body: {
    gap: v2Space.md,
    paddingHorizontal: v2Space.gutter,
    paddingTop: v2Space.xs,
  },
  section: {
    gap: v2Space.xs,
  },
  sectionTitle: {
    fontSize: 15,
    lineHeight: 22,
    fontWeight: "700",
  },
  table: {
    borderWidth: 1,
    borderRadius: v2Shape.tile,
    overflow: "hidden",
  },
  tableRow: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: v2Space.sm,
    paddingHorizontal: v2Space.sm,
    paddingVertical: v2Space.xxs,
  },
  rowLabel: {
    fontSize: 15,
    lineHeight: 22,
    fontWeight: "500",
  },
  rowValue: {
    flexShrink: 1,
    textAlign: "right",
    fontSize: 15,
    lineHeight: 22,
    fontWeight: "700",
  },
  rules: {
    gap: v2Space.sm,
  },
  ruleRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: v2Space.xs,
  },
  bullet: {
    width: 6,
    height: 6,
    borderRadius: 3,
    marginTop: 8,
  },
  ruleText: {
    flex: 1,
    fontSize: 15,
    lineHeight: 22,
  },
});
