import { useAuthGuardSession } from "@mobile/auth/useAuthGuardSession";
import { buildProtectedLoginRedirect } from "@mobile/auth/routeGuard";
import { trackGoGoPassEntryTapped } from "@mobile/billing/gogopassTelemetry";
import { useRouter } from "expo-router";
import { View, StyleSheet } from "react-native";
import { ServiceTile, ServiceTileFootprint } from "@mobile/components/v2/ServiceTile";
import { useCopy } from "@mobile/i18n/useCopy";
import type { CustomerServiceEntry } from "@mobile/navigation/customerServiceRegistry";

export function useServiceNavigation() {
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
 * The v2 service grid: four columns of Gojek-pattern tiles, a short last row
 * left-aligned (never padded with fillers). Coming-soon services stay visible
 * as a disabled tile with a muted "Soon" badge; hidden services never arrive
 * here (resolveCustomerServices already dropped them).
 */
export function HomeServiceLauncher({
  services,
  entranceKey = "service-launcher",
  look = "art",
  soonBadge = true,
}: {
  services: readonly CustomerServiceEntry[];
  /** Local design mix "icons B" (legacy Home only). */
  look?: "art" | "bank";
  /** Local design mix: Soon tiles stay dimmed (and spoken) but drop the tag (owner, 2026-10-07). */
  soonBadge?: boolean;
  /** Session-entrance group, so Home and More each greet once. */
  entranceKey?: string;
}) {
  const tc = useCopy();
  const openService = useServiceNavigation();
  return (
    <View style={styles.grid} testID="customer-service-launcher">
      {services.map((service, index) => {
        const disabled = service.state === "comingSoon";
        // Local design mix: the bank menu's short favourites name (owner, 2026-10-08: ร้านโปรด).
        const label = tc(look === "bank" && service.id === "favorite" ? "Favorite shops" : service.label);
        return (
          <ServiceTile
            key={service.id}
            // The disabled state is spoken, not only painted (as on More).
            accessibilityLabel={
              disabled ? `${label}, ${tc("Coming soon")}` : label
            }
            badge={disabled && soonBadge ? tc("Soon") : undefined}
            disabled={disabled}
            entranceKey={entranceKey}
            id={service.id}
            index={index}
            label={label}
            look={look}
            onPress={() => {
              // GoGoPass funnel: the legacy and desktop All services tile.
              if (service.id === "membership") trackGoGoPassEntryTapped("more_tile");
              openService(service.href);
            }}
          />
        );
      })}
    </View>
  );
}
/** The grid's footprint for `services`, drawn with nothing (ServiceTileFootprint). */
export function HomeServiceLauncherFootprint({
  services,
}: {
  services: readonly CustomerServiceEntry[];
}) {
  const tc = useCopy();
  return (
    <View style={styles.grid}>
      {services.map((service) => (
        <ServiceTileFootprint key={service.id} label={tc(service.label)} />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  grid: {
    flexDirection: "row",
    flexWrap: "wrap",
    rowGap: 12,
    width: "100%",
  },
});
