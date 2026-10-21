import { Image, StyleSheet, View } from "react-native";

import { MotionPressable } from "@mobile/components/MotionPressable";
import { useCopy } from "@mobile/i18n/useCopy";
import type { QuestListCard as QuestListCardData } from "@mobile/quest/questListMapper";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { radii, typography } from "@mobile/theme/tokens";
import { Text } from "@mobile/theme/AppText";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { questMediaAspectRatio, cutMoney2 } from "@gogocash/contracts";

/**
 * One live quest, as a card in the Quest tab list.
 *
 * Drawn to the design reviewed on 2026-09-02, which is the August quest-chooser
 * card unchanged. The reading order IS the design: artwork, TOTAL PRIZE (the
 * largest thing on the card), one grey intro line, a bar showing how far
 * through the quest window we are, the dates, then a single row carrying the
 * player's place on the left and Play on the right.
 *
 * The drawing is a 272pt-wide phone standing in for a ~375pt one, so every size
 * below is the drawn value multiplied by 375/272 and rounded. The factor is
 * recorded here rather than applied silently, because the next person comparing
 * this card to the drawing would otherwise find every number off by a third.
 */
const DESIGN_SCALE = 375 / 272;

const scaled = (drawn: number): number => Math.round(drawn * DESIGN_SCALE);

/** Visual pill height (26 drawn); the touch target around it is separate. */
const PLAY_PILL_HEIGHT = scaled(26);
/**
 * The drawing wraps the pill in a 36pt-tall hit area pulled back by a negative
 * margin so the row height does not change. Scaled that is 50pt, which clears
 * the 44pt minimum the design system fixes — the pill alone would be 36pt.
 */
const PLAY_HIT_HEIGHT = scaled(36);
const PLAY_HIT_INSET = scaled(6);

const TRACK_HEIGHT = scaled(6);
const TRACK_NOW_SIZE = scaled(11);
const TRACK_FLAG_SIZE = scaled(9);

/**
 * The card's shape, taken from the shared media registry.
 *
 * Resolved once when the module loads, which is why it must not be allowed to
 * throw: `questMediaAspectRatio` raises for an unregistered surface, and this
 * card renders inside the navigator — so the throw does not break one card, it
 * unmounts every screen in the app. That was seen happening when a stale
 * bundle held a contracts copy without the card slot.
 *
 * The fallback is the shape the slot itself declares, so a mismatch costs
 * nothing visually. `quest-card-aspect-ratio.test.ts` asserts the two agree, so
 * the duplicate cannot drift unnoticed.
 */
function resolveCardAspectRatio(): number {
  try {
    return questMediaAspectRatio("card");
  } catch {
    return 851 / 315;
  }
}

export const QUEST_CARD_ASPECT_RATIO = resolveCardAspectRatio();

/**
 * Prizes are whole baht in the quest payload, not minor units.
 *
 * Baht only, by operator call on 2026-09-02. The mapper drops any row in
 * another currency before it reaches here, so the symbol is always true of the
 * number beside it — there is no case where this prints ฿ over a total that
 * added up something else.
 */
function formatPrize(total: number): string {
  // #3106: whole baht, cut and never rounded up (4,999.99 is ฿4,999).
  return `฿${Math.trunc(cutMoney2(total)).toLocaleString("en-US")}`;
}

export type QuestListCardProps = {
  card: QuestListCardData;
  /** The player's place in THIS quest, already an ordinal ("4th"). */
  rankLabel?: string;
  onPress?: () => void;
};

