import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  Pressable,
  StyleSheet,
  View,
  type LayoutChangeEvent,
} from "react-native";
import Animated, * as ReanimatedModule from "react-native-reanimated";

import { SpringPressable } from "@mobile/components/SpringPressable";
import { useCopy } from "@mobile/i18n/useCopy";
import { Text } from "@mobile/theme/AppText";
import { Clock3, X } from "@mobile/theme/icons";
import { motion } from "@mobile/theme/motion";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { v2Shape, v2Space, v2Surfaces } from "@mobile/theme/v2Tokens";

import { removeRecentSearchLabel } from "./searchV2Model";

/*
 * v2 /search chips. The kit's FilterChip is a single toggle with a decorative
 * trailing glyph; a recent-search chip needs TWO controls (run the search,
 * remove it), and suggestion chips carry a green label (GoFood "People are
 * looking for…"). Suggestion chips keep the FilterChip geometry (40dp pill on
 * fieldMuted, hitSlop to a 48dp target). A recent chip clips its label
 * (overflow hidden), which would clip slop too, so it is 44dp tall and its
 * remove button 44dp wide instead: the targets themselves meet the floor.
 */

const CHIP_HEIGHT = 40;
const RECENT_CHIP_HEIGHT = 44;
const CHIP_GAP = v2Space.xs;
const CHIP_HIT_SLOP = { top: 4, bottom: 4, left: 2, right: 2 } as const;
/** Recent chips wrap to at most this many rows (spec: "Wraps to at most 2 rows"). */
const RECENT_MAX_ROWS = 2;

/*
 * Removing a chip: 140ms fade, and the survivors reflow over 220ms. Read off
 * the namespace so a runtime without layout animations (the render harness)
 * simply gets none. ReduceMotion.System snaps both.
 */
const layoutAnimations = ReanimatedModule as Partial<
  Pick<typeof ReanimatedModule, "FadeOut" | "LinearTransition">
>;
const CHIP_EXIT = layoutAnimations.FadeOut?.duration(motion.duration.fast).reduceMotion(
  ReanimatedModule.ReduceMotion.System,
);
const CHIP_REFLOW = layoutAnimations.LinearTransition?.duration(motion.duration.base).reduceMotion(
  ReanimatedModule.ReduceMotion.System,
);

/* --------------------------------------------------------- section header */

/** 17/24 700 strong-ink section title with an optional trailing slot. */
export function SearchSectionHeader({
  title,
  subtitle,
  trailing,
  testID,
}: {
  readonly title: string;
  /** 13/18 muted, e.g. "{n} shops". */
  readonly subtitle?: string | null;
  readonly trailing?: ReactNode;
  readonly testID?: string;
}) {
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  return (
    <View style={styles.headerRow} testID={testID}>
      <View style={styles.headerCopy}>
        <Text
          accessibilityRole="header"
          numberOfLines={2}
          style={[styles.headerTitle, { color: surfaces.inkStrong }]}
        >
          {title}
        </Text>
        {subtitle ? (
          <Text numberOfLines={1} style={[styles.headerSubtitle, { color: colors.muted }]}>
            {subtitle}
          </Text>
        ) : null}
      </View>
      {trailing}
    </View>
  );
}

/** A text action at 13/18 700 with a 44dp hit area ("Clear all", "See all"). */
export function SearchTextAction({
  label,
  accessibilityLabel,
  onPress,
  testID,
}: {
  readonly label: string;
  readonly accessibilityLabel?: string;
  readonly onPress: () => void;
  readonly testID?: string;
}) {
  const { colors } = useTheme();
  return (
    <SpringPressable
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityRole="button"
      contentStyle={styles.textAction}
      onPress={onPress}
      pressScale={motion.scale.subtlePress}
      testID={testID}
    >
      {/* accentSoft, not primaryDark: primaryDark on white is under 3:1. */}
      <Text style={[styles.textActionLabel, { color: colors.accentSoft }]}>{label}</Text>
    </SpringPressable>
  );
}

/* --------------------------------------------------------- recent searches */

type ChipBox = { readonly y: number; readonly height: number };
type ChipOverflow = { readonly clipHeight: number; readonly hidden: ReadonlySet<string> };

function chipKey(term: string): string {
  return term.toLowerCase();
}

