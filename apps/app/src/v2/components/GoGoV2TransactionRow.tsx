import { StyleSheet, View } from "react-native";

import { ChevronRight } from "@mobile/theme/icons";
import { Text } from "@mobile/theme/AppText";
import { MotionPressable } from "@mobile/components/MotionPressable";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import {
  v2Layout,
  v2Radius,
  v2Spacing,
  v2Typography,
} from "@mobile/v2/foundation/tokens";

export type GoGoV2TransactionStatus = "pending" | "confirmed" | "paid";

export type GoGoV2TransactionRowProps = {
  readonly merchant: string;
  readonly amountLabel: string;
  readonly meta: string;
  readonly status: GoGoV2TransactionStatus;
  readonly onPress?: () => void;
};

const STATUS_LABELS: Record<GoGoV2TransactionStatus, string> = {
  pending: "Pending",
  confirmed: "Confirmed",
  paid: "Paid",
};

export function GoGoV2TransactionRow({
  merchant,
  amountLabel,
  meta,
  status,
  onPress,
}: GoGoV2TransactionRowProps) {
  const styles = useThemedStyles(createStyles);
  const content = (
    <>
      <View style={styles.avatar}>
        <Text style={styles.avatarText}>{merchant.trim().slice(0, 1).toUpperCase()}</Text>
      </View>
      <View style={styles.copy}>
        <Text numberOfLines={1} style={styles.merchant}>{merchant}</Text>
        <Text numberOfLines={1} style={styles.meta}>{meta}</Text>
      </View>
      <View style={styles.amountWrap}>
        <Text style={styles.amount}>{amountLabel}</Text>
        <Text style={status === "pending" ? styles.pending : styles.status}>
          {STATUS_LABELS[status]}
        </Text>
      </View>
      {onPress ? (
        <ChevronRight color={styles.chevron.color} size={18} strokeWidth={1.8} />
      ) : null}
    </>
  );

  if (!onPress) {
    return <View style={styles.root}>{content}</View>;
  }

  return (
    <MotionPressable
      accessibilityRole="button"
      onPress={onPress}
      style={styles.root}
    >
      {content}
    </MotionPressable>
  );
}

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    root: {
      alignItems: "center",
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderRadius: v2Radius.card,
      borderWidth: StyleSheet.hairlineWidth,
      flexDirection: "row",
      gap: v2Spacing.sm,
      minHeight: Math.max(v2Layout.touchTarget, 64),
      padding: v2Spacing.sm,
    },
    avatar: {
      alignItems: "center",
      backgroundColor: colors.fieldMuted,
      borderRadius: v2Radius.control,
      height: 40,
      justifyContent: "center",
      width: 40,
    },
    avatarText: {
      color: colors.primaryDark,
      fontSize: 17,
      fontWeight: "800",
    },
    copy: {
      flex: 1,
      minWidth: 0,
    },
    merchant: {
      color: colors.ink,
      fontSize: v2Typography.body,
      fontWeight: "700",
      lineHeight: 20,
    },
    meta: {
      color: colors.muted,
      fontSize: v2Typography.eyebrow,
      lineHeight: 18,
    },
    amountWrap: {
      alignItems: "flex-end",
      gap: 2,
    },
    amount: {
      color: colors.ink,
      fontSize: 15,
      fontWeight: "700",
    },
    status: {
      color: colors.primaryDark,
      fontSize: 12,
      fontWeight: "700",
    },
    pending: {
      color: colors.muted,
      fontSize: 12,
      fontWeight: "700",
    },
    chevron: {
      color: colors.muted,
    },
  });
}