export function QuestListCard({
  card,
  rankLabel,
  onPress,
}: QuestListCardProps) {
  const styles = useThemedStyles(createStyles);
  const tc = useCopy();

  // Only the artwork carries an explicit label. The card itself is named by
  // what is written on it — prize, intro, dates, Play — which is both more
  // useful than a fixed string and stops a screen reader announcing the same
  // label twice for one control.
  const bannerLabel = tc(
    card.kind === "sponsor" ? "Sponsor quest banner" : "GoGoQuest banner",
  );
  // Split on the placeholder so the rank stays bold wherever the translation
  // puts it — Thai and Vietnamese do not place it where English does.
  const [rankPrefix = "", rankSuffix = ""] =
    tc("You're {rank}").split("{rank}");
  const progressPercent = `${Math.round(card.windowProgress * 100)}%` as const;

  return (
    <MotionPressable
      accessibilityRole="button"
      onPress={onPress}
      style={styles.card}
    >
      <View style={styles.cover}>
        {card.bannerUri ? (
          <Image
            accessible
            accessibilityLabel={bannerLabel}
            source={{ uri: card.bannerUri }}
            style={styles.coverImage}
            resizeMode="cover"
          />
        ) : null}
      </View>

      <View style={styles.meta}>
        <View style={styles.prizeRow}>
          <Text style={styles.caption}>{tc("Total prize")}</Text>
          <Text style={styles.prizeValue}>{formatPrize(card.prizeTotal)}</Text>
        </View>

        {card.description ? (
          <Text style={styles.intro}>{card.description}</Text>
        ) : null}

        <View style={styles.track}>
          <View style={[styles.trackFill, { width: progressPercent }]} />
          <View style={[styles.trackNow, { left: progressPercent }]} />
          <View style={styles.trackFlag} />
        </View>

        {card.windowLabel ? (
          <Text style={styles.trackFoot}>{card.windowLabel}</Text>
        ) : null}

        <View style={styles.actionRow}>
          {rankLabel ? (
            <Text style={styles.you}>
              {rankPrefix}
              <Text style={styles.youRank}>{rankLabel}</Text>
              {rankSuffix}
            </Text>
          ) : (
            <View />
          )}
          <View style={styles.playHit}>
            <View style={styles.playPill}>
              <Text style={styles.playLabel}>{tc("Play")}</Text>
            </View>
          </View>
        </View>
      </View>
    </MotionPressable>
  );
}

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    card: {
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderRadius: scaled(14),
      borderWidth: 1,
      overflow: "hidden",
    },
    cover: {
      aspectRatio: QUEST_CARD_ASPECT_RATIO,
      // The drawing's cover sits on a deep green, so art that has not loaded
      // reads as a placeholder rather than a hole in the card.
      backgroundColor: "#0C3A2C",
      width: "100%",
    },
    coverImage: { height: "100%", width: "100%" },
    meta: {
      paddingBottom: scaled(11),
      paddingHorizontal: scaled(12),
      paddingTop: scaled(10),
    },
    prizeRow: {
      alignItems: "baseline",
      flexDirection: "row",
      gap: scaled(10),
      justifyContent: "space-between",
    },
    caption: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 15,
    },
    prizeValue: {
      // The drawing paints this #17A673 in light mode, which is not one of the
      // app's greens. `primaryDark` is the nearest real token (#00AA80 light,
      // and an exact match at #33D9AD in dark).
      color: colors.primaryDark,
      fontFamily: typography.family,
      fontSize: 28,
      // The drawing tightens this by -.02em; the app forbids negative letter
      // spacing in Expo text styles (typography parity), so it stays at zero.
      fontWeight: "800",
    },
    intro: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 15,
      lineHeight: scaled(14),
      marginTop: scaled(7),
    },
    track: {
      backgroundColor: colors.fieldMuted,
      borderColor: colors.border,
      borderRadius: radii.chip,
      borderWidth: 1,
      height: TRACK_HEIGHT,
      marginTop: scaled(9),
      position: "relative",
    },
    trackFill: {
      backgroundColor: colors.primary,
      borderRadius: radii.chip,
      bottom: 0,
      left: 0,
      position: "absolute",
      top: 0,
    },
    trackNow: {
      backgroundColor: colors.card,
      borderColor: colors.accent,
      borderRadius: radii.chip,
      borderWidth: 2,
      height: TRACK_NOW_SIZE,
      marginLeft: -TRACK_NOW_SIZE / 2,
      position: "absolute",
      top: (TRACK_HEIGHT - TRACK_NOW_SIZE) / 2,
      width: TRACK_NOW_SIZE,
    },
    trackFlag: {
      backgroundColor: colors.primaryDark,
      borderColor: colors.card,
      borderRadius: radii.chip,
      borderWidth: 2,
      height: TRACK_FLAG_SIZE,
      position: "absolute",
      right: -2,
      top: (TRACK_HEIGHT - TRACK_FLAG_SIZE) / 2,
      width: TRACK_FLAG_SIZE,
    },
    trackFoot: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 15,
      marginTop: scaled(6),
    },
    actionRow: {
      alignItems: "center",
      borderTopColor: colors.border,
      borderTopWidth: 1,
      flexDirection: "row",
      gap: scaled(10),
      justifyContent: "space-between",
      marginTop: scaled(9),
      paddingTop: scaled(7),
    },
    you: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 15,
    },
    youRank: { color: colors.ink, fontWeight: "700" },
    playHit: {
      alignItems: "center",
      height: PLAY_HIT_HEIGHT,
      justifyContent: "center",
      marginVertical: -PLAY_HIT_INSET,
    },
    playPill: {
      alignItems: "center",
      backgroundColor: colors.primary,
      borderRadius: radii.chip,
      height: PLAY_PILL_HEIGHT,
      justifyContent: "center",
      paddingHorizontal: scaled(13),
    },
    playLabel: {
      // DEVIATION from the drawing, and the only one: it puts near-black on the
      // green pill. `onPrimary` is white by founder call (2026-08-14, taken with
      // the contrast figures in hand) and every other green button in the app
      // carries it, so a lone near-black label here would read as a mistake.
      color: colors.onPrimary,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: "700",
    },
  });