/**
 * Which chips sit past the last allowed row, from their measured tops. Returns
 * the clip height for the container and the hidden chip keys; null when every
 * chip fits (or not every chip is measured yet).
 */
function measureOverflow(
  boxes: ReadonlyMap<string, ChipBox>,
  keys: readonly string[],
): ChipOverflow | null {
  if (keys.length === 0 || keys.some((key) => !boxes.has(key))) return null;
  const tops = [...new Set(keys.map((key) => Math.round(boxes.get(key)?.y ?? 0)))].sort(
    (a, b) => a - b,
  );
  if (tops.length <= RECENT_MAX_ROWS) return null;
  const cutoff = tops[RECENT_MAX_ROWS];
  const hidden = new Set(keys.filter((key) => Math.round(boxes.get(key)?.y ?? 0) >= cutoff));
  return { clipHeight: Math.max(0, cutoff - CHIP_GAP), hidden };
}

function sameOverflow(a: ChipOverflow | null, b: ChipOverflow | null): boolean {
  if (a === null || b === null) return a === b;
  return (
    a.clipHeight === b.clipHeight &&
    a.hidden.size === b.hidden.size &&
    [...b.hidden].every((key) => a.hidden.has(key))
  );
}

export function RecentSearchesSection({
  items,
  onSelect,
  onRemove,
  onClear,
}: {
  readonly items: readonly string[];
  readonly onSelect: (term: string) => void;
  readonly onRemove: (term: string) => void;
  readonly onClear: () => void;
}) {
  const tc = useCopy();
  // Keyed by term: after a removal only the chips that moved report a new
  // layout, so the others must keep their last measurement.
  const boxes = useRef(new Map<string, ChipBox>());
  const [overflow, setOverflow] = useState<ChipOverflow | null>(null);
  const keys = useMemo(() => items.map(chipKey), [items]);

  const recompute = useCallback(() => {
    for (const key of [...boxes.current.keys()]) {
      if (!keys.includes(key)) boxes.current.delete(key);
    }
    const next = measureOverflow(boxes.current, keys);
    setOverflow((current) => (sameOverflow(current, next) ? current : next));
  }, [keys]);

  useEffect(() => {
    recompute();
  }, [recompute]);

  const onChipLayout = useCallback(
    (key: string, event: LayoutChangeEvent) => {
      const { y, height } = event.nativeEvent.layout;
      boxes.current.set(key, { y, height });
      recompute();
    },
    [recompute],
  );

  if (items.length === 0) return null;

  return (
    <View style={styles.section} testID="search-v2-recent">
      <View style={styles.gutter}>
        <SearchSectionHeader
          title={tc("Recent searches")}
          trailing={
            <SearchTextAction
              accessibilityLabel={tc("Clear recent searches")}
              label={tc("Clear all")}
              onPress={onClear}
              testID="search-v2-recent-clear"
            />
          }
        />
      </View>
      <View
        style={[
          styles.wrap,
          styles.gutter,
          overflow ? { maxHeight: overflow.clipHeight, overflow: "hidden" } : null,
        ]}
      >
        {items.map((term, index) => {
          const key = chipKey(term);
          const hidden = overflow?.hidden.has(key) === true;
          return (
            <Animated.View
              accessibilityElementsHidden={hidden}
              exiting={CHIP_EXIT}
              importantForAccessibility={hidden ? "no-hide-descendants" : "auto"}
              key={key}
              layout={CHIP_REFLOW}
              onLayout={(event: LayoutChangeEvent) => onChipLayout(key, event)}
            >
              <RecentSearchChip
                hidden={hidden}
                index={index}
                onRemove={onRemove}
                onSelect={onSelect}
                removeLabel={removeRecentSearchLabel(term, tc)}
                term={term}
              />
            </Animated.View>
          );
        })}
      </View>
    </View>
  );
}

