import type { RefObject } from "react";
import { StyleSheet, Text, View } from "react-native";

import { MotionPressable } from "@mobile/components/MotionPressable";
import { useCopy } from "@mobile/i18n/useCopy";
import {
  ChevronLeft as ChevronLeftIcon,
  ChevronRight as ChevronRightIcon,
} from "@mobile/theme/icons";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { radii, spacing, typography } from "@mobile/theme/tokens";
import {
  formatWalletPageSummary,
  WALLET_TX_PAGE_SUMMARY_TEMPLATE,
} from "@mobile/wallet/transactionPagination";

export type WalletPaginationPlacement = "top" | "bottom";

/**
 * Transaction page controls, rendered ABOVE and BELOW the list (#1420).
 *
 * One component for both ends on purpose: the two toolbars must stay
 * identical, and a shopper who has read to the bottom of a 15-row page should
 * not have to scroll back up to move on. Placement only changes the testID (so
 * either end is addressable) and the spacing.
 */
export function WalletTransactionPagination({
  anchorRef,
  onChangePage,
  page,
  pageCount,
  placement,
  total,
}: {
  /** Scroll target for "changing page returns you to the top of the list". */
  anchorRef?: RefObject<View | null>;
  onChangePage: (page: number) => void;
  page: number;
  pageCount: number;
  placement: WalletPaginationPlacement;
  total: number;
}) {
  const styles = useThemedStyles(createWalletPaginationStyles);
  const { colors } = useTheme();
  const tc = useCopy();

  const atFirst = page <= 1;
  const atLast = page >= pageCount;

  return (
    <View
      accessibilityLabel={tc("Transaction pages")}
      accessibilityRole="toolbar"
      // collapsable={false} keeps the native view alive so the screen can
      // measureLayout() against it when paging scrolls the list back to top.
      collapsable={false}
      ref={anchorRef}
      style={[
        styles.pagination,
        placement === "bottom" ? styles.paginationBottom : null,
      ]}
      testID={`wallet-tx-pagination-${placement}`}
    >
      <MotionPressable
        accessibilityLabel={tc("Previous page")}
        accessibilityRole="button"
        accessibilityState={{ disabled: atFirst }}
        disabled={atFirst}
        hoverLift={false}
        onPress={() => onChangePage(page - 1)}
        pressScale={0.98}
        style={[styles.pageButton, atFirst ? styles.pageButtonDisabled : null]}
        testID={`wallet-tx-pagination-${placement}-prev`}
      >
        <ChevronLeftIcon
          color={atFirst ? colors.muted : colors.ink}
          size={18}
          strokeWidth={typography.iconStrokeWidth}
        />
      </MotionPressable>
      {/* "Page 2 of 14 · 203 transactions" — the total answers "how much is
          there", which the old endless list never did. Deliberately NOT capped
          to one line: truncating it would drop the very count this adds, and a
          longer translation on a 320px phone would hit that cap. */}
      <Text style={styles.pageLabel}>
        {formatWalletPageSummary(tc(WALLET_TX_PAGE_SUMMARY_TEMPLATE), {
          page,
          pageCount,
          total,
        })}
      </Text>
      <MotionPressable
        accessibilityLabel={tc("Next page")}
        accessibilityRole="button"
        accessibilityState={{ disabled: atLast }}
        disabled={atLast}
        hoverLift={false}
        onPress={() => onChangePage(page + 1)}
        pressScale={0.98}
        style={[styles.pageButton, atLast ? styles.pageButtonDisabled : null]}
        testID={`wallet-tx-pagination-${placement}-next`}
      >
        <ChevronRightIcon
          color={atLast ? colors.muted : colors.ink}
          size={18}
          strokeWidth={typography.iconStrokeWidth}
        />
      </MotionPressable>
    </View>
  );
}

// 44pt minimum touch targets — these are the only way to reach older
// transactions, so they hold the same hit-target floor as every other primary
// control.
function createWalletPaginationStyles(colors: ThemeColors) {
  return StyleSheet.create({
    pagination: {
      alignItems: "center",
      flexDirection: "row",
      gap: spacing.md,
      justifyContent: "center",
    },
    // The top toolbar is a sibling inside `transactionArea`, whose row gap
    // already spaces it; the bottom one hangs directly off the list ScrollView.
    paginationBottom: {
      paddingTop: spacing.md,
    },
    pageButton: {
      alignItems: "center",
      backgroundColor: colors.fieldMuted,
      borderColor: colors.border,
      borderRadius: radii.chip,
      borderWidth: 1,
      justifyContent: "center",
      minHeight: 44,
      minWidth: 44,
    },
    pageButtonDisabled: {
      opacity: 0.45,
    },
    pageLabel: {
      color: colors.ink,
      flexShrink: 1,
      fontFamily: typography.family,
      fontSize: typography.caption,
      fontWeight: "600",
      lineHeight: typography.captionLineHeight,
      textAlign: "center",
    },
  });
}
