import { memo, useCallback } from "react";
import { StyleSheet, View } from "react-native";
import Animated from "react-native-reanimated";

import {
  formatWalletTxBrand,
  formatWalletTxListInfo,
  type WalletTxRow,
} from "@mobile/api/walletTransactions";
import { SpringPressable } from "@mobile/components/SpringPressable";
import { ListRowV2 } from "@mobile/components/v2/ListRowV2";
import { ShimmerBlock } from "@mobile/components/v2/ShimmerBlock";
import { StatusChip } from "@mobile/components/v2/StatusChip";
import { useSessionEntrance } from "@mobile/components/v2/useSessionEntrance";
import { useCopy } from "@mobile/i18n/useCopy";
import { Text } from "@mobile/theme/AppText";
import { useTheme } from "@mobile/theme/ThemeProvider";
import {
  Coins,
  Landmark,
  Search,
  ShoppingBag,
  type IconComponent,
} from "@mobile/theme/icons";
import { getServiceTone } from "@mobile/theme/serviceColors";
import { v2Shape, v2Space, v2Surfaces } from "@mobile/theme/v2Tokens";
import {
  ACTIVITY_STATUS,
  formatActivityDateTime,
  formatActivityDay,
  formatActivityTime,
  resolveActivityStatus,
  type ActivityDayKey,
  type ActivityEmptyKind,
} from "@mobile/screens/v2/activity/activityModel";

/** Earn rows wear the Shop hue, withdrawals the Spend hue. */
export function activityRowTone(row: Pick<WalletTxRow, "kind">): "shop" | "spend" {
  return row.kind === "earn" ? "shop" : "spend";
}

export function activityRowIcon(row: Pick<WalletTxRow, "kind">): IconComponent {
  return row.kind === "earn" ? Coins : Landmark;
}

export function ActivityDayHeader({
  dayKey,
  locale,
}: {
  readonly dayKey: ActivityDayKey;
  readonly locale: string;
}) {
  const tc = useCopy();
  const { colors } = useTheme();
  const label =
    dayKey === "today"
      ? tc("Today")
      : dayKey === "yesterday"
        ? tc("Yesterday")
        : dayKey === "none"
          ? tc("Date unavailable")
          : formatActivityDay(dayKey, locale);
  return (
    <Text accessibilityRole="header" style={[styles.dayHeader, { color: colors.muted }]}>
      {label}
    </Text>
  );
}

/**
 * One transaction: hue plate, brand, info line, and a right column with the
 * signed amount (strong ink — colour lives only on the status chip) above a
 * chip that names the real status. Pressing opens the detail sheet.
 *
 * Memoised: the list passes a stable row object, its position, the locale and
 * a stable `onPress`, so paging in more rows ("Show more") renders only the new
 * ones instead of every row already on screen.
 */
export const ActivityTxRow = memo(function ActivityTxRow({
  index,
  locale,
  onPress,
  row,
}: {
  readonly index: number;
  readonly locale: string;
  readonly onPress: (row: WalletTxRow) => void;
  readonly row: WalletTxRow;
}) {
  const tc = useCopy();
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const entrance = useSessionEntrance("activity-rows", index, "rise");
  const status = ACTIVITY_STATUS[resolveActivityStatus(row)];
  const statusLabel = tc(status.label);
  const brand = formatWalletTxBrand(row, tc);
  const info = formatWalletTxListInfo(row, tc);
  const time = formatActivityTime(row.ts, locale);
  const subtitle = [info, time].filter(Boolean).join(" · ");
  const ended = resolveActivityStatus(row) === "failed";
  const amountLabel = `${row.amount} ${row.currency}`;
  const handlePress = useCallback(() => onPress(row), [onPress, row]);
  return (
    <Animated.View style={entrance.style}>
      <ListRowV2
        accessibilityLabel={[
          brand,
          statusLabel,
          // A failed order's reason is the row's meaning, so screen readers
          // hear it too rather than only after opening the sheet (#3052).
          row.failureReason ? info : "",
          amountLabel,
          formatActivityDateTime(row.ts, locale),
        ]
          .filter(Boolean)
          .join(", ")}
        icon={activityRowIcon(row)}
        onPress={handlePress}
        subtitle={subtitle || undefined}
        testID={`activity-row-${row.id}`}
        title={brand}
        tone={activityRowTone(row)}
        trailing={
          <View style={styles.trailing}>
            <Text
              numberOfLines={1}
              style={[
                styles.amount,
                { color: surfaces.inkStrong },
                ended ? styles.amountEnded : null,
              ]}
            >
              {amountLabel}
            </Text>
            <StatusChip label={statusLabel} tone={status.tone} />
          </View>
        }
      />
    </Animated.View>
  );
});

