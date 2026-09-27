import type { CampaignUpdateItem } from "@gogocash/contracts";
import { useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";

import { SpringPressable } from "@mobile/components/SpringPressable";
import { StatusChip } from "@mobile/components/v2/StatusChip";
import { SurfaceCard } from "@mobile/components/v2/SurfaceCard";
import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import { useCopy } from "@mobile/i18n/useCopy";
import { Text } from "@mobile/theme/AppText";
import { motion } from "@mobile/theme/motion";
import { timingConfig } from "@mobile/theme/reanimatedMotion";
import { useTheme } from "@mobile/theme/ThemeProvider";
import {
  v2Shape,
  v2Space,
  v2StatusTone,
  v2Surfaces,
} from "@mobile/theme/v2Tokens";
import {
  resolveMessageTimestamp,
  resolveUpdateExpiry,
  updateCtaVisible,
  type UpdateExpiry,
} from "@mobile/screens/v2/activity/messages/activityMessagesModel";

/** Body lines before "Read more" (§10.3). */
const BODY_MAX_LINES = 6;
/** Copy this long, or with this many lines, collapses behind "Read more". */
const BODY_COLLAPSE_CHARS = 280;

function isLongUpdateBody(body: string): boolean {
  return body.length > BODY_COLLAPSE_CHARS || body.split("\n").length > BODY_MAX_LINES;
}

/*
 * One "GoGoCash updates" card (in-app support chat plan §10.3). Copy is the
 * server's, already in the member's language, rendered as plain text only.
 * An unread card is tinted and carries a labelled dot. An ended card is
 * dimmed by colour, not opacity: its title and body take the neutral status
 * ink (pinned at 4.5:1 or more on the card and on its tint), its chip reads
 * "Ended" and its button becomes "This offer has ended". `focused` (from `?focus=<id>`) draws a ring and flashes once; under
 * Reduce Motion the ring appears without the flash.
 */
export function UpdateCardV2({
  focused,
  item,
  locale,
  nowMs,
  onCtaPress,
}: {
  readonly focused: boolean;
  readonly item: CampaignUpdateItem;
  readonly locale: string;
  readonly nowMs: number;
  readonly onCtaPress: (item: CampaignUpdateItem) => void;
}) {
  const tc = useCopy();
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const caption = v2StatusTone(colors, "neutral").fg;
  const reducedMotion = useReducedMotion();
  const [expanded, setExpanded] = useState(false);
  const expiry = resolveUpdateExpiry(item, nowMs, locale);
  const ended = expiry.kind === "ended";
  const stamp = resolveMessageTimestamp(item.sent_at, nowMs, locale);
  const time =
    stamp.kind === "yesterday" ? tc("Yesterday") : stamp.kind === "none" ? "" : stamp.text;
  const long = isLongUpdateBody(item.body);

  const flash = useSharedValue(0);
  useEffect(() => {
    if (!focused || reducedMotion) {
      flash.value = 0;
      return;
    }
    flash.value = 1;
    flash.value = withTiming(0, timingConfig(motion.duration.scorePulse, "out"));
  }, [flash, focused, reducedMotion]);
  const flashStyle = useAnimatedStyle(() => ({ opacity: flash.value }));

  return (
    <SurfaceCard
      style={[
        styles.card,
        item.unread ? { backgroundColor: colors.primarySoft } : null,
        focused ? { borderColor: colors.primary, borderWidth: 2 } : null,
      ]}
      testID={`update-card-${item.id}`}
    >
      {focused ? (
        <Animated.View
          pointerEvents="none"
          style={[styles.flash, { backgroundColor: colors.primarySoft }, flashStyle]}
          testID={`update-card-${item.id}-focus`}
        />
      ) : null}
      <View style={styles.content}>
        <View style={styles.metaLine}>
          {item.unread ? (
            <View
              accessibilityLabel={tc("Unread")}
              accessible
              style={[styles.dot, { backgroundColor: colors.primary }]}
              testID={`update-card-${item.id}-unread`}
            />
          ) : null}
          {item.category === "promotional" ? (
            <StatusChip label={tc("Offer")} tone="info" testID={`update-card-${item.id}-offer`} />
          ) : null}
          <ExpiryChip expiry={expiry} testID={`update-card-${item.id}-expiry`} />
          <View style={styles.spacer} />
          {time ? (
            <Text numberOfLines={1} style={[styles.time, { color: caption }]}>
              {time}
            </Text>
          ) : null}
        </View>
        <Text style={[styles.title, { color: ended ? caption : surfaces.inkStrong }]}>
          {item.title}
        </Text>
        <Text
          numberOfLines={long && !expanded ? BODY_MAX_LINES : undefined}
          style={[styles.body, { color: ended ? caption : colors.ink }]}
        >
          {item.body}
        </Text>
        {long ? (
          <SpringPressable
            accessibilityLabel={expanded ? tc("Show less") : tc("Read more")}
            accessibilityRole="button"
            accessibilityState={{ expanded }}
            contentStyle={styles.readMore}
            onPress={() => setExpanded((value) => !value)}
            pressScale={motion.scale.subtlePress}
            style={styles.readMoreBox}
            testID={`update-card-${item.id}-read-more`}
          >
            <Text style={[styles.readMoreText, { color: v2StatusTone(colors, "success").fg }]}>
              {expanded ? tc("Show less") : tc("Read more")}
            </Text>
          </SpringPressable>
        ) : null}
        {ended ? (
          <Text
            style={[styles.endedNotice, { color: caption }]}
            testID={`update-card-${item.id}-ended`}
          >
            {tc("This offer has ended")}
          </Text>
        ) : updateCtaVisible(item, expiry) && item.cta ? (
          <SpringPressable
            accessibilityLabel={item.cta.label}
            accessibilityRole="button"
            contentStyle={[styles.cta, { backgroundColor: colors.primary }]}
            haptic="primaryPress"
            onPress={() => onCtaPress(item)}
            pressScale={motion.scale.press}
            testID={`update-card-${item.id}-cta`}
          >
            <Text numberOfLines={1} style={[styles.ctaText, { color: colors.onPrimaryDark }]}>
              {item.cta.label}
            </Text>
          </SpringPressable>
        ) : null}
      </View>
    </SurfaceCard>
  );
}

function ExpiryChip({
  expiry,
  testID,
}: {
  readonly expiry: UpdateExpiry;
  readonly testID: string;
}) {
  const tc = useCopy();
  switch (expiry.kind) {
    case "ends_on":
      return <StatusChip label={tc("Ends {date}", { date: expiry.date })} tone="neutral" testID={testID} />;
    case "ends_soon":
      return <StatusChip label={tc("Ends in under 1h")} tone="pending" testID={testID} />;
    case "ends_in_hours":
      return (
        <StatusChip
          label={tc("Ends in {count}h", { count: expiry.hours })}
          tone="pending"
          testID={testID}
        />
      );
    case "ended":
      return <StatusChip label={tc("Ended")} tone="neutral" testID={testID} />;
    default:
      return null;
  }
}

const styles = StyleSheet.create({
  card: {
    borderRadius: v2Shape.card,
  },
  // Rounded itself rather than clipping the card, which would clip its shadow.
  flash: {
    ...StyleSheet.absoluteFill,
    borderRadius: v2Shape.card - 2,
  },
  content: {
    gap: v2Space.xs,
    padding: v2Space.md,
  },
  metaLine: {
    alignItems: "center",
    flexDirection: "row",
    flexWrap: "wrap",
    gap: v2Space.xs,
  },
  dot: {
    borderRadius: 4,
    height: 8,
    width: 8,
  },
  spacer: {
    flex: 1,
  },
  time: {
    fontSize: 13,
    lineHeight: 18,
  },
  title: {
    fontSize: 17,
    fontWeight: "700",
    lineHeight: 24,
  },
  body: {
    fontSize: 15,
    lineHeight: 22,
  },
  readMoreBox: {
    alignSelf: "flex-start",
  },
  readMore: {
    justifyContent: "center",
    minHeight: 44,
  },
  readMoreText: {
    fontSize: 15,
    fontWeight: "600",
    lineHeight: 22,
  },
  endedNotice: {
    fontSize: 15,
    fontWeight: "600",
    lineHeight: 22,
    paddingVertical: v2Space.xs,
  },
  cta: {
    alignItems: "center",
    borderRadius: v2Shape.pill,
    justifyContent: "center",
    marginTop: v2Space.xxs,
    minHeight: 44,
    paddingHorizontal: v2Space.md,
  },
  ctaText: {
    fontSize: 15,
    fontWeight: "700",
    lineHeight: 20,
  },
});
