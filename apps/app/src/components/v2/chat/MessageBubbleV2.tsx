import { useEffect, type ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";

import { SpringPressable } from "@mobile/components/SpringPressable";
import {
  CHAT_BUBBLE_MAX_WIDTH,
  CHAT_GROUP_GAP,
  CHAT_ITEM_GAP,
  chatSurfaces,
} from "@mobile/components/v2/chat/chatTokens";
import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import { useCopy } from "@mobile/i18n/useCopy";
import { Text } from "@mobile/theme/AppText";
import { AlertCircle, Check, Clock3, ExternalLink } from "@mobile/theme/icons";
import { motion } from "@mobile/theme/motion";
import { timingConfig } from "@mobile/theme/reanimatedMotion";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { v2Shape, v2Space, v2StatusTone } from "@mobile/theme/v2Tokens";

/** `waiting`: not sent yet, held behind an earlier message that failed. */
export type ChatBubbleDelivery = "sending" | "waiting" | "sent" | "seen" | "failed";

export type ChatBubbleLink = { readonly url: string; readonly domain: string };

/** A bubble's new-arrival motion: 150ms, no spring (plan §10.9). */
const APPEAR_MS = 150;
const APPEAR_RISE = 8;

/**
 * Entrance for a row that arrived after the thread opened: outgoing rises 8dp
 * and fades in, incoming only fades. Nothing moves under Reduce Motion or for
 * rows that were already there when the thread opened.
 */
export function useChatAppear(appear: boolean, rise: boolean) {
  const reducedMotion = useReducedMotion();
  const animate = appear && !reducedMotion;
  const progress = useSharedValue(animate ? 0 : 1);
  useEffect(() => {
    if (!animate) return;
    progress.value = withTiming(1, timingConfig(APPEAR_MS, "out"));
  }, [animate, progress]);
  return useAnimatedStyle(() => ({
    opacity: progress.value,
    transform: [{ translateY: rise ? (1 - progress.value) * APPEAR_RISE : 0 }],
  }));
}

/*
 * One support-thread bubble (plan §10.4): radius 16, no tail, padding 12/8,
 * body 15/22, the Bangkok time inline at the bottom right. Outgoing sits on the
 * brand tint; incoming on the page with a 1dp hairline. Text only — no
 * markdown, no HTML — and the only links are the gogocash.co buttons the model
 * extracted, each naming its domain. The whole bubble reads as one label.
 */
export function MessageBubbleV2({
  accessibilityLabel,
  appear = false,
  children,
  delivery,
  failureReason,
  groupStart,
  links = [],
  onOpenLink,
  onPressFailed,
  showSeen = false,
  side,
  testID,
  text,
  time,
}: {
  readonly accessibilityLabel: string;
  readonly appear?: boolean;
  /** Actions under the bubble (e.g. the coupon help links). */
  readonly children?: ReactNode;
  readonly delivery: ChatBubbleDelivery | null;
  /** Already translated; shown under "Not sent · Tap to retry". */
  readonly failureReason?: string | null;
  readonly groupStart: boolean;
  readonly links?: readonly ChatBubbleLink[];
  readonly onOpenLink?: (link: ChatBubbleLink) => void;
  readonly onPressFailed?: () => void;
  readonly showSeen?: boolean;
  readonly side: "out" | "in";
  readonly testID?: string;
  readonly text: string;
  readonly time: string;
}) {
  const tc = useCopy();
  const { colors } = useTheme();
  const chat = chatSurfaces(colors);
  const danger = v2StatusTone(colors, "danger").fg;
  const outgoing = side === "out";
  const appearStyle = useChatAppear(appear, outgoing);

  return (
    <Animated.View
      style={[
        styles.row,
        outgoing ? styles.rowOut : styles.rowIn,
        { marginTop: groupStart ? CHAT_GROUP_GAP : CHAT_ITEM_GAP },
        appearStyle,
      ]}
      testID={testID}
    >
      <View
        accessibilityLabel={accessibilityLabel}
        accessible
        style={[
          styles.bubble,
          outgoing
            ? { backgroundColor: chat.outgoing }
            : { backgroundColor: chat.incoming, borderColor: chat.incomingBorder, borderWidth: 1 },
        ]}
      >
        <Text selectable style={[styles.body, { color: chat.text }]}>
          {text}
        </Text>
        <View style={styles.meta}>
          <Text style={[styles.time, { color: chat.timestamp }]}>{time}</Text>
          {outgoing ? (
            <DeliveryMark
              color={chat.timestamp}
              danger={danger}
              delivery={delivery}
              seenLabel={tc("Seen")}
              showSeen={showSeen}
              testID={testID ? `${testID}-delivery` : undefined}
            />
          ) : null}
        </View>
      </View>
      {links.map((link) => (
        <SpringPressable
          accessibilityLabel={tc("Open {domain}", { domain: link.domain })}
          accessibilityRole="link"
          contentStyle={[styles.link, { borderColor: chat.incomingBorder }]}
          key={link.url}
          onPress={() => onOpenLink?.(link)}
          pressScale={motion.scale.subtlePress}
        >
          <View accessibilityElementsHidden aria-hidden importantForAccessibility="no-hide-descendants">
            <ExternalLink color={v2StatusTone(colors, "success").fg} size={16} weight="bold" />
          </View>
          <Text numberOfLines={1} style={[styles.linkText, { color: v2StatusTone(colors, "success").fg }]}>
            {link.domain}
          </Text>
        </SpringPressable>
      ))}
      {children}
      {delivery === "failed" ? (
        <SpringPressable
          accessibilityHint={failureReason ?? undefined}
          accessibilityLabel={tc("Not sent · Tap to retry")}
          accessibilityRole="button"
          contentStyle={styles.failed}
          onPress={onPressFailed}
          pressScale={motion.scale.subtlePress}
          testID={testID ? `${testID}-failed` : undefined}
        >
          <View style={styles.failedLine}>
            <View accessibilityElementsHidden aria-hidden importantForAccessibility="no-hide-descendants">
              <AlertCircle color={danger} size={16} weight="fill" />
            </View>
            <Text style={[styles.failedText, { color: danger }]}>{tc("Not sent · Tap to retry")}</Text>
          </View>
          {failureReason ? (
            <Text style={[styles.reason, { color: chat.timestamp }]}>{failureReason}</Text>
          ) : null}
        </SpringPressable>
      ) : null}
    </Animated.View>
  );
}

function DeliveryMark({
  color,
  danger,
  delivery,
  seenLabel,
  showSeen,
  testID,
}: {
  readonly color: string;
  readonly danger: string;
  readonly delivery: ChatBubbleDelivery | null;
  readonly seenLabel: string;
  readonly showSeen: boolean;
  readonly testID?: string;
}) {
  if (delivery === "seen" && showSeen) {
    return (
      <Text style={[styles.time, styles.seen, { color }]} testID={testID}>
        {seenLabel}
      </Text>
    );
  }
  const glyph =
    delivery === "sending" || delivery === "waiting" ? (
      <Clock3 color={color} size={13} weight="bold" />
    ) : delivery === "failed" ? (
      <AlertCircle color={danger} size={13} weight="fill" />
    ) : delivery ? (
      <Check color={color} size={13} weight="bold" />
    ) : null;
  if (!glyph) return null;
  // The bubble's own label already says the delivery state.
  return (
    <View
      accessibilityElementsHidden
      aria-hidden
      importantForAccessibility="no-hide-descendants"
      testID={testID}
    >
      {glyph}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    gap: v2Space.xxs,
    paddingHorizontal: v2Space.gutter,
  },
  rowOut: {
    alignItems: "flex-end",
  },
  rowIn: {
    alignItems: "flex-start",
  },
  bubble: {
    borderRadius: v2Shape.card,
    maxWidth: CHAT_BUBBLE_MAX_WIDTH,
    minHeight: 44,
    paddingHorizontal: v2Space.sm,
    paddingVertical: v2Space.xs,
  },
  body: {
    fontSize: 15,
    lineHeight: 22,
  },
  meta: {
    alignItems: "center",
    alignSelf: "flex-end",
    flexDirection: "row",
    gap: v2Space.xxs,
    marginTop: 2,
  },
  time: {
    fontSize: 13,
    lineHeight: 18,
  },
  seen: {
    fontWeight: "600",
  },
  link: {
    alignItems: "center",
    borderRadius: v2Shape.pill,
    borderWidth: 1,
    flexDirection: "row",
    gap: v2Space.xxs,
    maxWidth: 280,
    minHeight: 44,
    paddingHorizontal: v2Space.sm,
  },
  linkText: {
    flexShrink: 1,
    fontSize: 15,
    fontWeight: "600",
    lineHeight: 22,
  },
  failed: {
    alignItems: "flex-end",
    justifyContent: "center",
    minHeight: 44,
  },
  failedLine: {
    alignItems: "center",
    flexDirection: "row",
    gap: v2Space.xxs,
  },
  failedText: {
    fontSize: 13,
    fontWeight: "600",
    lineHeight: 18,
  },
  reason: {
    fontSize: 13,
    lineHeight: 18,
    maxWidth: 280,
    textAlign: "right",
  },
});
