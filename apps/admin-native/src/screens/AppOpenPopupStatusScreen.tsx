/**
 * /banner/popup-history — app-open popup status.
 *
 * This route was previously marked `blocked` in the registry with a reason
 * describing a slot-keyed config editor. That reason was copied across the
 * whole /banner group and is FALSE here: this page renders two status sections,
 * its only buttons are refetch, and its only navigation points at a different
 * route. It is a read screen and always was.
 *
 * Ported without the inactive-slots section. That half derives from
 * `apps/admin/src/lib/bannerSlotStatus.ts` (221 lines, admin-local), and
 * copying it here would fork the derivation that decides whether a slot counts
 * as live. Sharing it is its own change; see the registry note.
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
} from "@gogocash/contracts";

import { fetchAdminAppOpenPopups } from "@admin/api/appOpenPopupApi";
import { getSharedAdminApiClient } from "@admin/api/sharedClient";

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
  const [popups, setPopups] = useState<readonly AppOpenPopup[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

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

  useEffect(() => {
    void load();
  }, [load]);

  const at = now();
  const summary = summarizeAppOpenPopupStatuses(popups, at);

  return (
    <View style={styles.container}>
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

      <Pressable accessibilityRole="button" onPress={() => void load()}>
        <Text style={styles.refresh}>Refresh</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, gap: 8, padding: 16 },
  heading: { fontSize: 12, fontWeight: "500" },
  summary: { fontSize: 14 },
  row: {
    flexDirection: "row",
    gap: 8,
    justifyContent: "space-between",
    paddingVertical: 10,
  },
  title: { fontSize: 15, fontWeight: "500" },
  status: { fontSize: 13 },
  empty: { fontSize: 14, paddingVertical: 12 },
  error: { fontSize: 13 },
  refresh: { fontSize: 14, fontWeight: "500", paddingVertical: 8 },
});
