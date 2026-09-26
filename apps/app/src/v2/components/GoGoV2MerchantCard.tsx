import { Image as ExpoImage } from "expo-image";
import { StyleSheet, View } from "react-native";

import { ArrowRight } from "@mobile/theme/icons";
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

export type GoGoV2MerchantCardProps = {
  readonly name: string;
  readonly cashbackLabel: string;
  readonly kicker?: string;
  readonly logoUri?: string | null;
  readonly onPress: () => void;
};

function merchantInitial(name: string): string {
  const value = name.trim();
  return value.length > 0 ? value.slice(0, 1).toUpperCase() : "G";
}

export function GoGoV2MerchantCard({
  name,
  cashbackLabel,
  kicker,
  logoUri,
  onPress,
}: GoGoV2MerchantCardProps) {
  const styles = useThemedStyles(createStyles);

  return (
    <MotionPressable
      accessibilityLabel={`${name}, ${cashbackLabel} cashback`}
      accessibilityRole="button"
      onPress={onPress}
      style={styles.root}
    >
      <View style={styles.logoWrap}>
        {logoUri ? (
          <ExpoImage
            accessibilityLabel={`${name} logo`}
            contentFit="contain"
            source={{ uri: logoUri }}
            style={styles.logo}
          />
        ) : (
          <Text style={styles.initial}>{merchantInitial(name)}</Text>
        )}
      </View>

      {kicker ? (
        <Text numberOfLines={1} style={styles.kicker}>
          {kicker}
        </Text>
      ) : null}

      <Text numberOfLines={1} style={styles.name}>
        {name}
      </Text>

      <View style={styles.cashbackRow}>
        <Text numberOfLines={1} style={styles.cashback}>
          {cashbackLabel}
        </Text>
        <ArrowRight color={styles.arrow.color} size={16} strokeWidth={2} />
      </View>
    </MotionPressable>
  );
}

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    root: {
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderRadius: v2Radius.card,
      borderWidth: StyleSheet.hairlineWidth,
      gap: v2Spacing.xs,
      padding: v2Spacing.sm,
      width: v2Layout.merchantCardWidth,
    },
    logoWrap: {
      alignItems: "center",
      alignSelf: "stretch",
      aspectRatio: 1.35,
      backgroundColor: colors.fieldMuted,
      borderRadius: v2Radius.control,
      justifyContent: "center",
      overflow: "hidden",
    },
    logo: {
      height: "72%",
      width: "72%",
    },
    initial: {
      color: colors.primaryDark,
      fontSize: 28,
      fontWeight: "800",
    },
    kicker: {
      color: colors.muted,
      fontSize: 11,
      fontWeight: "600",
      lineHeight: 15,
      textTransform: "uppercase",
    },
    name: {
      color: colors.ink,
      fontSize: v2Typography.bodyEmphasis,
      fontWeight: "700",
      lineHeight: 21,
    },
    cashbackRow: {
      alignItems: "center",
      flexDirection: "row",
      gap: v2Spacing.xs,
      justifyContent: "space-between",
    },
    cashback: {
      color: colors.primaryDark,
      flex: 1,
      fontSize: v2Typography.body,
      fontWeight: "700",
      lineHeight: 20,
    },
    arrow: {
      color: colors.primaryDark,
    },
  });
}
