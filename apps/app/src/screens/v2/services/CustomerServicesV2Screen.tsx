import { Fragment, useCallback, useMemo, useState } from "react";
import { AccessibilityInfo, StyleSheet, View } from "react-native";
import { useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { trackClientEvent } from "@mobile/analytics/bus";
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
import {
  HOME_SERVICE_SLOTS,
  isHomePinnableService,
  type CustomerServiceEntry,
} from "@mobile/navigation/customerServiceRegistry";
import {
  clearHomeServicePreference,
  saveHomeServicePreference,
  useHomeServicePreference,
} from "@mobile/navigation/homeServicePreference";
import { useCustomerServices } from "@mobile/navigation/useCustomerServices";
import { useOpenCustomerV2Link } from "@mobile/navigation/useOpenCustomerV2Link";
import { Text } from "@mobile/theme/AppText";
import { ChevronLeft } from "@mobile/theme/icons";
import { motion } from "@mobile/theme/motion";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { v2Shape, v2Space, v2Surfaces, v2Type } from "@mobile/theme/v2Tokens";

import {
  canPinMoreServices,
  groupCustomerServices,
  keepIneligiblePins,
  movePinnedService,
  pinService,
  serviceDescription,
  serviceGroupTitle,
  serviceLabel,
  unpinService,
  yourServices,
} from "@mobile/screens/v2/services/serviceDirectory";
import {
  YourServicesAddControl,
  YourServicesEditList,
  YourServicesResetButton,
} from "@mobile/screens/v2/services/YourServicesEditor";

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
 * "Your services" edit mode: every change saves at once (Home updates through
 * the shared preference), is announced to screen readers, and reports one
 * `home_services_customized` event with the registry id — never a label.
 */
function useYourServicesEditor(
  services: readonly CustomerServiceEntry[],
  pinned: readonly CustomerServiceEntry[],
  stored: readonly string[] | null,
  tc: ReturnType<typeof useCopy>,
) {
  const ids = useMemo(() => pinned.map((service) => service.id), [pinned]);
  const commit = useCallback(
    (
      next: readonly string[] | null,
      action: "add" | "remove" | "move",
      service: CustomerServiceEntry,
      message: string,
    ) => {
      if (!next) return;
      // Edits act on what the member sees; saved pins that are not eligible
      // today ride along so they return when they are.
      void saveHomeServicePreference(keepIneligiblePins(next, stored, services));
      trackClientEvent("home_services_customized", {
        action,
        service_id: service.id,
        count: next.length,
      });
      AccessibilityInfo.announceForAccessibility(message);
    },
    [services, stored],
  );
  return {
    add: (service: CustomerServiceEntry) =>
      commit(
        pinService(ids, service.id),
        "add",
        service,
        tc("{service} added to your services", { service: serviceLabel(service, tc) }),
      ),
    remove: (service: CustomerServiceEntry) =>
      commit(
        unpinService(ids, service.id),
        "remove",
        service,
        tc("{service} removed from your services", { service: serviceLabel(service, tc) }),
      ),
    move: (service: CustomerServiceEntry, direction: "up" | "down") =>
      commit(
        movePinnedService(ids, service.id, direction),
        "move",
        service,
        direction === "up"
          ? tc("{service} moved up", { service: serviceLabel(service, tc) })
          : tc("{service} moved down", { service: serviceLabel(service, tc) }),
      ),
    reset: () => {
      void clearHomeServicePreference();
      trackClientEvent("home_services_customized", {
        action: "reset",
        count: yourServices(services, null).length,
      });
      AccessibilityInfo.announceForAccessibility(tc("Your services are back to the default"));
    },
  };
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
  const { preference, ready: preferenceReady } = useHomeServicePreference();
  const [editing, setEditing] = useState(false);
  const shortcuts = useMemo(
    () => yourServices(services, preference),
    [preference, services],
  );
  const groups = useMemo(() => groupCustomerServices(services), [services]);
  const editor = useYourServicesEditor(services, shortcuts, preference, tc);
  const pinnedIds = useMemo(
    () => new Set(shortcuts.map((service) => service.id)),
    [shortcuts],
  );
  const full = !canPinMoreServices([...pinnedIds]);
  const limitNote = tc("You can pin up to {count} services", {
    count: HOME_SERVICE_SLOTS,
  });
  // Edit only once the saved order is read: an edit built on the default list
  // before then would overwrite the member's saved order.
  const canEdit = preferenceReady && shortcuts.length > 0;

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
            {canEdit ? (
              <SpringPressable
                accessibilityLabel={editing ? tc("Done") : tc("Edit your services")}
                accessibilityRole="button"
                contentStyle={[styles.editToggle, { backgroundColor: colors.primarySoft }]}
                onPress={() => setEditing((current) => !current)}
                pressScale={motion.scale.tabIconPress}
                testID="services-v2-edit-toggle"
              >
                <Text style={[styles.editToggleText, { color: colors.accentSoft }]}>
                  {editing ? tc("Done") : tc("Edit")}
                </Text>
              </SpringPressable>
            ) : null}
          </View>

          {canEdit && editing ? (
            <View style={styles.section} testID="services-v2-editing">
              <SectionHeaderV2
                subtitle={tc("Add, remove or reorder the services on Home")}
                title={tc("Your services")}
              />
              <YourServicesEditList
                onMove={editor.move}
                onRemove={editor.remove}
                pinned={shortcuts}
                tc={tc}
              />
              <YourServicesResetButton
                disabled={preference === null}
                label={tc("Reset to default")}
                onPress={editor.reset}
              />
            </View>
          ) : null}

          {canEdit && !editing ? (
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
                        // Editing never navigates away mid-edit.
                        onPress={soon || editing ? undefined : () => openService(service)}
                        subtitle={description}
                        testID={`services-v2-row-${service.id}`}
                        title={label}
                        tone={soon ? "more" : service.id}
                        trailing={
                          editing ? (
                            <YourServicesAddControl
                              full={full}
                              limitNote={limitNote}
                              onAdd={editor.add}
                              pinnable={isHomePinnableService(service.id)}
                              pinned={pinnedIds.has(service.id)}
                              service={service}
                              tc={tc}
                            />
                          ) : soon ? (
                            <StatusChip label={tc("Soon")} tone="neutral" />
                          ) : undefined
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
  editToggle: {
    minWidth: 44,
    minHeight: 44,
    paddingHorizontal: v2Space.md,
    borderRadius: v2Shape.pill,
    alignItems: "center",
    justifyContent: "center",
  },
  editToggleText: {
    ...v2Type.label,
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
