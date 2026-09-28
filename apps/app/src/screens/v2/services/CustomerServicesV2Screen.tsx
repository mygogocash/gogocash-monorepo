import { Fragment, useCallback, useMemo } from "react";
import { StyleSheet, View } from "react-native";
import { useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { buildProtectedLoginRedirect } from "@mobile/auth/routeGuard";
import { useAuthGuardSession } from "@mobile/auth/useAuthGuardSession";
import { trackGoGoPassEntryTapped } from "@mobile/billing/gogopassTelemetry";
import { AccountPageShell } from "@mobile/components/AccountPageShell";
import { SpringPressable } from "@mobile/components/SpringPressable";
import { ListRowV2 } from "@mobile/components/v2/ListRowV2";
import { SectionHeaderV2 } from "@mobile/components/v2/SectionHeaderV2";
import { ServiceTile } from "@mobile/components/v2/ServiceTile";
import { serviceIcon } from "@mobile/components/v2/serviceIcons";
import { StatusChip } from "@mobile/components/v2/StatusChip";
import { SurfaceCard } from "@mobile/components/v2/SurfaceCard";
import { mobileShellLayout } from "@mobile/design/webDesignParity";
import { useCopy } from "@mobile/i18n/useCopy";
import type { CustomerServiceEntry } from "@mobile/navigation/customerServiceRegistry";
import { useCustomerServices } from "@mobile/navigation/useCustomerServices";
import { useOpenCustomerV2Link } from "@mobile/navigation/useOpenCustomerV2Link";
import { Text } from "@mobile/theme/AppText";
import { ChevronLeft } from "@mobile/theme/icons";
import { motion } from "@mobile/theme/motion";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { v2Space, v2Surfaces } from "@mobile/theme/v2Tokens";

import {
  groupCustomerServices,
  serviceDescription,
  serviceGroupTitle,
  serviceLabel,
  yourServices,
} from "@mobile/screens/v2/services/serviceDirectory";

/**
 * Same rule as Home's launcher: a protected route goes through sign-in and
 * back. Tab services (Shop, Quest) return to the existing (tabs) navigator.
 */
function useOpenService() {
  const openLink = useOpenCustomerV2Link();
  const { ready, isAuthed } = useAuthGuardSession();
  return useCallback(
    (service: CustomerServiceEntry) => {
      if (service.state !== "available") return;
      // GoGoPass funnel (brief section 8): the More tile is an entry surface.
      if (service.id === "membership") trackGoGoPassEntryTapped("more_tile");
      const href =
        ready && isAuthed
          ? service.href
          : (buildProtectedLoginRedirect(service.href) ?? service.href);
      openLink(href);
    },
    [isAuthed, openLink, ready],
  );
}

/**
 * v2 More (/services), Gojek "All services" pattern: a "Your services" tile
 * grid (Home's set) and then every eligible service in categorised rows with
 * a one-line description. Items come only from useCustomerServices(), so a
 * hidden service is absent and GoLink "coming soon" is visible but inert.
 */
export function CustomerServicesV2Screen() {
  const tc = useCopy();
  const router = useRouter();
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const insets = useSafeAreaInsets();
  const services = useCustomerServices();
  const openService = useOpenService();
  const shortcuts = useMemo(() => yourServices(services), [services]);
  const groups = useMemo(() => groupCustomerServices(services), [services]);

  return (
    <AccountPageShell activeRouteId="home" contentEdgeToEdge title={tc("All services")}>
      <View
        style={[
          styles.page,
          { backgroundColor: surfaces.page, paddingTop: insets.top + v2Space.xs },
        ]}
        testID="services-v2-screen"
      >
        <View style={styles.content}>
          <View style={styles.headerRow}>
            <SpringPressable
              // Sub-page convention (ProfileSubPageFrame): announce where Back lands from.
              accessibilityLabel={`${tc("Back")}: ${tc("All services")}`}
              accessibilityRole="button"
              contentStyle={[styles.back, { backgroundColor: colors.fieldMuted }]}
              onPress={() =>
                router.canGoBack() ? router.back() : router.replace("/")
              }
              pressScale={motion.scale.tabIconPress}
            >
              <ChevronLeft color={surfaces.inkStrong} size={22} />
            </SpringPressable>
            <Text
              accessibilityRole="header"
              numberOfLines={2}
              style={[styles.title, { color: surfaces.inkStrong }]}
            >
              {tc("All services")}
            </Text>
          </View>

          {shortcuts.length > 0 ? (
            <View style={styles.section}>
              <SectionHeaderV2 title={tc("Your services")} />
              <View style={styles.grid} testID="services-v2-grid">
                {shortcuts.map((service, index) => {
                  const label = serviceLabel(service, tc);
                  const soon = service.state === "comingSoon";
                  return (
                    <ServiceTile
                      accessibilityLabel={
                        soon ? `${label}, ${tc("Coming soon")}` : label
                      }
                      badge={soon ? tc("Soon") : undefined}
                      disabled={soon}
                      entranceKey="services-v2"
                      id={service.id}
                      index={index}
                      key={service.id}
                      label={label}
                      onPress={() => openService(service)}
                      testID={`services-v2-tile-${service.id}`}
                    />
                  );
                })}
              </View>
            </View>
          ) : null}

          {groups.map((group) => (
            <View key={group.id} style={styles.section} testID={`services-v2-group-${group.id}`}>
              <SectionHeaderV2 title={serviceGroupTitle(group.id, tc)} />
              <SurfaceCard style={styles.groupCard}>
                {group.services.map((service, index) => {
                  const label = serviceLabel(service, tc);
                  const description = serviceDescription(service.id, tc) ?? undefined;
                  const soon = service.state === "comingSoon";
                  return (
                    <Fragment key={service.id}>
                      {index > 0 ? (
                        <View
                          style={[
                            styles.divider,
                            { backgroundColor: surfaces.borderSubtle },
                          ]}
                        />
                      ) : null}
                      <ListRowV2
                        accessibilityLabel={
                          description ? `${label}, ${description}` : label
                        }
                        icon={serviceIcon(service.id)}
                        onPress={soon ? undefined : () => openService(service)}
                        subtitle={description}
                        testID={`services-v2-row-${service.id}`}
                        title={label}
                        tone={soon ? "more" : service.id}
                        trailing={
                          soon ? <StatusChip label={tc("Soon")} tone="neutral" /> : undefined
                        }
                      />
                    </Fragment>
                  );
                })}
              </SurfaceCard>
            </View>
          ))}
        </View>
      </View>
    </AccountPageShell>
  );
}

const styles = StyleSheet.create({
  page: {
    flexGrow: 1,
    paddingBottom: mobileShellLayout.bottomNavClearance + 18,
  },
  content: {
    width: "100%",
    maxWidth: 720,
    alignSelf: "center",
    gap: v2Space.module,
    paddingHorizontal: v2Space.gutter,
  },
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: v2Space.sm,
  },
  back: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: "center",
    justifyContent: "center",
  },
  title: {
    flex: 1,
    fontSize: 22,
    lineHeight: 28,
    fontWeight: "800",
  },
  section: {
    gap: v2Space.sm,
  },
  grid: {
    flexDirection: "row",
    flexWrap: "wrap",
    rowGap: v2Space.md,
  },
  groupCard: {
    paddingHorizontal: v2Space.md,
  },
  divider: {
    height: StyleSheet.hairlineWidth,
    marginLeft: 52,
  },
});
