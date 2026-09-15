import { Redirect } from "expo-router";
import { useMemo, useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";

import { DualPaneLayout } from "@mobile/components/layout/DualPaneLayout";
import { useWindowLayout } from "@mobile/hooks/useWindowLayout";
import { useThemeColors } from "@mobile/theme/ThemeProvider";
import { Text } from "@mobile/theme/AppText";

/**
 * Foldable dual-pane lab (dev / explicit preview flag only).
 * Open at ~960×800 to verify list|detail + hinge gutter without catalog seed data.
 *
 * Access when `__DEV__` OR `EXPO_PUBLIC_DUAL_PANE_PREVIEW=1`. Store builds
 * without the flag redirect home.
 */
const DEMO_SHOPS = [
  { id: "grocery-galaxy", name: "Grocery Galaxy", rate: "8%" },
  { id: "fashion-orbit", name: "Fashion Orbit", rate: "12%" },
  { id: "travel-nest", name: "Travel Nest", rate: "6%" },
] as const;

const previewEnabled =
  typeof __DEV__ !== "undefined" && __DEV__
    ? true
    : process.env.EXPO_PUBLIC_DUAL_PANE_PREVIEW === "1";

export default function DualPanePreviewRoute() {
  const colors = useThemeColors();
  const layout = useWindowLayout();
  const [selectedId, setSelectedId] = useState<string>(DEMO_SHOPS[0].id);
  const selected = useMemo(
    () => DEMO_SHOPS.find((shop) => shop.id === selectedId) ?? DEMO_SHOPS[0],
    [selectedId],
  );

  if (!previewEnabled) {
    return <Redirect href="/" />;
  }

  const list = (
    <View style={styles.list} testID="dual-pane-preview-list">
      <Text style={[styles.listTitle, { color: colors.ink }]}>Shops</Text>
      <Text style={[styles.meta, { color: colors.muted }]}>
        size={layout.sizeClass} dual={String(layout.canDualPane)} posture=
        {layout.posture}
      </Text>
      {DEMO_SHOPS.map((shop) => {
        const active = shop.id === selected.id;
        return (
          <Pressable
            accessibilityRole="button"
            key={shop.id}
            onPress={() => setSelectedId(shop.id)}
            style={[
              styles.row,
              {
                backgroundColor: active ? colors.primarySoft : colors.card,
                borderColor: colors.border,
              },
            ]}
            testID={`dual-pane-preview-shop-${shop.id}`}
          >
            <Text style={[styles.rowTitle, { color: colors.ink }]}>
              {shop.name}
            </Text>
            <Text style={[styles.rowMeta, { color: colors.muted }]}>
              {shop.rate} cashback
            </Text>
          </Pressable>
        );
      })}
    </View>
  );

  const detail = (
    <View style={styles.detail} testID="dual-pane-preview-detail">
      <Text style={[styles.detailTitle, { color: colors.ink }]}>
        {selected.name}
      </Text>
      <Text style={[styles.detailBody, { color: colors.muted }]}>
        Demo detail pane for foldable QA. Width-class dual-pane should keep this
        list mounted while the detail updates.
      </Text>
      <Text style={[styles.detailRate, { color: colors.primaryDark }]}>
        Up to {selected.rate}
      </Text>
    </View>
  );

  return (
    <View
      style={[styles.root, { backgroundColor: colors.background }]}
      testID="dual-pane-preview-root"
    >
      <DualPaneLayout
        collapseToStack={!layout.canDualPane}
        detail={detail}
        hasDetail
        hingeBounds={layout.hingeBounds}
        isSeparating={layout.isSeparating}
        list={list}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    minHeight: "100%",
    width: "100%",
  },
  list: {
    flex: 1,
    gap: 10,
    padding: 16,
  },
  listTitle: {
    fontSize: 22,
    fontWeight: "700",
  },
  meta: {
    fontSize: 13,
    marginBottom: 8,
  },
  row: {
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    gap: 4,
    paddingHorizontal: 12,
    paddingVertical: 12,
  },
  rowTitle: {
    fontSize: 17,
    fontWeight: "600",
  },
  rowMeta: {
    fontSize: 15,
  },
  detail: {
    flex: 1,
    gap: 12,
    padding: 24,
  },
  detailTitle: {
    fontSize: 28,
    fontWeight: "700",
  },
  detailBody: {
    fontSize: 17,
    lineHeight: 22,
    maxWidth: 520,
  },
  detailRate: {
    fontSize: 20,
    fontWeight: "700",
  },
});
