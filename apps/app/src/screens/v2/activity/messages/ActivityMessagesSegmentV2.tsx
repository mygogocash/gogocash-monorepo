import type { CampaignUpdatesSummary } from "@gogocash/contracts";
import { useRouter } from "expo-router";
import { Image, StyleSheet, View } from "react-native";
import Animated from "react-native-reanimated";

import logoMarkImage from "../../../../../assets/nav/logo.png";
import type { ChatSummaryState } from "@mobile/chat/campaignUpdatesResource";
import { SpringPressable } from "@mobile/components/SpringPressable";
import { ShimmerBlock } from "@mobile/components/v2/ShimmerBlock";
import { SurfaceCard } from "@mobile/components/v2/SurfaceCard";
import { useSessionEntrance } from "@mobile/components/v2/useSessionEntrance";
import { useActiveLocale, useCopy } from "@mobile/i18n/useCopy";
import { Text } from "@mobile/theme/AppText";
import { AlertCircle, BadgeCheck, WifiOff } from "@mobile/theme/icons";
import { motion } from "@mobile/theme/motion";
import { getServiceTone } from "@mobile/theme/serviceColors";
import { useTheme } from "@mobile/theme/ThemeProvider";
import {
  v2Shape,
  v2Space,
  v2StatusTone,
  v2Surfaces,
} from "@mobile/theme/v2Tokens";
import {
  chatSurfaceHref,
  formatUnreadCount,
  isMessagesRowHidden,
  resolveMessageTimestamp,
  supportRowPreview,
  WALLET_SUPPORT_PATH,
  WALLET_UPDATES_PATH,
  type MessageTimestamp,
  type SupportChatSummary,
} from "@mobile/screens/v2/activity/messages/activityMessagesModel";

/*
 * The Messages segment of the v2 Activity tab (in-app support chat plan §10.2):
 * a pinned "GoGoCash updates" row, then the member's "GoGoCash Support" row.
 * Each row shows only when its surface is on; loading is a shimmer row per
 * visible row; a failure is one inline retry that never touches the Activity
 * segment. Counts and times are the server's; nothing is shown in their place.
 */
export function ActivityMessagesSegmentV2({
  onRetry,
  support,
  updates,
}: {
  readonly onRetry: () => void;
  readonly support: ChatSummaryState<SupportChatSummary>;
  readonly updates: ChatSummaryState<CampaignUpdatesSummary>;
}) {
  const tc = useCopy();
  const { colors } = useTheme();
  const entrance = useSessionEntrance("activity-messages-segment");
  const states = [updates, support].filter((state) => !isMessagesRowHidden(state));
  const failure = states.some((state) => state.kind === "error")
    ? "error"
    : states.some((state) => state.kind === "offline")
      ? "offline"
      : null;
  const loading = states.some((state) => state.kind === "loading");
  const hasRow = states.some((state) => state.kind === "ready");
  const updatesVisible = updates.kind === "ready" || updates.kind === "loading";
  const action = v2StatusTone(colors, "success").fg;

  return (
    <Animated.View style={[styles.stack, entrance.style]} testID="activity-messages">
      {hasRow || loading ? (
        <SurfaceCard style={styles.card}>
          {updates.kind === "ready" ? (
            <UpdatesRow summary={updates.data} />
          ) : updates.kind === "loading" ? (
            <MessagesRowSkeleton testID="activity-messages-updates-loading" />
          ) : null}
          {support.kind === "ready" ? (
            <SupportRow divider={updatesVisible} summary={support.data} />
          ) : support.kind === "loading" ? (
            <MessagesRowSkeleton testID="activity-messages-support-loading" />
          ) : null}
        </SurfaceCard>
      ) : null}
      {failure ? (
        <View
          accessibilityRole="alert"
          style={[styles.failure, { backgroundColor: v2StatusTone(colors, "neutral").tint }]}
          testID={`activity-messages-${failure}`}
        >
          {failure === "offline" ? (
            <WifiOff color={colors.muted} size={18} weight="duotone" />
          ) : (
            <AlertCircle color={colors.muted} size={18} weight="duotone" />
          )}
          <Text style={[styles.failureText, { color: colors.ink }]}>
            {failure === "offline" ? tc("You're offline") : tc("Couldn't load messages")}
          </Text>
          <SpringPressable
            accessibilityLabel={tc("Try again")}
            accessibilityRole="button"
            contentStyle={styles.retry}
            onPress={onRetry}
            pressScale={motion.scale.subtlePress}
            testID="activity-messages-retry"
          >
            <Text style={[styles.retryText, { color: action }]}>
              {tc("Try again")}
            </Text>
          </SpringPressable>
        </View>
      ) : null}
    </Animated.View>
  );
}

