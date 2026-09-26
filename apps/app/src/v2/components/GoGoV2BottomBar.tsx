import { StyleSheet, View } from "react-native";

import type { IconComponent } from "@mobile/theme/icons";
import {
  Home,
  ShoppingBag,
  Trophy,
  UserRound,
  WalletCards,
} from "@mobile/theme/icons";
import { Text } from "@mobile/theme/AppText";
import { MotionPressable } from "@mobile/components/MotionPressable";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import {
  v2Layout,
  v2Radius,
  v2Spacing,
} from "@mobile/v2/foundation/tokens";
import {
  getGoGoV2Domains,
  type GoGoV2DomainId,
  type GoGoV2ShellKind,
} from "@mobile/v2/navigation/productDomains";

const ICONS: Record<GoGoV2DomainId, IconComponent> = {
  home: Home,
  shop: ShoppingBag,
  earn: Trophy,
  wallet: WalletCards,
  me: UserRound,
};

export function GoGoV2BottomBar({
  activeId,
  bottomInset,
  onSelect,
  shell = "native",
}: {
  activeId: GoGoV2DomainId;
  bottomInset: number;
  onSelect: (id: GoGoV2DomainId) => void;
  shell?: GoGoV2ShellKind;
}) {
  const styles = useThemedStyles(createStyles);
  const domains = getGoGoV2Domains(shell);

  return (
    <View
      accessibilityRole="tablist"
      style={[styles.safeWrap, { paddingBottom: Math.max(bottomInset, v2Spacing.xs) }]}
    >
      <View style={styles.root}>
        {domains.map((domain) => {
          const active = domain.id === activeId;
          const Icon = ICONS[domain.id];
          return (
            <MotionPressable
              accessibilityRole="tab"
              accessibilityState={{ selected: active }}
              key={domain.id}
              onPress={() => onSelect(domain.id)}
              style={styles.item}
            >
              <View style={[styles.iconWrap, active ? styles.iconWrapActive : null]}>
                <Icon
                  color={active ? styles.active.color : styles.inactive.color}
                  size={22}
                  strokeWidth={active ? 2.2 : 1.8}
                />
              </View>
              <Text
                numberOfLines={1}
                style={[styles.label, active ? styles.active : styles.inactive]}
              >
                {domain.label}
              </Text>
            </MotionPressable>
          );
        })}
      </View>
    </View>
  );
}

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    safeWrap: {
      alignItems: "center",
      backgroundColor: colors.background,
      paddingHorizontal: v2Spacing.md,
      paddingTop: v2Spacing.xs,
    },
    root: {
      alignItems: "center",
      alignSelf: "stretch",
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderRadius: v2Radius.hero,
      borderWidth: StyleSheet.hairlineWidth,
      flexDirection: "row",
      justifyContent: "space-between",
      maxWidth: v2Layout.bottomNavMaxWidth,
      minHeight: v2Layout.bottomNavHeight,
      paddingHorizontal: v2Spacing.xs,
      paddingVertical: v2Spacing.xs,
    },
    item: {
      alignItems: "center",
      flex: 1,
      gap: 2,
      justifyContent: "center",
      minHeight: v2Layout.touchTarget,
      minWidth: 0,
    },
    iconWrap: {
      alignItems: "center",
      borderRadius: v2Radius.pill,
      height: 30,
      justifyContent: "center",
      width: 42,
    },
    iconWrapActive: {
      backgroundColor: colors.primarySoft,
    },
    label: {
      fontSize: 11,
      fontWeight: "600",
      lineHeight: 14,
    },
    active: {
      color: colors.primaryDark,
    },
    inactive: {
      color: colors.muted,
    },
  });
}
