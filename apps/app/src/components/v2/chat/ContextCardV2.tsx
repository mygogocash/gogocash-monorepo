import { StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";

import { SpringPressable } from "@mobile/components/SpringPressable";
import { StatusChip } from "@mobile/components/v2/StatusChip";
import { SurfaceCard } from "@mobile/components/v2/SurfaceCard";
import { Text } from "@mobile/theme/AppText";
import { Banknote, ChevronRight, Storefront } from "@mobile/theme/icons";
import { motion } from "@mobile/theme/motion";
import { useTheme } from "@mobile/theme/ThemeProvider";
import {
  v2Shape,
  v2Space,
  v2StatusTone,
  v2Surfaces,
  v2Type,
  type StatusToneId,
} from "@mobile/theme/v2Tokens";

/*
 * The claim or withdrawal a conversation is about (plan §10.4): a 40dp plate,
 * the shop (15/600), the date caption, the amount in strong ink only when the
 * source stored one (never recomputed, never coloured), the source state in a
 * labelled StatusChip, and a "View" link. Every string arrives translated.
 */
export function ContextCardV2({
  amount = null,
  caption,
  kind,
  onView,
  status,
  style,
  testID,
  title,
  viewLabel,
}: {
  readonly amount?: string | null;
  readonly caption: string | null;
  readonly kind: "claim" | "withdrawal";
  readonly onView?: () => void;
  readonly status: { readonly label: string; readonly tone: StatusToneId };
  readonly style?: StyleProp<ViewStyle>;
  readonly testID?: string;
  readonly title: string;
  readonly viewLabel: string;
}) {
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const neutral = v2StatusTone(colors, "neutral");
  const action = v2StatusTone(colors, "success").fg;
  const Icon = kind === "claim" ? Storefront : Banknote;
  return (
    <SurfaceCard style={[styles.card, style]} testID={testID}>
      <View accessible accessibilityLabel={[title, caption, amount, status.label].filter(Boolean).join(", ")} style={styles.main}>
        <View
          accessibilityElementsHidden
          aria-hidden
          importantForAccessibility="no-hide-descendants"
          style={[styles.plate, { backgroundColor: neutral.tint }]}
        >
          <Icon color={neutral.fg} size={22} weight="duotone" />
        </View>
        <View style={styles.copy}>
          <Text numberOfLines={1} style={[styles.title, { color: surfaces.inkStrong }]}>
            {title}
          </Text>
          {caption ? (
            <Text numberOfLines={1} style={[styles.caption, { color: neutral.fg }]}>
              {caption}
            </Text>
          ) : null}
          {amount ? (
            <Text style={[v2Type.amount, { color: surfaces.inkStrong }]}>{amount}</Text>
          ) : null}
          <StatusChip label={status.label} tone={status.tone} />
        </View>
      </View>
      {onView ? (
        <SpringPressable
          accessibilityLabel={`${viewLabel}, ${title}`}
          accessibilityRole="link"
          contentStyle={styles.view}
          onPress={onView}
          pressScale={motion.scale.subtlePress}
          testID={testID ? `${testID}-view` : undefined}
        >
          <Text style={[styles.viewText, { color: action }]}>{viewLabel}</Text>
          <View accessibilityElementsHidden aria-hidden importantForAccessibility="no-hide-descendants">
            <ChevronRight color={action} size={16} weight="bold" />
          </View>
        </SpringPressable>
      ) : null}
    </SurfaceCard>
  );
}

const styles = StyleSheet.create({
  card: {
    alignItems: "center",
    flexDirection: "row",
    gap: v2Space.xs,
    paddingLeft: v2Space.sm,
    paddingVertical: v2Space.sm,
  },
  main: {
    alignItems: "flex-start",
    flex: 1,
    flexDirection: "row",
    gap: v2Space.sm,
  },
  plate: {
    alignItems: "center",
    borderRadius: v2Shape.logo,
    height: 40,
    justifyContent: "center",
    width: 40,
  },
  copy: {
    flex: 1,
    gap: 2,
  },
  title: {
    fontSize: 15,
    fontWeight: "600",
    lineHeight: 22,
  },
  caption: {
    fontSize: 13,
    lineHeight: 18,
    marginBottom: v2Space.xxs,
  },
  view: {
    alignItems: "center",
    flexDirection: "row",
    gap: 2,
    minHeight: 44,
    paddingHorizontal: v2Space.sm,
  },
  viewText: {
    fontSize: 15,
    fontWeight: "700",
    lineHeight: 22,
  },
});