/** Six shape-matched rows; decorative (the screen owns the progressbar). */
export function ActivityListSkeleton() {
  return (
    <View style={styles.skeleton} testID="activity-list-skeleton">
      <ShimmerBlock height={14} radius={6} width={96} />
      {[0, 1, 2, 3, 4, 5].map((key) => (
        <View key={key} style={styles.skeletonRow}>
          <ShimmerBlock height={40} radius={v2Shape.tile - 2} width={40} />
          <View style={styles.skeletonCopy}>
            <ShimmerBlock height={14} radius={6} width="60%" />
            <ShimmerBlock height={12} radius={6} width="40%" />
          </View>
          <View style={styles.skeletonTrailing}>
            <ShimmerBlock height={14} radius={6} width={64} />
            <ShimmerBlock height={22} radius={v2Shape.pill} width={72} />
          </View>
        </View>
      ))}
    </View>
  );
}

const EMPTY_ART: Record<ActivityEmptyKind, { icon: IconComponent; tone: string }> = {
  cashback: { icon: ShoppingBag, tone: "shop" },
  withdraw: { icon: Landmark, tone: "spend" },
  filtered: { icon: Search, tone: "more" },
};

/**
 * Truthful empty states. Cashback points at Shop; Withdrawals offers Withdraw
 * only when the wallet's Withdraw gate passes; a filtered miss offers the fix.
 */
export function ActivityEmptyState({
  action,
  body,
  kind,
  title,
}: {
  readonly action?: { readonly label: string; readonly onPress: () => void };
  readonly body: string;
  readonly kind: ActivityEmptyKind;
  readonly title: string;
}) {
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const art = EMPTY_ART[kind];
  const hue = getServiceTone(colors, art.tone);
  const Icon = art.icon;
  return (
    <View style={styles.empty} testID={`activity-empty-${kind}`}>
      <View
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={[styles.emptyPlate, { backgroundColor: hue.tint }]}
      >
        <Icon color={hue.fg} size={32} weight="duotone" />
      </View>
      <Text style={[styles.emptyTitle, { color: surfaces.inkStrong }]}>{title}</Text>
      <Text style={[styles.emptyBody, { color: colors.muted }]}>{body}</Text>
      {action ? (
        <SpringPressable
          accessibilityLabel={action.label}
          accessibilityRole="button"
          contentStyle={[styles.emptyAction, { backgroundColor: colors.primary }]}
          onPress={action.onPress}
        >
          <Text style={[styles.emptyActionText, { color: colors.onPrimary }]}>
            {action.label}
          </Text>
        </SpringPressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  dayHeader: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "700",
    paddingTop: v2Space.sm,
  },
  trailing: {
    alignItems: "flex-end",
    gap: 6,
    maxWidth: "45%",
  },
  amount: {
    fontSize: 15,
    lineHeight: 22,
    fontWeight: "700",
    fontVariant: ["tabular-nums"],
  },
  amountEnded: {
    textDecorationLine: "line-through",
  },
  skeleton: {
    gap: v2Space.sm,
  },
  skeletonRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: v2Space.sm,
    minHeight: 64,
  },
  skeletonCopy: {
    flex: 1,
    gap: v2Space.xs,
  },
  skeletonTrailing: {
    alignItems: "flex-end",
    gap: v2Space.xs,
  },
  empty: {
    alignItems: "center",
    gap: v2Space.xs,
    paddingHorizontal: v2Space.md,
    paddingVertical: v2Space.xl,
  },
  emptyPlate: {
    alignItems: "center",
    borderRadius: v2Shape.sheet,
    height: 72,
    justifyContent: "center",
    marginBottom: v2Space.xs,
    width: 72,
  },
  emptyTitle: {
    fontSize: 17,
    lineHeight: 24,
    fontWeight: "700",
    textAlign: "center",
  },
  emptyBody: {
    fontSize: 15,
    lineHeight: 22,
    maxWidth: 300,
    textAlign: "center",
  },
  emptyAction: {
    alignItems: "center",
    borderRadius: v2Shape.pill,
    justifyContent: "center",
    marginTop: v2Space.sm,
    minHeight: 44,
    paddingHorizontal: v2Space.lg,
  },
  emptyActionText: {
    fontSize: 15,
    lineHeight: 20,
    fontWeight: "700",
  },
});