function UpdatesRow({ summary }: { readonly summary: CampaignUpdatesSummary }) {
  const tc = useCopy();
  const title = tc("GoGoCash updates");
  const preview = summary.latest?.title || tc("Updates from GoGoCash will appear here");
  return (
    <MessagesRow
      href={chatSurfaceHref(WALLET_UPDATES_PATH, "activity_messages")}
      preview={preview}
      sentAt={summary.latest?.sent_at ?? null}
      testID="activity-messages-updates"
      title={title}
      unread={
        summary.unread_count > 0 || summary.has_more_unread
          ? formatUnreadCount(summary.unread_count, summary.has_more_unread)
          : null
      }
    />
  );
}

function SupportRow({
  divider,
  summary,
}: {
  readonly divider: boolean;
  readonly summary: SupportChatSummary;
}) {
  const tc = useCopy();
  const thread = summary.thread;
  const unread = thread?.unread_count ?? 0;
  return (
    <MessagesRow
      divider={divider}
      href={chatSurfaceHref(WALLET_SUPPORT_PATH, "activity_messages")}
      preview={tc(supportRowPreview(thread))}
      sentAt={thread?.last_message_at ?? null}
      testID="activity-messages-support"
      title={tc("GoGoCash Support")}
      unread={unread > 0 ? formatUnreadCount(unread) : null}
    />
  );
}

function timestampText(stamp: MessageTimestamp, tc: (english: string) => string): string {
  if (stamp.kind === "yesterday") return tc("Yesterday");
  if (stamp.kind === "none") return "";
  return stamp.text;
}

function MessagesRow({
  divider = false,
  href,
  preview,
  sentAt,
  testID,
  title,
  unread,
}: {
  /** Hairline above the text column when a row sits above this one. */
  readonly divider?: boolean;
  readonly href: string;
  readonly preview: string;
  readonly sentAt: string | null;
  readonly testID: string;
  readonly title: string;
  /** Display text for the unread pill, or null for none. */
  readonly unread: string | null;
}) {
  const tc = useCopy();
  const locale = useActiveLocale();
  const router = useRouter();
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  // #55606B on white is 5.7:1; the palette's muted grey is only 4.0:1.
  const caption = v2StatusTone(colors, "neutral").fg;
  const tick = getServiceTone(colors, "shop").fg;
  const time = timestampText(resolveMessageTimestamp(sentAt, Date.now(), locale), tc);
  const label = [
    title,
    unread ? tc("{count} unread", { count: unread }) : null,
    preview,
    time || null,
  ]
    .filter(Boolean)
    .join(", ");
  return (
    <SpringPressable
      accessibilityLabel={label}
      accessibilityRole="button"
      contentStyle={styles.row}
      onPress={() => router.push(href as never)}
      pressScale={motion.scale.subtlePress}
      testID={testID}
    >
      <View
        accessibilityElementsHidden
        aria-hidden
        importantForAccessibility="no-hide-descendants"
        style={[styles.logoPlate, { backgroundColor: colors.primarySoft }]}
      >
        <Image alt="" source={logoMarkImage} style={styles.logo} />
      </View>
      <View
        style={[
          styles.copy,
          divider ? { borderTopColor: surfaces.borderSubtle, borderTopWidth: StyleSheet.hairlineWidth } : null,
        ]}
      >
        <View style={styles.titleLine}>
          <Text numberOfLines={1} style={[styles.title, { color: surfaces.inkStrong }]}>
            {title}
          </Text>
          <View
            accessibilityElementsHidden
            aria-hidden
            importantForAccessibility="no-hide-descendants"
          >
            <BadgeCheck color={tick} size={16} weight="fill" />
          </View>
          <View style={styles.spacer} />
          {time ? (
            <Text numberOfLines={1} style={[styles.time, { color: caption }]}>
              {time}
            </Text>
          ) : null}
        </View>
        <View style={styles.previewLine}>
          <Text numberOfLines={1} style={[styles.preview, { color: caption }]}>
            {preview}
          </Text>
          {unread ? (
            <View
              style={[styles.unreadPill, { backgroundColor: colors.primary }]}
              testID={`${testID}-unread`}
            >
              <Text style={[styles.unreadText, { color: colors.onPrimaryDark }]}>{unread}</Text>
            </View>
          ) : null}
        </View>
      </View>
    </SpringPressable>
  );
}

