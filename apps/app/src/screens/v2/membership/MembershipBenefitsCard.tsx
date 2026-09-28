import { StyleSheet, View } from "react-native";

import { SurfaceCard } from "@mobile/components/v2/SurfaceCard";
import { Text } from "@mobile/theme/AppText";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { Check } from "@mobile/theme/icons";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { v2Space, v2Type } from "@mobile/theme/v2Tokens";

/*
 * Benefits with their caps stated (brief section 3): the numbers are the
 * server's GoGoPass config, composed upstream. No "up to" totals, no
 * per-year extrapolation. `note` qualifies the list (with a store trial: the
 * monthly numbers are for paid months).
 */
export function MembershipBenefitsCard({
  lines,
  note = null,
}: {
  readonly lines: readonly string[];
  readonly note?: string | null;
}) {
  const { colors } = useTheme();
  const styles = useThemedStyles(createMembershipBenefitsCardStyles);
  return (
    <SurfaceCard style={styles.card} testID="membership-v2-benefits">
      {lines.map((line) => (
        <View key={line} style={styles.row}>
          <View
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            style={styles.icon}
          >
            <Check color={colors.accentSoft} size={16} />
          </View>
          <Text style={styles.text}>{line}</Text>
        </View>
      ))}
      {note ? (
        <Text style={styles.note} testID="membership-v2-benefits-note">
          {note}
        </Text>
      ) : null}
    </SurfaceCard>
  );
}

function createMembershipBenefitsCardStyles(colors: ThemeColors) {
  return StyleSheet.create({
    card: {
      gap: v2Space.sm,
      padding: v2Space.md,
    },
    row: {
      alignItems: "flex-start",
      flexDirection: "row",
      gap: v2Space.sm,
    },
    icon: {
      alignItems: "center",
      backgroundColor: colors.primarySoft,
      borderRadius: 12,
      height: 24,
      justifyContent: "center",
      width: 24,
    },
    text: {
      ...v2Type.body,
      color: colors.ink,
      flex: 1,
    },
    note: {
      ...v2Type.caption,
      color: colors.muted,
    },
  });
}
