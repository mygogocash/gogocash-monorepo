import { StyleSheet, View } from "react-native";

import { MotionPressable } from "@mobile/components/MotionPressable";
import { Text } from "@mobile/theme/AppText";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { ArrowRight } from "@mobile/theme/icons";
import { TAP_TARGET_HIT_SLOP } from "@mobile/theme/tapTarget";
import { v2Shape, v2Surfaces } from "@mobile/theme/v2Tokens";

type SectionHeaderV2Props = {
  readonly title: string;
  readonly subtitle?: string;
  /** Omit when the destination does not exist — never a dead "See all". */
  readonly actionLabel?: string;
  readonly onAction?: () => void;
  readonly testID?: string;
};

/*
 * v2 section header: bold title in strong ink, optional muted subtitle, and a
 * tinted "See all" pill (Gojek GoFood pattern) whose text uses accentSoft so it
 * clears AA on primarySoft (4.54:1 light, 6.42:1 dark).
 */
export function SectionHeaderV2({
  title,
  subtitle,
  actionLabel,
  onAction,
  testID,
}: SectionHeaderV2Props) {
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  return (
    <View style={styles.row} testID={testID}>
      <View style={styles.copy}>
        <Text
          accessibilityRole="header"
          numberOfLines={2}
          style={[styles.title, { color: surfaces.inkStrong }]}
        >
          {title}
        </Text>
        {subtitle ? (
          <Text numberOfLines={2} style={[styles.subtitle, { color: colors.muted }]}>
            {subtitle}
          </Text>
        ) : null}
      </View>
      {actionLabel && onAction ? (
        <MotionPressable
          accessibilityLabel={actionLabel}
          accessibilityRole="button"
          hitSlop={TAP_TARGET_HIT_SLOP}
          onPress={onAction}
          style={[styles.pill, { backgroundColor: colors.primarySoft }]}
        >
          <Text style={[styles.pillText, { color: colors.accentSoft }]}>{actionLabel}</Text>
          <ArrowRight color={colors.accentSoft} size={14} />
        </MotionPressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
  },
  copy: {
    flex: 1,
    gap: 2,
  },
  title: {
    fontSize: 20,
    lineHeight: 26,
    fontWeight: "700",
  },
  subtitle: {
    fontSize: 13,
    lineHeight: 18,
  },
  pill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    minHeight: 32,
    paddingHorizontal: 12,
    borderRadius: v2Shape.pill,
  },
  pillText: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "600",
  },
});