function RecentSearchChip({
  term,
  index,
  hidden,
  removeLabel,
  onSelect,
  onRemove,
}: {
  readonly term: string;
  readonly index: number;
  readonly hidden: boolean;
  readonly removeLabel: string;
  readonly onSelect: (term: string) => void;
  readonly onRemove: (term: string) => void;
}) {
  const { colors } = useTheme();
  return (
    <View
      {...(hidden ? ({ "aria-hidden": true } as const) : null)}
      style={[
        styles.chip,
        styles.recentChip,
        { backgroundColor: colors.fieldMuted, borderColor: colors.border },
      ]}
    >
      <SpringPressable
        accessibilityLabel={term}
        accessibilityRole="button"
        contentStyle={styles.recentSelect}
        disabled={hidden}
        onPress={() => onSelect(term)}
        pressScale={motion.scale.press}
        style={styles.recentSelectBox}
        testID={`search-v2-recent-${index}`}
      >
        <View
          accessibilityElementsHidden
          aria-hidden
          importantForAccessibility="no-hide-descendants"
        >
          <Clock3 color={colors.muted} size={16} weight="bold" />
        </View>
        <Text numberOfLines={1} style={[styles.chipLabel, styles.recentLabel, { color: colors.ink }]}>
          {term}
        </Text>
      </SpringPressable>
      <Pressable
        accessibilityLabel={removeLabel}
        accessibilityRole="button"
        disabled={hidden}
        onPress={() => onRemove(term)}
        style={styles.recentRemove}
        testID={`search-v2-recent-remove-${index}`}
      >
        <X color={colors.muted} size={16} weight="bold" />
      </Pressable>
    </View>
  );
}

/* ------------------------------------------------------ suggestion chips */

/**
 * GoFood "People are looking for…" chips: 15/20 600 green on fieldMuted, gap
 * 8. Each runs the search for its term.
 */
export function SuggestionChipList({
  terms,
  onSelect,
  centered = false,
  testID = "search-v2-suggestion-chips",
}: {
  readonly terms: readonly string[];
  readonly onSelect: (term: string) => void;
  /** Centre the wrap (inside the no-results state). */
  readonly centered?: boolean;
  readonly testID?: string;
}) {
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  if (terms.length === 0) return null;
  return (
    <View style={[styles.wrap, centered ? styles.wrapCentered : null]} testID={testID}>
      {terms.map((term) => (
        <SpringPressable
          accessibilityLabel={term}
          accessibilityRole="button"
          contentStyle={[
            styles.chip,
            styles.suggestionChip,
            { backgroundColor: colors.fieldMuted, borderColor: surfaces.borderSubtle },
          ]}
          hitSlop={CHIP_HIT_SLOP}
          key={term.toLowerCase()}
          onPress={() => onSelect(term)}
          pressScale={motion.scale.press}
          testID={`${testID}-${term}`}
        >
          {/* accentSoft clears 4.5:1 on fieldMuted in both themes; primaryDark does not. */}
          <Text numberOfLines={1} style={[styles.chipLabel, { color: colors.accentSoft }]}>
            {term}
          </Text>
        </SpringPressable>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  section: {
    gap: v2Space.sm,
  },
  gutter: {
    paddingHorizontal: v2Space.gutter,
  },
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: v2Space.sm,
    minHeight: 44,
  },
  headerCopy: {
    flex: 1,
    minWidth: 0,
  },
  headerTitle: {
    fontSize: 17,
    lineHeight: 24,
    fontWeight: "700",
  },
  headerSubtitle: {
    fontSize: 13,
    lineHeight: 18,
  },
  textAction: {
    minHeight: 44,
    minWidth: 44,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: v2Space.xxs,
  },
  textActionLabel: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "700",
  },
  wrap: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: CHIP_GAP,
  },
  wrapCentered: {
    justifyContent: "center",
  },
  chip: {
    minHeight: CHIP_HEIGHT,
    borderWidth: 1,
    borderRadius: v2Shape.chip,
    alignItems: "center",
    justifyContent: "center",
  },
  chipLabel: {
    fontSize: 15,
    lineHeight: 20,
    fontWeight: "600",
  },
  recentChip: {
    flexDirection: "row",
    minHeight: RECENT_CHIP_HEIGHT,
    maxWidth: 240,
    overflow: "hidden",
  },
  recentSelectBox: {
    flexShrink: 1,
  },
  recentSelect: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    minHeight: RECENT_CHIP_HEIGHT - 2,
    paddingLeft: v2Space.sm,
  },
  recentLabel: {
    flexShrink: 1,
    fontWeight: "400",
  },
  recentRemove: {
    width: RECENT_CHIP_HEIGHT,
    height: RECENT_CHIP_HEIGHT - 2,
    alignItems: "center",
    justifyContent: "center",
  },
  suggestionChip: {
    paddingHorizontal: v2Space.md,
  },
});
