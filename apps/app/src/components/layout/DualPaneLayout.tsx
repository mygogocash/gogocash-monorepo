import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";

import {
  resolveHingeGutterWidth,
  windowLayoutTokens,
} from "@mobile/design/webDesignParity";
import { useCopy } from "@mobile/i18n/useCopy";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { Text } from "@mobile/theme/AppText";
import { spacing, typography } from "@mobile/theme/tokens";

type HingeBounds = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export function DualPaneLayout({
  list,
  detail,
  hasDetail,
  listWidth = windowLayoutTokens.defaultListPaneWidth,
  hingeGutter,
  collapseToStack = false,
  isSeparating = false,
  hingeBounds = null,
  emptyMessage = "Select an item to see details",
}: {
  list: ReactNode;
  detail: ReactNode;
  hasDetail: boolean;
  listWidth?: number;
  hingeGutter?: number;
  /** When true (typically !canDualPane), stack to a single pane. */
  collapseToStack?: boolean;
  isSeparating?: boolean;
  hingeBounds?: HingeBounds | null;
  /** English source text. It goes through tc() here, so pass the English. */
  emptyMessage?: string;
}) {
  const styles = useThemedStyles(createDualPaneStyles);
  const tc = useCopy();
  const gutterWidth = resolveHingeGutterWidth(
    isSeparating,
    hingeBounds,
    hingeGutter,
  );

  if (collapseToStack) {
    return (
      <View style={styles.root} testID="dual-pane-layout">
        {hasDetail ? (
          <View style={styles.stackPane} testID="dual-pane-detail">
            {detail}
          </View>
        ) : (
          <View style={styles.stackPane} testID="dual-pane-list">
            {list}
          </View>
        )}
      </View>
    );
  }

  return (
    <View style={[styles.root, styles.row]} testID="dual-pane-layout">
      <View style={[styles.listPane, { width: listWidth }]} testID="dual-pane-list">
        {list}
      </View>
      {gutterWidth > 0 ? (
        <View
          style={[styles.hingeGutter, { width: gutterWidth }]}
          testID="dual-pane-hinge-gutter"
        />
      ) : null}
      <View style={styles.detailPane} testID="dual-pane-detail">
        {hasDetail ? (
          detail
        ) : (
          <View style={styles.empty} testID="dual-pane-empty">
            <Text style={styles.emptyText}>{tc(emptyMessage)}</Text>
          </View>
        )}
      </View>
    </View>
  );
}

function createDualPaneStyles(colors: ThemeColors) {
  return StyleSheet.create({
    root: {
      flex: 1,
      minHeight: 0,
      minWidth: 0,
      width: "100%",
    },
    row: {
      flexDirection: "row",
    },
    listPane: {
      borderRightColor: colors.border,
      borderRightWidth: StyleSheet.hairlineWidth,
      flexShrink: 0,
      minHeight: 0,
    },
    hingeGutter: {
      backgroundColor: colors.background,
      flexShrink: 0,
    },
    detailPane: {
      flex: 1,
      minHeight: 0,
      minWidth: 0,
    },
    stackPane: {
      flex: 1,
      minHeight: 0,
      minWidth: 0,
    },
    empty: {
      alignItems: "center",
      flex: 1,
      justifyContent: "center",
      paddingHorizontal: spacing.lg,
    },
    emptyText: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: typography.body,
      fontWeight: typography.labelWeight,
      textAlign: "center",
    },
  });
}
