import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";

import { MotionPressable } from "@mobile/components/MotionPressable";
import { pickThemed, type ThemeColors } from "@mobile/theme/colorPalettes";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { radii, spacing, typography } from "@mobile/theme/tokens";

export type CustomerSectionTabItem<TValue extends string> = {
  readonly id: TValue;
  readonly label: string;
};

/**
 * Wallet-style section tabs shared by data-heavy account surfaces.
 *
 * The active segment uses a continuous bottom edge, matching the Wallet pattern
 * the product already teaches members. Full names stay available to assistive
 * technology even when a narrow phone visually truncates the label.
 */
export function CustomerSectionTabs<TValue extends string>({
  items,
  onValueChange,
  value,
}: {
  readonly items: readonly CustomerSectionTabItem<TValue>[];
  readonly onValueChange: (value: TValue) => void;
  readonly value: TValue;
}) {
  const styles = useThemedStyles(createCustomerSectionTabsStyles);
  const [focusedTab, setFocusedTab] = useState<TValue | null>(null);

  return (
    <View accessibilityRole="tablist" style={styles.tabStrip}>
      {items.map((item) => {
        const selected = item.id === value;
        return (
          <MotionPressable
            accessibilityLabel={item.label}
            accessibilityRole="tab"
            accessibilityState={{ selected }}
            aria-selected={selected}
            hoverLift={false}
            key={item.id}
            onBlur={() =>
              setFocusedTab((current) => (current === item.id ? null : current))
            }
            onFocus={() => setFocusedTab(item.id)}
            onPress={() => onValueChange(item.id)}
            pressScale={0.98}
            style={[
              styles.tabButton,
              selected ? styles.tabButtonActive : null,
              focusedTab === item.id ? styles.tabButtonFocused : null,
            ]}
          >
            <Text
              ellipsizeMode="tail"
              maxFontSizeMultiplier={1.6}
              numberOfLines={1}
              style={[styles.tabText, selected ? styles.tabTextActive : null]}
            >
              {item.label}
            </Text>
          </MotionPressable>
        );
      })}
    </View>
  );
}

export function createCustomerSectionTabsStyles(colors: ThemeColors) {
  return StyleSheet.create({
    tabStrip: {
      borderBottomColor: colors.border,
      borderBottomWidth: 1,
      flexDirection: "row",
      gap: spacing.sm,
    },
    tabButton: {
      alignItems: "center",
      backgroundColor: colors.fieldMuted,
      borderColor: "transparent",
      borderBottomColor: "transparent",
      borderBottomWidth: 2,
      borderWidth: 2,
      borderTopLeftRadius: radii.md,
      borderTopRightRadius: radii.md,
      flex: 1,
      justifyContent: "center",
      minHeight: 44,
      minWidth: 0,
      // RN Web inherits the browser/OS accent for its default outline. Keep
      // focus inside the product palette through tabButtonFocused below.
      outlineColor: "transparent",
      outlineWidth: 0,
      overflow: "hidden",
      paddingHorizontal: spacing.sm,
      paddingVertical: spacing.md,
    },
    tabButtonActive: {
      backgroundColor: colors.card,
      borderBottomColor: pickThemed(colors, colors.accentSoft, colors.primary),
    },
    tabButtonFocused: {
      borderColor: colors.primary,
    },
    tabText: {
      color: pickThemed(colors, "#5F6368", colors.muted),
      fontFamily: typography.family,
      fontSize: typography.caption,
      fontWeight: "400",
      textAlign: "center",
    },
    tabTextActive: {
      color: colors.accent,
    },
  });
}
