import { useState } from "react";
import { Modal, StyleSheet, View } from "react-native";

import { MotionPressable } from "@mobile/components/MotionPressable";
import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import { playHaptic } from "@mobile/lib/hapticMoment";
import { configureStageChange } from "@mobile/theme/stageChange";
import { Text, TextInput } from "@mobile/theme/AppText";
import { useCopy } from "@mobile/i18n/useCopy";
import {
  // CalendarDays, not Calendar: they are different glyphs (PhCalendarBlank vs
  // PhCalendar), and this is the one the wallet's Date Range pill has always shown.
  CalendarDays as CalendarIcon,
  Check as CheckIcon,
  ChevronDown as ChevronDownIcon,
  Search as SearchIcon,
} from "@mobile/theme/icons";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { radii, shadows, spacing, typography } from "@mobile/theme/tokens";

export type ListFilterOption = {
  readonly label: string;
  /**
   * Always a string, even for a filter whose state is a number (the wallet's day window
   * is `0 | 7 | 30`). One value type keeps a heterogeneous `filters` array expressible
   * without generics; the caller converts in its own `onSelect`, where the real type is
   * still in scope.
   */
  readonly value: string;
};

export type ListFilterDropdown = {
  readonly icon: "calendar" | "status";
  /** Distinguishes the open dropdown; not shown to the member. */
  readonly id: string;
  readonly onSelect: (value: string) => void;
  readonly options: readonly ListFilterOption[];
  /** Already-translated text on the closed pill — usually the current choice. */
  readonly pillLabel: string;
  readonly selectedValue: string;
  /** Already-translated heading inside the open menu. */
  readonly title: string;
};

/**
 * Search box plus tap-to-open filter pills, above a long list.
 *
 * Founder call 2026-08-13 set this shape on My Wallet: search across the full width, then
 * the filters as equal halves beneath it. They were one wrapping row, so what a member saw
 * depended on how the three controls happened to reflow — at 375pt search took the first
 * line and the pills shared the second, but a slightly wider phone put search and one pill
 * together and dropped the other, and the pair stopped reading as a pair.
 *
 * Founder call 2026-08-14 put the same control on the Missing Orders claim list, which is
 * why it lives here rather than inside the wallet screen. The two pages differ in WHERE
 * the filtering happens — the wallet filters rows it already holds, the claim list asks
 * the API — so this component owns no filtering at all. It reports choices; the caller
 * decides what they mean.
 *
 * The one piece of state it does own is which dropdown is open, because that is pure UI:
 * a caller holding it could leave two menus open at once, and every caller would write
 * the same close-on-select line.
 */
export function ListFilterBar({
  filters,
  onSearchChange,
  searchPlaceholder,
  searchValue,
}: {
  readonly filters: readonly ListFilterDropdown[];
  readonly onSearchChange: (next: string) => void;
  /** Already-translated placeholder. Defaults to "Search". */
  readonly searchPlaceholder?: string;
  readonly searchValue: string;
}) {
  const styles = useThemedStyles(createListFilterBarStyles);
  const { colors } = useTheme();
  const tc = useCopy();
  const [openFilterId, setOpenFilterId] = useState<string | null>(null);
  const reducedMotion = useReducedMotion();

  const openFilter = filters.find((filter) => filter.id === openFilterId);

  return (
    <View style={styles.filterRow}>
      <View style={styles.searchPill}>
        <SearchIcon
          color={colors.muted}
          size={18}
          strokeWidth={typography.iconStrokeWidth}
        />
        <TextInput
          onChangeText={onSearchChange}
          placeholder={searchPlaceholder ?? tc("Search")}
          placeholderTextColor={colors.placeholder}
          style={styles.searchInput}
          value={searchValue}
        />
      </View>
      {/* Omitted entirely when there is nothing to filter by — Favorite Brands mounts this
          bar for its search alone, and an empty pill row would still contribute the
          column's `gap` and leave a stripe of dead space under the box. */}
      {filters.length > 0 ? (
        <View style={styles.filterPillRow}>
          {filters.map((filter) => (
            <FilterPill
              icon={filter.icon}
              key={filter.id}
              label={filter.pillLabel}
              onPress={() => setOpenFilterId(filter.id)}
            />
          ))}
        </View>
      ) : null}
      <Modal
        animationType="fade"
        onRequestClose={() => setOpenFilterId(null)}
        transparent
        visible={openFilter !== undefined}
      >
        <View style={styles.dropdownRoot}>
          <MotionPressable
            accessibilityLabel={tc("Close")}
            hoverLift={false}
            onPress={() => setOpenFilterId(null)}
            pressScale={1}
            style={styles.dropdownBackdrop}
          />
          <View style={styles.dropdownMenu}>
            <Text style={styles.dropdownTitle}>{openFilter?.title}</Text>
            {openFilter?.options.map((option) => (
              <ListFilterOptionRow
                key={option.value}
                label={option.label}
                onSelect={() => {
                  // Only a real change is felt: choosing the filter already on
                  // changes nothing (the menu still closes).
                  if (openFilter.selectedValue !== option.value) playHaptic("segmentChange");
                  // The select refilters the list this bar sits above — a layout
                  // reflow of every row below, so it rides one native transition.
                  configureStageChange(reducedMotion);
                  // Closing here rather than in the caller: every caller would otherwise
                  // repeat it, and the one that forgot would leave the menu covering the
                  // list it had just filtered.
                  openFilter.onSelect(option.value);
                  setOpenFilterId(null);
                }}
                selected={openFilter.selectedValue === option.value}
              />
            ))}
          </View>
        </View>
      </Modal>
    </View>
  );
}

