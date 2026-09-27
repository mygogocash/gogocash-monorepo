import { useAuthGuardSession } from "@mobile/auth/useAuthGuardSession";
import { buildProtectedLoginRedirect } from "@mobile/auth/routeGuard";
import { useRouter } from "expo-router";
import { View, StyleSheet } from "react-native";
import { SpringPressable } from "@mobile/components/SpringPressable";
import { ServiceTile } from "@mobile/components/v2/ServiceTile";
import { useCopy } from "@mobile/i18n/useCopy";
import type { CustomerServiceEntry } from "@mobile/navigation/customerServiceRegistry";
import { Text } from "@mobile/theme/AppText";
import { pickThemed } from "@mobile/theme/colorPalettes";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { ArrowRight, Gift } from "@mobile/theme/icons";
import { motion } from "@mobile/theme/motion";
import { v2Shape } from "@mobile/theme/v2Tokens";

function useServiceNavigation() {
  const router = useRouter();
  const { ready, isAuthed } = useAuthGuardSession();
  return (href: string) =>
    router.push(
      (ready && isAuthed
        ? href
        : (buildProtectedLoginRedirect(href) ?? href)) as never,
    );
}

/*
 * GoGoPass strip (Gojek's GoPlus strip): a slim deep-brand band under the
 * grid, rendered only when the registry says membership is available to this
 * member. No "save up to" line — that would need prices the API did not send.
 */
export function HomeMembershipStrip({
  service,
}: {
  service?: CustomerServiceEntry;
}) {
  const { colors } = useTheme();
  const tc = useCopy();
  const openService = useServiceNavigation();
  if (!service || service.state !== "available") return null;
  const label = colors.isDark ? colors.ink : colors.white;
  const plate = colors.isDark ? colors.primarySoft : colors.accentSoft;
  return (
    <SpringPressable
      accessibilityRole="button"
      accessibilityLabel={tc("Explore GoGoPass")}
      onPress={() => openService(service.href)}
      pressScale={motion.scale.subtlePress}
      contentStyle={[
        styles.membership,
        {
          backgroundColor: plate,
          borderColor: pickThemed(colors, plate, "#1F5C4C"),
        },
      ]}
    >
      <View style={[styles.membershipBadge, { backgroundColor: label }]}>
        <Gift color={plate} size={16} weight="fill" />
      </View>
      <Text numberOfLines={1} style={[styles.membershipLabel, { color: label }]}>
        {tc("Explore GoGoPass")}
      </Text>
      <View style={[styles.membershipArrow, { backgroundColor: label }]}>
        <ArrowRight color={plate} size={14} weight="bold" />
      </View>
    </SpringPressable>
  );
}

/*
 * The v2 service grid: four columns of Gojek-pattern tiles, a short last row
 * left-aligned (never padded with fillers). Coming-soon services stay visible
 * as a disabled tile with a muted "Soon" badge; hidden services never arrive
 * here (resolveCustomerServices already dropped them).
 */
export function HomeServiceLauncher({
  services,
  entranceKey = "service-launcher",
}: {
  services: readonly CustomerServiceEntry[];
  /** Session-entrance group, so Home and More each greet once. */
  entranceKey?: string;
}) {
  const tc = useCopy();
  const openService = useServiceNavigation();
  return (
    <View style={styles.grid} testID="customer-service-launcher">
      {services.map((service, index) => {
        const disabled = service.state === "comingSoon";
        const label = tc(service.label);
        return (
          <ServiceTile
            key={service.id}
            // The disabled state is spoken, not only painted (as on More).
            accessibilityLabel={
              disabled ? `${label}, ${tc("Coming soon")}` : label
            }
            badge={disabled ? tc("Soon") : undefined}
            disabled={disabled}
            entranceKey={entranceKey}
            id={service.id}
            index={index}
            label={label}
            onPress={() => openService(service.href)}
          />
        );
      })}
    </View>
  );
}
const styles = StyleSheet.create({
  membership: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    minHeight: 44,
    paddingLeft: 8,
    paddingRight: 10,
    borderRadius: v2Shape.strip,
    borderWidth: 1,
  },
  membershipBadge: {
    width: 28,
    height: 28,
    borderRadius: v2Shape.pill,
    alignItems: "center",
    justifyContent: "center",
  },
  membershipLabel: {
    flex: 1,
    fontSize: 15,
    lineHeight: 20,
    fontWeight: "600",
  },
  membershipArrow: {
    width: 24,
    height: 24,
    borderRadius: v2Shape.pill,
    alignItems: "center",
    justifyContent: "center",
  },
  grid: {
    flexDirection: "row",
    flexWrap: "wrap",
    rowGap: 12,
    width: "100%",
  },
});