function MessagesRowSkeleton({ testID }: { readonly testID: string }) {
  const tc = useCopy();
  return (
    <View
      accessibilityLabel={tc("Loading messages")}
      accessibilityRole="progressbar"
      style={styles.row}
      testID={testID}
    >
      <ShimmerBlock height={40} radius={v2Shape.logo} width={40} />
      <View style={styles.skeletonCopy}>
        <ShimmerBlock height={16} width="55%" />
        <ShimmerBlock height={14} width="80%" />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  stack: {
    gap: v2Space.sm,
  },
  card: {
    paddingLeft: v2Space.md,
  },
  row: {
    alignItems: "center",
    flexDirection: "row",
    gap: v2Space.sm,
    minHeight: 72,
  },
  logoPlate: {
    alignItems: "center",
    borderRadius: v2Shape.logo,
    height: 40,
    justifyContent: "center",
    overflow: "hidden",
    width: 40,
  },
  logo: {
    height: 28,
    width: 28,
  },
  copy: {
    alignSelf: "stretch",
    flex: 1,
    gap: 2,
    justifyContent: "center",
    paddingRight: v2Space.md,
    paddingVertical: v2Space.sm,
  },
  titleLine: {
    alignItems: "center",
    flexDirection: "row",
    gap: v2Space.xxs,
  },
  title: {
    flexShrink: 1,
    fontSize: 15,
    fontWeight: "600",
    lineHeight: 22,
  },
  spacer: {
    flex: 1,
  },
  time: {
    fontSize: 13,
    lineHeight: 18,
  },
  previewLine: {
    alignItems: "center",
    flexDirection: "row",
    gap: v2Space.xs,
  },
  preview: {
    flex: 1,
    fontSize: 15,
    lineHeight: 22,
  },
  unreadPill: {
    alignItems: "center",
    borderRadius: v2Shape.pill,
    justifyContent: "center",
    minHeight: 18,
    minWidth: 18,
    paddingHorizontal: 6,
  },
  unreadText: {
    fontSize: 13,
    fontWeight: "700",
    lineHeight: 18,
  },
  skeletonCopy: {
    flex: 1,
    gap: v2Space.xs,
    paddingRight: v2Space.md,
  },
  failure: {
    alignItems: "center",
    borderRadius: v2Shape.strip,
    flexDirection: "row",
    gap: v2Space.xs,
    paddingLeft: v2Space.sm,
  },
  failureText: {
    flex: 1,
    fontSize: 15,
    lineHeight: 22,
  },
  retry: {
    alignItems: "center",
    justifyContent: "center",
    minHeight: 44,
    paddingHorizontal: v2Space.sm,
  },
  retryText: {
    fontSize: 15,
    fontWeight: "700",
    lineHeight: 22,
  },
});
