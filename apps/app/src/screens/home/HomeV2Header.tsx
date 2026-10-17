import { StyleSheet } from "react-native";
import { SpringPressable } from "@mobile/components/SpringPressable";
import { useCopy } from "@mobile/i18n/useCopy";
import { pickThemed } from "@mobile/theme/colorPalettes";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { Search } from "@mobile/theme/icons";
import { motion } from "@mobile/theme/motion";
import { v2Shape, v2Space } from "@mobile/theme/v2Tokens";

import { HomeSearchTypingHint } from "./HomeSearchTypingHint";

/*
 * The design mix borrows two things from GoGoCash 2.0's pinned Home header:
 * its search pill (homeSearchBar) and its height, which the floating widget
 * keeps clear of (homeFloatingWidget). The 2.0 header itself (greeting fold,
 * profile button, status bar) belongs to the 2.0 shell and is not carried.
 */

/** Search pill and profile button share one 44pt row (tap-target floor). */
const HEADER_ROW = 44;
const HEADER_BOTTOM = 12;
/** The pill's hairline border (styles.search) and the hint's line box (styles.searchText). */
const SEARCH_BORDER = 1;
const SEARCH_HINT_LINE = 20;

/**
 * OS text-size cap for the search pill's typing hint. The pill stays one 44dp
 * row, because the pinned header height and Home's scroll offsets are built on
 * it, so the cap is the largest multiplier at which the hint's line box still
 * fits inside the border, less 1dp for pixel rounding:
 * (44 - 2 - 1) / 20 = 2.05. Uncapped, iOS accessibility sizes (2.643 at AX
 * Extra Large) cut the bottom off the hint (device pass 2026-09-27). The hint
 * is decorative; the button keeps its full accessibility label.
 */
const SEARCH_HINT_MAX_FONT_SCALE =
  Math.floor(((HEADER_ROW - SEARCH_BORDER * 2 - 1) / SEARCH_HINT_LINE) * 100) / 100;

/** Top padding: clear the status bar, or keep a little air when there is none. */
function homeV2HeaderPaddingTop(insetTop: number): number {
  const safeTop = Number.isFinite(insetTop) && insetTop > 0 ? insetTop : 0;
  return safeTop > 0 ? safeTop + 4 : v2Space.sm;
}

/** The "Hi {name}!" row above the search row; it folds away as Home scrolls. */
const HOME_V2_GREETING_ROW = 64;

/** Full (expanded) pinned-header height; Home offsets its scroll content by this. */
export function homeV2HeaderHeight(insetTop: number): number {
  return homeV2HeaderPaddingTop(insetTop) + HOME_V2_GREETING_ROW + HEADER_ROW + HEADER_BOTTOM;
}

/**
 * The header's search pill. Fills the width of a row container; the legacy
 * Home borrows it in the local design mix (designMix.ts).
 */
export function HomeV2SearchPill({ onSearch }: { onSearch: () => void }) {
  const { colors } = useTheme();
  const tc = useCopy();
  return (
    <SpringPressable
      accessibilityRole="button"
      accessibilityLabel={tc(
        "Search brands, stores, products, and cashback offers",
      )}
      onPress={onSearch}
      pressScale={motion.scale.subtlePress}
      style={styles.searchBox}
      contentStyle={[
        styles.search,
        // A white pill on the green header (the legacy header's search look).
        { backgroundColor: colors.card, borderColor: colors.card },
      ]}
    >
      <Search size={20} color={colors.muted} weight="bold" />
      <HomeSearchTypingHint
        maxFontSizeMultiplier={SEARCH_HINT_MAX_FONT_SCALE}
        style={[
          styles.searchText,
          // Muted grey clears 4.5:1 on the light field only a shade darker.
          { color: pickThemed(colors, "#6B6B6B", colors.muted) },
        ]}
      />
    </SpringPressable>
  );
}
const styles = StyleSheet.create({
  searchBox: {
    flex: 1,
  },
  search: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    height: HEADER_ROW,
    paddingLeft: 14,
    paddingRight: v2Space.md,
    borderWidth: SEARCH_BORDER,
    borderRadius: v2Shape.pill,
  },
  searchText: {
    flex: 1,
    fontSize: 15,
    lineHeight: SEARCH_HINT_LINE,
  },
});
