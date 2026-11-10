import { ScrollView, StyleSheet, View } from "react-native";
import { RefreshControl } from "@mobile/components/RefreshControl";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { MotionPressable } from "@mobile/components/MotionPressable";
import { motion } from "@mobile/theme/motion";
import { GuideSegmented } from "@mobile/design/guide/GuideBlocks";
import { GuideButton, GuideEmptyState, GuideRoundButton } from "@mobile/design/guide/GuideControls";
import { GuideFadeIn } from "@mobile/design/guide/GuideMotion";
import { GText } from "@mobile/design/guide/GuideText";
import { GUIDE_ROUND, type GuidePalette } from "@mobile/design/guide/guideTokens";
import { useGuide, useGuideStyles } from "@mobile/design/guide/useGuide";
import { useLocale } from "@mobile/i18n/LocaleProvider";
import { useCopy } from "@mobile/i18n/useCopy";
import { ArrowLeft, Bell, ChevronRight, Megaphone, ShieldCheck, Trophy, Wallet, type IconComponent } from "@mobile/theme/icons";

import { GUIDE_NAV_CLEARANCE } from "../wallet/WalletGuide";
import { walletLocale, walletShortDate } from "../wallet/walletGuideModel";
import { NOTIFICATIONS_GUIDE_COPY as COPY } from "./notificationsGuideCopy";
import { groupByDay, notificationTime, type NotificationDay, type NotificationTone } from "./notificationsGuideModel";

export type NotificationsTab = "activity" | "updates";
export type NotificationRow = {
  body: string;
  id: string;
  /** ISO time it happened (Activity) or was delivered (Updates). */
  at: string;
  /** Where a tap goes; null keeps the row still. */
  path: string | null;
  title: string;
  tone: NotificationTone;
  unread?: boolean;
};
export type NotificationListState = "loading" | "error" | "ready";

export type NotificationsGuideProps = {
  activity: { rows: readonly NotificationRow[]; state: NotificationListState };
  /** Fade a tab's list in after a switch, not on the tab the page opens on. */
  animateTab: boolean;
  nowMs: number;
  onBack(): void;
  onOpen(path: string): void;
  onRefresh?: () => void;
  onRetry(tab: NotificationsTab): void;
  onTab(tab: NotificationsTab): void;
  refreshing?: boolean;
  tab: NotificationsTab;
  updates: { hasMore: boolean; loadingMore: boolean; onLoadMore(): void; rows: readonly NotificationRow[]; state: NotificationListState };
};

const TONE_ICON: Record<NotificationTone, IconComponent> = { money: Wallet, news: Megaphone, rewards: Trophy, security: ShieldCheck };

/** One notification: a 40 disc in its tone, the title in 14 Bold, the line under it, the time on the right. */
function Row({ last, onOpen, row }: { last: boolean; onOpen(path: string): void; row: NotificationRow }) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const tc = useCopy();
  const Icon = TONE_ICON[row.tone];
  const security = row.tone === "security";
  const path = row.path;
  const body = (
    <>
      <View style={[styles.disc, { backgroundColor: security ? g.amberBg : g.tint }]}>
        <Icon color={security ? g.amber : g.green} size={20} />
      </View>
      <View style={styles.words}>
        <View style={styles.head}>
          <GText bold numberOfLines={2} size={14} style={styles.grow}>
            {row.title}
          </GText>
          <GText color={g.ink3} size={12}>
            {notificationTime(row.at)}
          </GText>
        </View>
        <GText color={g.ink2} numberOfLines={3} size={12}>
          {row.body}
        </GText>
      </View>
      {row.unread ? <View accessibilityLabel={tc(COPY.unread)} style={styles.dot} testID="notification-unread" /> : null}
      {path ? <ChevronRight color={g.ink3} size={16} /> : null}
    </>
  );
  const style = [styles.row, last ? null : styles.rule, row.unread ? styles.rowUnread : null];
  if (!path) return <View style={style}>{body}</View>;
  return (
    <MotionPressable hoverLift={false} pressScale={motion.scale.subtlePress} accessibilityRole="button" onPress={() => onOpen(path)} pressedTint={g.surface} style={[style]} testID="notification-row">
      {body}
    </MotionPressable>
  );
}

function DayHeading({ day }: { day: NotificationDay }) {
  const g = useGuide();
  const tc = useCopy();
  const { locale } = useLocale();
  const label = day.kind === "today" ? tc(COPY.today) : day.kind === "yesterday" ? tc(COPY.yesterday) : walletShortDate(day.ms, walletLocale(locale));
  return (
    <GText bold color={g.ink2} size={14}>
      {label}
    </GText>
  );
}

function List({ nowMs, onOpen, rows }: { nowMs: number; onOpen(path: string): void; rows: readonly NotificationRow[] }) {
  const styles = useGuideStyles(createStyles);
  return (
    <View style={styles.days}>
      {groupByDay(rows, (row) => row.at, nowMs).map((group) => (
        <View key={group.day.key} style={styles.day}>
          <DayHeading day={group.day} />
          <View style={styles.card}>
            {group.items.map((row, index) => (
              <Row key={row.id} last={index === group.items.length - 1} onOpen={onOpen} row={row} />
            ))}
          </View>
        </View>
      ))}
    </View>
  );
}

