import type { ReactNode } from "react";
import { StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";

import { SpringPressable } from "@mobile/components/SpringPressable";
import { Text } from "@mobile/theme/AppText";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { ChevronRight, type IconComponent } from "@mobile/theme/icons";
import { motion } from "@mobile/theme/motion";
import { getServiceTone } from "@mobile/theme/serviceColors";
import { v2Shape, v2StatusTone, v2Surfaces } from "@mobile/theme/v2Tokens";

type ListRowV2Props = {
  readonly title: string;
  readonly subtitle?: string;
  readonly icon: IconComponent;
  /** Service/category hue for the icon plate (serviceColors id). */
  readonly tone: string;
  /** Right-hand content (amount, status chip). Defaults to a chevron. */
  readonly trailing?: ReactNode;
  readonly onPress?: () => void;
  readonly accessibilityLabel?: string;
  readonly testID?: string;
  /**
   * Irreversible action (e.g. account deletion): plate, glyph and title take
   * the semantic danger tone instead of `tone`. Additive; defaults off.
   */
  readonly destructive?: boolean;
  /** Outer box (e.g. inset padding inside a grouped card, kept pressable). */
  readonly style?: StyleProp<ViewStyle>;
};

/*
 * Gojek-pattern row: 40dp tinted icon plate in the row's hue, bold title, muted
 * one-line description, trailing chevron or value. Pressable rows spring at
 * `subtlePress`; static rows render the same layout without a button role.
 */
export function ListRowV2({
  title,
  subtitle,
  icon: Icon,
  tone,
  trailing,
  onPress,
  accessibilityLabel,
  testID,
  destructive = false,
  style,
}: ListRowV2Props) {
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const hue = getServiceTone(colors, tone);
  const danger = destructive ? v2StatusTone(colors, "danger") : null;
  const body = (
    <>
      <View style={[styles.plate, { backgroundColor: danger?.tint ?? hue.tint }]}>
        <Icon color={danger?.fg ?? hue.fg} size={22} weight="duotone" />
      </View>
      <View style={styles.copy}>
        <Text
          numberOfLines={2}
          style={[styles.title, { color: danger?.fg ?? surfaces.inkStrong }]}
        >
          {title}
        </Text>
        {subtitle ? (
          <Text numberOfLines={2} style={[styles.subtitle, { color: colors.muted }]}>
            {subtitle}
          </Text>
        ) : null}
      </View>
      {trailing ?? (onPress ? <ChevronRight color={colors.muted} size={18} /> : null)}
    </>
  );
  if (!onPress) {
    return (
      <View style={[styles.row, styles.rowContent, style]} testID={testID}>
        {body}
      </View>
    );
  }
  return (
    <SpringPressable
      // The visible subtitle is part of the row's meaning (e.g. the deletion
      // grace-period disclosure), so screen readers hear it too.
      accessibilityLabel={accessibilityLabel ?? (subtitle ? `${title}, ${subtitle}` : title)}
      accessibilityRole="button"
      contentStyle={styles.rowContent}
      onPress={onPress}
      pressScale={motion.scale.subtlePress}
      style={[styles.row, style]}
      testID={testID}
    >
      {body}
    </SpringPressable>
  );
}

const styles = StyleSheet.create({
  row: {
    minHeight: 64,
  },
  rowContent: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 64,
    paddingVertical: 10,
  },
  plate: {
    width: 40,
    height: 40,
    borderRadius: v2Shape.tile - 2,
    alignItems: "center",
    justifyContent: "center",
  },
  copy: {
    flex: 1,
    gap: 2,
  },
  title: {
    fontSize: 15,
    lineHeight: 22,
    fontWeight: "600",
  },
  subtitle: {
    fontSize: 13,
    lineHeight: 18,
  },
});
