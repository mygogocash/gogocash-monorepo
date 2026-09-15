import { StyleSheet, View } from "react-native";

import { MotionPressable } from "@mobile/components/MotionPressable";
import { useCopy } from "@mobile/i18n/useCopy";
import {
  ChevronLeft as ChevronLeftIcon,
  ChevronRight as ChevronRightIcon,
} from "@mobile/theme/icons";
import { Text } from "@mobile/theme/AppText";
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
 * Page controls, rendered after a long list.
 *
 * #1420 rendered this at BOTH ends so a shopper who had read to the bottom did not
 * scroll back up to move on; the founder kept only the bottom copy on 2026-08-13, and
 * the scroll-back in `walletListFocus` is what makes one toolbar workable.
 *
 * `placement` stays because it names the testIDs and picks the spacing — but only
 * "bottom" is rendered today.
 *
 * It no longer takes an `anchorRef`. The top toolbar used to double as the scroll
 * anchor; that anchor is now its own element in the screen, named by
 * WALLET_TX_LIST_ANCHOR_TEST_ID. Keeping a dead prop here would be worse than
 * clutter — the next reader could pass it, see a ref attach, and believe the
 * scroll-back was wired when it is anchored elsewhere entirely.
 *
 * Founder call 2026-08-14 put page buttons on the Missing Orders claim list too, which is
 * why this moved out of `src/wallet/` and lost the wallet in its name. The three strings
 * that WERE wallet-specific are now props — and they default to exactly what the wallet
 * passed before, so the wallet's markup, copy and testIDs are unchanged.
 *
 * It holds no page state and does no slicing: the wallet pages through rows it already
 * has, the claim list asks the API for a page. Both just hand it the numbers.
 */
export function ListPagination({
  accessibilityLabel,
  onChangePage,
  page,
  pageCount,
  placement,
  summaryTemplate,
  testIDPrefix = "wallet-tx-pagination",
  total,
}: {
  /** Already-translated name for the toolbar. Defaults to "Transaction pages". */
  accessibilityLabel?: string;
  onChangePage: (page: number) => void;
  page: number;
  pageCount: number;
  placement: WalletPaginationPlacement;
  /**
   * UNtranslated summary template, e.g. "Page {page} of {pageCount} · {total} claims".
   * Passed through `tc()` here so a caller cannot forget to translate it.
   */
  summaryTemplate?: string;
  testIDPrefix?: string;
  total: number;
}) {
  const styles = useThemedStyles(createWalletPaginationStyles);
  const { colors } = useTheme();
  const tc = useCopy();

  const atFirst = page <= 1;
  const atLast = page >= pageCount;

  return (
    <View
      accessibilityLabel={accessibilityLabel ?? tc("Transaction pages")}
      accessibilityRole="toolbar"
      style={[
        styles.pagination,
        placement === "bottom" ? styles.paginationBottom : null,
      ]}
      testID={`${testIDPrefix}-${placement}`}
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
        testID={`${testIDPrefix}-${placement}-prev`}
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
        {formatWalletPageSummary(tc(summaryTemplate ?? WALLET_TX_PAGE_SUMMARY_TEMPLATE), {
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
        testID={`${testIDPrefix}-${placement}-next`}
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
