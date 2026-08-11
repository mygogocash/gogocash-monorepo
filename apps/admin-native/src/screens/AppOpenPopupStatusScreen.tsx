/**
 * /banner/popup-history — app-open popup status.
 *
 * This route was previously marked `blocked` in the registry with a reason
 * describing a slot-keyed config editor. That reason was copied across the
 * whole /banner group and is FALSE here: this page renders two status sections,
 * its only buttons are refetch, and its only navigation points at a different
 * route. It is a read screen and always was.
 *
 * The inactive-slots section is ported against the SHARED derivation in
 * `@gogocash/contracts` (banner-slot-status.ts) — moved out of the web admin
 * so the two apps cannot disagree about whether a slot counts as live. It
 * covers the natively-ported surfaces (home, all-brands); the remaining web
 * surfaces stay reviewed on the web admin until they are ported.
 */
import { useCallback, useEffect, useState } from "react";
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";

import {
  type AppOpenPopup,
  getAppOpenPopupUiStatus,
  listInactiveBannerSlots,
} from "@gogocash/contracts";

import { fetchAdminAppOpenPopups } from "@admin/api/appOpenPopupApi";
import {
  BANNER_SURFACES,
  type BannerData,
  type BannerSurfaceId,
  fetchBannerSurfaceData,
} from "@admin/api/bannerSlotApi";
import { getSharedAdminApiClient } from "@admin/api/sharedClient";
import {
  buttonStyle,
  buttonTextStyle,
  listRowStyle,
  screenContentStyle,
  screenStyle,
  space,
  type as typeScale,
  useThemedStyles,
  type AdminTheme,
} from "@admin/theme";

const SURFACE_ORDER = Object.keys(BANNER_SURFACES) as BannerSurfaceId[];

export function summarizeAppOpenPopupStatuses(
  popups: readonly AppOpenPopup[],
  now: Date,
): { active: number; needsImage: number; scheduled: number } {
  return popups.reduce(
    (summary, popup) => {
      const status = getAppOpenPopupUiStatus(popup, now);
      if (status === "Active") summary.active += 1;
      if (status === "Needs image") summary.needsImage += 1;
      if (status === "Scheduled") summary.scheduled += 1;
      return summary;
    },
    { active: 0, needsImage: 0, scheduled: 0 },
  );
}