function StateBlock({ onRetry, state }: { onRetry(): void; state: "loading" | "error" }) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const tc = useCopy();
  if (state === "loading") {
    return (
      <View role="status" style={styles.state}>
        <GText color={g.ink2} size={14} style={styles.center}>
          {tc(COPY.loading)}
        </GText>
      </View>
    );
  }
  return (
    <View role="alert" style={styles.state}>
      <GText bold size={16} style={styles.center}>
        {tc(COPY.errorTitle)}
      </GText>
      <GText color={g.ink2} size={14} style={styles.center}>
        {tc(COPY.errorLine)}
      </GText>
      <GuideButton label={tc(COPY.retry)} onPress={onRetry} />
    </View>
  );
}

/**
 * Notifications in the design guide (owner picked plan B, then A+B+C,
 * 2026-10-18): the back and the page's name in the bar, one switch between
 * Activity (this member's cashback, withdrawals, quest points and security
 * notices, from /notifications/activity) and Updates (news from GoGoCash,
 * with unread dots), each grouped by day, newest first. A row opens the page
 * it is about. Day and night colours come from the guide.
 */
export function NotificationsGuide({ activity, animateTab, nowMs, onBack, onOpen, onRefresh, onRetry, onTab, refreshing = false, tab, updates }: NotificationsGuideProps) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const tc = useCopy();
  const insets = useSafeAreaInsets();
  const list = tab === "activity" ? activity : updates;
  return (
    <ScrollView
      contentContainerStyle={styles.scroll}
      refreshControl={onRefresh ? <RefreshControl onRefresh={onRefresh} progressViewOffset={insets.top} refreshing={refreshing} style={{ zIndex: 1 }} tintColor={g.greenText} /> : undefined}
      style={styles.screen}
      testID="notifications-guide-screen"
    >
      <View style={[styles.bar, { paddingTop: insets.top }]}>
        <GuideRoundButton accessibilityLabel={tc(COPY.back)} icon={ArrowLeft} onPress={onBack} />
        <GText accessibilityRole="header" bold size={16} style={styles.barWords}>
          {tc(COPY.title)}
        </GText>
        <View style={styles.side} />
      </View>
      <View style={styles.body}>
        <GuideSegmented
          onChange={onTab}
          options={[
            { label: tc(COPY.activity), value: "activity" as const },
            { label: tc(COPY.updates), value: "updates" as const },
          ]}
          value={tab}
        />
        <GuideFadeIn animate={animateTab} gap={16} key={tab} testID="notifications-guide-list">
          {list.state === "ready" ? (
            list.rows.length > 0 ? (
              <List nowMs={nowMs} onOpen={onOpen} rows={list.rows} />
            ) : tab === "activity" ? (
              <GuideEmptyState icon={Bell} line={tc(COPY.activityEmptyLine)} title={tc(COPY.activityEmptyTitle)} />
            ) : (
              <GuideEmptyState icon={Megaphone} line={tc(COPY.updatesEmptyLine)} title={tc(COPY.updatesEmptyTitle)} />
            )
          ) : (
            <StateBlock onRetry={() => onRetry(tab)} state={list.state} />
          )}
          {tab === "updates" && updates.state === "ready" && updates.hasMore ? (
            <GuideButton kind="outline" label={tc(COPY.loadMore)} loading={updates.loadingMore} onPress={updates.onLoadMore} />
          ) : null}
        </GuideFadeIn>
      </View>
    </ScrollView>
  );
}

const createStyles = (g: GuidePalette) =>
  StyleSheet.create({
    bar: { alignItems: "center", flexDirection: "row", gap: 8 },
    barWords: { flex: 1, textAlign: "center" },
    body: { gap: 20, marginTop: 16 },
    card: { borderColor: g.line, borderRadius: 16, borderWidth: 1, overflow: "hidden" },
    center: { textAlign: "center" },
    day: { gap: 8 },
    days: { gap: 20 },
    disc: { alignItems: "center", borderRadius: GUIDE_ROUND, flexShrink: 0, height: 40, justifyContent: "center", width: 40 },
    dot: { backgroundColor: g.green, borderRadius: GUIDE_ROUND, flexShrink: 0, height: 8, marginTop: 6, width: 8 },
    grow: { flex: 1, minWidth: 0 },
    head: { alignItems: "flex-start", flexDirection: "row", gap: 8 },
    row: { alignItems: "flex-start", flexDirection: "row", gap: 12, paddingHorizontal: 16, paddingVertical: 14 },
    rowUnread: { backgroundColor: g.tint },
    rule: { borderBottomColor: g.line, borderBottomWidth: 1 },
    screen: { backgroundColor: g.page, flex: 1 },
    scroll: { paddingBottom: GUIDE_NAV_CLEARANCE, paddingHorizontal: 16, paddingTop: 12 },
    side: { width: 44 },
    state: { gap: 12, marginTop: 32 },
    words: { flex: 1, gap: 2, minWidth: 0 },
  });