function FilterPill({
  icon,
  label,
  onPress,
}: {
  icon: "calendar" | "status";
  label: string;
  onPress: () => void;
}) {
  const styles = useThemedStyles(createListFilterBarStyles);
  const { colors } = useTheme();
  const Icon = icon === "calendar" ? CalendarIcon : ChevronDownIcon;

  return (
    <MotionPressable
      accessibilityRole="button"
      hitSlop={8}
      onPress={onPress}
      pressScale={0.98}
      style={styles.filterPill}
    >
      <Icon
        color={colors.muted}
        size={18}
        strokeWidth={typography.iconStrokeWidth}
      />
      <Text numberOfLines={1} style={styles.filterText}>
        {label}
      </Text>
    </MotionPressable>
  );
}

function ListFilterOptionRow({
  label,
  onSelect,
  selected,
}: {
  label: string;
  onSelect: () => void;
  selected: boolean;
}) {
  const styles = useThemedStyles(createListFilterBarStyles);
  const { colors } = useTheme();

  return (
    <MotionPressable
      accessibilityRole="button"
      accessibilityState={{ selected }}
      hoverLift={false}
      onPress={onSelect}
      pressScale={0.98}
      style={styles.dropdownOption}
    >
      <Text
        style={[
          styles.dropdownOptionText,
          selected ? styles.dropdownOptionTextSelected : null,
        ]}
      >
        {label}
      </Text>
      {selected ? (
        <CheckIcon
          color={colors.primaryDark}
          size={18}
          strokeWidth={typography.iconStrokeWidth}
        />
      ) : null}
    </MotionPressable>
  );
}

export function createListFilterBarStyles(colors: ThemeColors) {
  return StyleSheet.create({
    filterRow: {
      flexDirection: "column",
      gap: spacing.sm,
    },
    searchPill: {
      alignItems: "center",
      backgroundColor: colors.card,
      borderColor: colors.controlLine,
      borderRadius: radii.chip,
      borderWidth: 1,
      flexDirection: "row",
      gap: spacing.xs,
      minHeight: 48,
      paddingHorizontal: spacing.md,
      width: "100%",
    },
    searchInput: {
      color: colors.ink,
      flex: 1,
      fontFamily: typography.family,
      fontSize: 17,
      outlineColor: "transparent",
      outlineWidth: 0,
      paddingVertical: 0,
    },
    filterPillRow: {
      flexDirection: "row",
      gap: spacing.sm,
    },
    filterPill: {
      alignItems: "center",
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderRadius: radii.chip,
      borderWidth: 1,
      flexDirection: "row",
      // Equal halves: `flexBasis: 0` makes the split ignore each label's width, so
      // "Last 30 days" cannot make the Date pill wider than Status. The old
      // `minWidth: 120` is dropped — half of 375pt is ~166, so it only ever fought
      // the split it no longer needs to guarantee.
      flexBasis: 0,
      flexGrow: 1,
      gap: spacing.xs,
      minHeight: 48,
      outlineColor: "transparent",
      outlineWidth: 0,
      paddingHorizontal: spacing.md,
    },
    filterText: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: typography.caption,
    },
    dropdownRoot: {
      alignItems: "center",
      flex: 1,
      justifyContent: "center",
      padding: 24,
    },
    dropdownBackdrop: {
      backgroundColor: "rgba(0, 0, 0, 0.35)",
      bottom: 0,
      left: 0,
      outlineColor: "transparent",
      outlineWidth: 0,
      position: "absolute",
      right: 0,
      top: 0,
    },
    dropdownMenu: {
      backgroundColor: colors.card,
      borderRadius: 16,
      boxShadow: shadows.cardCss,
      maxWidth: 340,
      padding: 8,
      width: "100%",
    },
    dropdownTitle: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: typography.caption,
      fontWeight: "600",
      paddingHorizontal: 12,
      paddingVertical: 8,
    },
    dropdownOption: {
      alignItems: "center",
      borderRadius: 10,
      flexDirection: "row",
      justifyContent: "space-between",
      minHeight: 44,
      outlineColor: "transparent",
      outlineWidth: 0,
      paddingHorizontal: 12,
    },
    dropdownOptionText: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: typography.body,
    },
    dropdownOptionTextSelected: {
      color: colors.primaryDark,
      fontWeight: "700",
    },
  });
}
