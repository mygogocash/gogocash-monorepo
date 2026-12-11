import { Link } from "expo-router";
import { Pressable, StyleSheet, View } from "react-native";

import { MotionPressable } from "@mobile/components/MotionPressable";
import { QuestCoinIcon } from "@mobile/components/QuestCoinIcon";
import { useCopy } from "@mobile/i18n/useCopy";
import { pickThemed, type ThemeColors } from "@mobile/theme/colorPalettes";
import { Text } from "@mobile/theme/AppText";
import { motion } from "@mobile/theme/motion";
import { radii, spacing, typography } from "@mobile/theme/tokens";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";

import { DAILY_BONUS_COPY } from "./dailyBonusCopy";
import { isDailyBonusWatchable } from "./dailyBonusSession";
import { dailyBonusFilledSlotCount } from "./dailyBonusSlots";

/** `confirming`: the ad closed and the server's confirmation is awaited. */
export type DailyBonusCardPhase = "ready" | "playing" | "confirming";

export function DailyBonusCard({
  dailyCap,
  remainingToday,
  signedIn,
  playable = signedIn,
  phase = "ready",
  unavailable = false,
  onWatch,
}: {
  dailyCap: number;
  remainingToday: number | null;
  signedIn: boolean;
  playable?: boolean;
  phase?: DailyBonusCardPhase;
  unavailable?: boolean;
  onWatch?: () => void;
}) {
  const styles = useThemedStyles(createDailyBonusCardStyles);
  const tc = useCopy();
  const busy = phase !== "ready";
  const remainingKnown = remainingToday !== null;
  const atCap = remainingKnown && remainingToday <= 0;
  const pipCount = remainingKnown ? Math.min(Math.max(0, dailyCap), 8) : 0;
  const filled = remainingKnown
    ? Math.min(
        pipCount,
        dailyBonusFilledSlotCount({ remainingToday, dailyCap }),
      )
    : 0;
  const watchLabel =
    phase === "confirming"
      ? DAILY_BONUS_COPY.confirming
      : phase === "playing"
        ? DAILY_BONUS_COPY.loading
        : DAILY_BONUS_COPY.watch;
  const showWatch =
    Boolean(onWatch) &&
    isDailyBonusWatchable({
      playable,
      remainingToday,
      unavailable,
    });

  return (
    <View style={styles.card} testID="daily-bonus-card">
      <View style={styles.titleRow}>
        <QuestCoinIcon size={22} />
        <Text accessibilityRole="header" style={styles.title}>
          {tc(DAILY_BONUS_COPY.title)}
        </Text>
      </View>
      <Text style={styles.body}>
        {tc(DAILY_BONUS_COPY.body, { count: dailyCap })}
      </Text>
      {remainingKnown && playable && !unavailable ? (
        <View
          accessibilityLabel={
            atCap
              ? tc(DAILY_BONUS_COPY.cap)
              : tc(DAILY_BONUS_COPY.remaining, { remaining: remainingToday })
          }
          style={styles.slots}
          testID="daily-bonus-slots"
        >
          {Array.from({ length: pipCount }, (_, index) => (
            <View
              key={index}
              style={index < filled ? styles.slotFilled : styles.slotEmpty}
            />
          ))}
        </View>
      ) : null}
      {playable && remainingKnown && !unavailable ? (
        <Text style={styles.remaining}>
          {atCap
            ? tc(DAILY_BONUS_COPY.cap)
            : tc(DAILY_BONUS_COPY.remaining, { remaining: remainingToday })}
        </Text>
      ) : null}
      {unavailable ? (
        <Text style={styles.remaining}>{tc(DAILY_BONUS_COPY.unavailable)}</Text>
      ) : null}
      {showWatch ? (
        <MotionPressable
          accessibilityLabel={tc(watchLabel)}
          accessibilityRole="button"
          disabled={busy}
          hoverLift={!busy}
          {...(busy ? {} : { onPress: onWatch })}
          pressScale={busy ? 1 : motion.scale.press}
          style={styles.primaryAction}
        >
          <Text style={styles.primaryActionText}>{tc(watchLabel)}</Text>
        </MotionPressable>
      ) : null}
      {!signedIn && !unavailable ? (
        <Link asChild href="/login">
          <Pressable
            accessibilityLabel={tc(DAILY_BONUS_COPY.signIn)}
            accessibilityRole="link"
            style={styles.primaryAction}
          >
            <Text style={styles.primaryActionText}>
              {tc(DAILY_BONUS_COPY.signIn)}
            </Text>
          </Pressable>
        </Link>
      ) : null}
    </View>
  );
}

function createDailyBonusCardStyles(colors: ThemeColors) {
  return StyleSheet.create({
    card: {
      backgroundColor: pickThemed(colors, "#E8F6F1", "#1A3A32"),
      borderColor: pickThemed(colors, "#B7E0D2", "#2E5C50"),
      borderRadius: radii.md,
      borderWidth: 1,
      gap: spacing.sm,
      padding: spacing.md,
      width: "100%",
    },
    titleRow: {
      alignItems: "center",
      flexDirection: "row",
      gap: spacing.sm,
    },
    title: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 17,
      fontWeight: "700",
      lineHeight: 22,
    },
    body: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: "500",
      lineHeight: 20,
    },
    slots: {
      flexDirection: "row",
      gap: 8,
    },
    slotFilled: {
      backgroundColor: colors.primary,
      borderRadius: radii.chip,
      height: 10,
      width: 10,
    },
    slotEmpty: {
      backgroundColor: colors.disabledAction,
      borderRadius: radii.chip,
      height: 10,
      width: 10,
    },
    remaining: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: typography.caption,
      fontWeight: typography.captionWeight,
      lineHeight: typography.captionLineHeight,
    },
    primaryAction: {
      alignItems: "center",
      alignSelf: "flex-start",
      backgroundColor: colors.primary,
      borderRadius: radii.chip,
      justifyContent: "center",
      minHeight: 44,
      paddingHorizontal: 18,
    },
    primaryActionText: {
      color: colors.onPrimary,
      fontFamily: typography.family,
      fontSize: 17,
      fontWeight: "700",
    },
  });
}
