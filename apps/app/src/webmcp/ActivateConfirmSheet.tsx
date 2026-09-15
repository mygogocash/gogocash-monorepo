import { Pressable, View } from "react-native";

import { useCopy } from "@mobile/i18n/useCopy";
import { radii, spacing, typography } from "@mobile/theme/tokens";
import { Text } from "@mobile/theme/AppText";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";

import {
  WEBMCP_CONFIRM_ACTION,
  WEBMCP_CONFIRM_BODY,
  WEBMCP_CONFIRM_CANCEL,
  WEBMCP_CONFIRM_MAX_CAP,
  WEBMCP_CONFIRM_TITLE,
} from "./copy";

export function ActivateConfirmSheet({
  brand,
  cashback,
  maxCap,
  maxCapCurrency,
  onCancel,
  onConfirm,
}: {
  brand: string;
  cashback: string;
  maxCap?: number | null;
  maxCapCurrency?: string;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const tc = useCopy();
  const styles = useThemedStyles((colors) => ({
    backdrop: {
      ...absoluteFill,
      alignItems: "center" as const,
      backgroundColor: "rgba(15, 23, 42, 0.45)",
      justifyContent: "center" as const,
      padding: spacing.lg,
    },
    card: {
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderRadius: radii.lg,
      borderWidth: 1,
      gap: spacing.md,
      maxWidth: 420,
      padding: spacing.lg,
      width: "100%" as const,
    },
    title: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 22,
      fontWeight: "700" as const,
    },
    body: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 17,
      lineHeight: 22,
    },
    meta: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 17,
      fontWeight: "600" as const,
    },
    row: {
      flexDirection: "row" as const,
      gap: spacing.sm,
      justifyContent: "flex-end" as const,
    },
    confirm: {
      backgroundColor: colors.primary,
      borderRadius: radii.chip,
      paddingHorizontal: spacing.lg,
      paddingVertical: spacing.sm,
    },
    confirmLabel: {
      color: colors.onPrimary,
      fontFamily: typography.family,
      fontSize: 17,
      fontWeight: "700" as const,
    },
    cancel: {
      borderColor: colors.border,
      borderRadius: radii.chip,
      borderWidth: 1,
      paddingHorizontal: spacing.lg,
      paddingVertical: spacing.sm,
    },
    cancelLabel: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 17,
      fontWeight: "600" as const,
    },
  }));

  const capLabel =
    maxCap != null && maxCap > 0
      ? `${tc(WEBMCP_CONFIRM_MAX_CAP)}: ${maxCap} ${maxCapCurrency || "THB"}`
      : null;

  return (
    <View accessibilityViewIsModal style={styles.backdrop}>
      <View style={styles.card}>
        <Text style={styles.title}>{tc(WEBMCP_CONFIRM_TITLE)}</Text>
        <Text style={styles.meta}>
          {brand} · {cashback}
        </Text>
        {capLabel ? <Text style={styles.meta}>{capLabel}</Text> : null}
        <Text style={styles.body}>{tc(WEBMCP_CONFIRM_BODY)}</Text>
        <View style={styles.row}>
          <Pressable
            accessibilityRole="button"
            onPress={onCancel}
            style={styles.cancel}
          >
            <Text style={styles.cancelLabel}>{tc(WEBMCP_CONFIRM_CANCEL)}</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            onPress={onConfirm}
            style={styles.confirm}
          >
            <Text style={styles.confirmLabel}>{tc(WEBMCP_CONFIRM_ACTION)}</Text>
          </Pressable>
        </View>
      </View>
    </View>
  );
}

const absoluteFill = {
  bottom: 0,
  left: 0,
  position: "absolute" as const,
  right: 0,
  top: 0,
};