export function AppOpenPopupStatusScreen({
  now = () => new Date(),
}: {
  now?: () => Date;
}) {
  const styles = useThemedStyles(createPopupStatusStyles);
  const [popups, setPopups] = useState<readonly AppOpenPopup[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [surfaceData, setSurfaceData] = useState<Partial<
    Record<BannerSurfaceId, BannerData>
  > | null>(null);
  const [slotsError, setSlotsError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setIsLoading(true);
    try {
      setPopups(await fetchAdminAppOpenPopups(await getSharedAdminApiClient()));
      setError(null);
    } catch (caught) {
      // Rows are NOT cleared. "Could not load" and "there are no popups" are
      // different statements, and the second one would read as a live incident.
      setError(caught instanceof Error ? caught.message : "Could not load.");
    } finally {
      setIsLoading(false);
    }
  }, []);

  // Raw data in state, derivation at render: the inactive list depends on
  // `now`, and putting `now` in a fetch callback would refetch every render.
  const loadSlots = useCallback(async () => {
    try {
      const client = await getSharedAdminApiClient();
      const entries = await Promise.all(
        SURFACE_ORDER.map(async (surface) => {
          const data = await fetchBannerSurfaceData(client, surface);
          return [surface, data] as const;
        }),
      );
      setSurfaceData(Object.fromEntries(entries));
      setSlotsError(null);
    } catch (caught) {
      // Same rule as popups: a load failure must not read as "no inactive
      // slots" — that is a healthy statement this screen cannot make.
      setSlotsError(
        caught instanceof Error ? caught.message : "Could not load.",
      );
    }
  }, []);

  useEffect(() => {
    void load();
    void loadSlots();
  }, [load, loadSlots]);

  const at = now();
  const summary = summarizeAppOpenPopupStatuses(popups, at);
  const inactiveSections = SURFACE_ORDER.map((surface) => {
    const { title, managedSlots } = BANNER_SURFACES[surface];
    const rows = surfaceData?.[surface]
      ? listInactiveBannerSlots(surfaceData[surface], at)
          .filter((row) => managedSlots.some((m) => m.slot === row.slot))
          .map((row) => ({
            ...row,
            label:
              managedSlots.find((m) => m.slot === row.slot)?.label ??
              `Slot ${row.slot}`,
          }))
      : null;
    return { surface, title, rows };
  });

  return (
    <View style={styles.container} testID="popup-status-screen">
      <Text style={styles.heading}>Popup status · read only</Text>
      <Text style={styles.summary}>
        {summary.active} active · {summary.scheduled} scheduled ·{" "}
        {summary.needsImage} need an image
      </Text>

      {error ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {error}
        </Text>
      ) : null}

      {isLoading && popups.length === 0 ? (
        <ActivityIndicator accessibilityLabel="Loading popup status" />
      ) : null}

      <FlatList
        data={popups as AppOpenPopup[]}
        keyExtractor={(item) => String(item.id)}
        ListEmptyComponent={
          isLoading ? null : <Text style={styles.empty}>No popups.</Text>
        }
        renderItem={({ item }) => (
          <View style={styles.row}>
            {/* AppOpenPopup has NO title field. `order` is the server-assigned
                1-based slot and `link` is the destination, which together are
                what actually identifies a popup to an operator. */}
            <Text style={styles.title}>
              {item.order}. {item.link.trim() || "No link"}
            </Text>
            {/* Contracts derives the label so this screen, the web admin and
                the public feed cannot disagree about what "Active" means. */}
            <Text style={styles.status}>
              {getAppOpenPopupUiStatus(item, at)}
            </Text>
          </View>
        )}
      />

      <Text style={styles.heading}>Inactive banner slots · read only</Text>
      {slotsError ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {slotsError}
        </Text>
      ) : null}
      {inactiveSections.map(({ surface, title, rows }) => (
        <View key={surface} style={styles.section}>
          <Text style={styles.sectionTitle}>{title}</Text>
          {rows === null ? (
            slotsError ? null : (
              <Text style={styles.empty}>Loading…</Text>
            )
          ) : rows.length === 0 ? (
            <Text style={styles.empty}>
              No inactive slots (empty, incomplete, disabled, or past end
              date).
            </Text>
          ) : (
            rows.map((row) => (
              <View key={row.slot} style={styles.slotRow}>
                <Text style={styles.slotLabel}>{row.label}</Text>
                <Text style={styles.status}>
                  Inactive · {row.reason} · image {row.hasImageId ? "yes" : "no"}
                  {row.link.trim() ? ` · ${row.link.trim()}` : ""}
                </Text>
              </View>
            ))
          )}
        </View>
      ))}
      <Text style={styles.footnote}>
        Edit slots on /banner and /banner/all-brand-page. Other web surfaces
        are reviewed on the web admin.
      </Text>

      <Pressable
        accessibilityRole="button"
        onPress={() => {
          void load();
          void loadSlots();
        }}
        style={styles.refreshButton}
      >
        <Text style={styles.refreshText}>Refresh</Text>
      </Pressable>
    </View>
  );
}

/**
 * Refresh was a bare `Text` with 8pt of padding — around 36pt tall — and it is
 * the only control on the screen. It now goes through `buttonStyle`, which
 * carries the 44pt floor (docs/UI_DESIGN_SYSTEM.md §1).
 *
 * The section heads used a 12pt/500 face that read as a caption rather than as a
 * heading; they now take the micro column-head treatment, which is what a
 * "read only" band label actually is.
 */
function createPopupStatusStyles(t: AdminTheme) {
  return StyleSheet.create({
    container: {
      ...screenContentStyle(t.layout.screenPadding, t.layout.maxContentWidth),
      ...screenStyle(t.colors),
      gap: space.sm,
    },
    heading: {
      ...typeScale.micro,
      color: t.colors.inkMuted,
      textTransform: "uppercase",
    },
    summary: { ...typeScale.value, color: t.colors.ink },
    /** Read-only rows, so they may be denser than the tap floor. */
    row: {
      ...listRowStyle(t.colors, { interactive: false }),
      flexDirection: "row",
      gap: space.sm,
      justifyContent: "space-between",
    },
    title: { ...typeScale.value, color: t.colors.ink },
    status: { ...typeScale.body, color: t.colors.inkMuted },
    empty: {
      ...typeScale.value,
      color: t.colors.inkMuted,
      paddingVertical: space.md,
    },
    error: { ...typeScale.body, color: t.colors.dangerText },
    refreshButton: buttonStyle(t.colors, "secondary"),
    refreshText: buttonTextStyle(t.colors, "secondary"),
    section: { gap: space.hair, paddingTop: space.xs },
    sectionTitle: { ...typeScale.bodyStrong, color: t.colors.ink },
    slotRow: { gap: space.hair, paddingVertical: space.xs },
    slotLabel: { ...typeScale.value, color: t.colors.ink },
    footnote: {
      ...typeScale.caption,
      color: t.colors.inkSubtle,
      paddingTop: space.xs,
    },
  });
}
