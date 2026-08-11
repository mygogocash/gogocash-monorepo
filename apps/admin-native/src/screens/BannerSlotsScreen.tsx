/**
 * /banner and /banner/all-brand-page — banner slot scheduling.
 *
 * One screen for both surfaces. They are the same editor over the same
 * slot-keyed shape, differing only in which endpoint holds the slots, so the
 * confirmation wording has one implementation.
 *
 * Artwork is NOT editable here. The save omits `image_N`, which is exactly what
 * preserves the stored image — see bannerSlotApi. The phone job is taking a
 * slot down or changing when it runs, and doing that without a file picker is
 * the point rather than a limitation.
 */
import { useCallback, useEffect, useState } from "react";
import { FlatList, Pressable, StyleSheet, Text, View } from "react-native";

import {
  type BannerSlot,
  type BannerSurfaceId,
  BANNER_SURFACES,
  describeSlotSave,
  fetchBannerSurface,
  saveBannerSlot,
} from "@admin/api/bannerSlotApi";
import { getSharedAdminApiClient } from "@admin/api/sharedClient";
import { useSharedAdminSession } from "@admin/auth/AdminSessionProvider";
import { ConfirmWriteSheet } from "@admin/mutations/ConfirmWriteSheet";
import { useConfirmedMutation } from "@admin/mutations/useConfirmedMutation";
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

export function BannerSlotsScreen({ surface }: { surface: BannerSurfaceId }) {
  const styles = useThemedStyles(createBannerSlotsStyles);
  const [slots, setSlots] = useState<readonly BannerSlot[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [target, setTarget] = useState<BannerSlot | null>(null);

  const load = useCallback(async () => {
    try {
      setSlots(
        await fetchBannerSurface(await getSharedAdminApiClient(), surface),
      );
      setError(null);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not load.");
    }
  }, [surface]);

  useEffect(() => {
    void load();
  }, [load]);

  const run = useCallback(async () => {
    if (!target) return;
    await saveBannerSlot(await getSharedAdminApiClient(), surface, target);
    // Re-read: the server owns what a slot looks like after a write.
    await load();
  }, [target, surface, load]);

  const { state: sessionState } = useSharedAdminSession();

  // Default deny: the server has to say yes, and it re-says it every refresh.

  const writesEnabled =
    sessionState.status === "signed-in" && sessionState.identity.writesEnabled;

  const mutation = useConfirmedMutation(run, { writesEnabled });

  const askToggle = (slot: BannerSlot) => {
    const next = { ...slot, enabled: !slot.enabled };
    setTarget(next);
    const { effect, consequences } = describeSlotSave(surface, slot, next);
    mutation.request({ effect, band: "catalog", consequences });
  };

  return (
    <View style={styles.container}>
      <Text style={styles.heading}>{BANNER_SURFACES[surface].title}</Text>

      {error ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {error}
        </Text>
      ) : null}

      <FlatList
        data={slots as BannerSlot[]}
        keyExtractor={(item) => String(item.slot)}
        renderItem={({ item }) => (
          <View style={styles.row}>
            <Text style={styles.title}>
              Slot {item.slot} · {item.enabled ? "Live" : "Off"}
            </Text>
            <Text style={styles.meta}>
              {item.link.trim() || "No link"}
              {item.hasImage ? "" : " · no image"}
            </Text>
            <Text style={styles.meta}>
              {item.startDate || "no start"} → {item.endDate || "no end"}
            </Text>
            <Pressable
              accessibilityRole="button"
              onPress={() => askToggle(item)}
              style={styles.actionButton}
            >
              <Text style={styles.actionText}>
                {item.enabled ? "Take down" : "Put live"}
              </Text>
            </Pressable>
          </View>
        )}
      />

      <ConfirmWriteSheet
        error={mutation.error}
        failure={mutation.failure}
        intent={mutation.pendingIntent}
        isRunning={mutation.status === "running"}
        onCancel={() => {
          mutation.cancel();
          setTarget(null);
        }}
        onConfirm={() => void mutation.confirm()}
      />
    </View>
  );
}

/**
 * The take-down / put-live control was a bare `Text` with 6pt of padding —
 * around 32pt — and it is the control that changes what every customer sees on
 * the home page. It now goes through `buttonStyle` and its 44pt floor
 * (docs/UI_DESIGN_SYSTEM.md §1).
 *
 * `gap: 3` was off the 4-base grid; the label-over-value stack takes `space.hair`
 * like every other one in the app.
 */
function createBannerSlotsStyles(t: AdminTheme) {
  return StyleSheet.create({
    container: {
      ...screenContentStyle(t.layout.screenPadding, t.layout.maxContentWidth),
      ...screenStyle(t.colors),
      gap: space.sm,
    },
    heading: { ...typeScale.subtitle, color: t.colors.ink },
    /** Interactive: the row carries the toggle, so it takes the tap height. */
    row: {
      ...listRowStyle(t.colors, { interactive: true }),
      gap: space.hair,
      paddingVertical: space.md,
    },
    title: { ...typeScale.value, color: t.colors.ink },
    meta: { ...typeScale.body, color: t.colors.inkMuted },
    actionButton: {
      ...buttonStyle(t.colors, "secondary"),
      alignSelf: "flex-start",
      marginTop: space.xs,
    },
    actionText: buttonTextStyle(t.colors, "secondary"),
    error: { ...typeScale.body, color: t.colors.dangerText },
  });
}
