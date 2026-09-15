import { useMemo, useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";

import { LocaleOption } from "@mobile/components/LocaleRegionPrimitives";
import { useCopy } from "@mobile/i18n/useCopy";
import {
  filterRegionPickerOptions,
  type RegionPickerOption,
} from "@mobile/i18n/regionPickerOptions";
import { type ThemeColors } from "@mobile/theme/colorPalettes";
import { TextInput } from "@mobile/theme/AppText";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { radii, spacing, typography } from "@mobile/theme/tokens";

type RegionPickerListProps = {
  readonly options: readonly RegionPickerOption[];
  readonly selectedCode: string;
  readonly onSelect: (code: string) => void;
  /** Fixed height for the desktop popover scroller; sheet uses flex. */
  readonly scrollerStyle?: object;
};

/**
 * Searchable region list shared by the desktop globe popover and mobile sheet.
 */
export function RegionPickerList({
  options,
  selectedCode,
  onSelect,
  scrollerStyle,
}: RegionPickerListProps) {
  const tc = useCopy();
  const { colors } = useTheme();
  const styles = useThemedStyles(createRegionPickerListStyles);
  const [query, setQuery] = useState("");

  const filtered = useMemo(
    () => filterRegionPickerOptions(options, query),
    [options, query],
  );

  return (
    <View>
      <TextInput
        accessibilityLabel={tc("Search")}
        autoCapitalize="none"
        autoCorrect={false}
        clearButtonMode="while-editing"
        onChangeText={setQuery}
        placeholder={tc("Search")}
        placeholderTextColor={colors.placeholder}
        style={styles.searchInput}
        value={query}
      />
      <ScrollView
        contentContainerStyle={styles.list}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator
        style={scrollerStyle}
      >
        {filtered.map((regionOption) => (
          <LocaleOption
            flag={regionOption.flag}
            key={regionOption.code}
            label={regionOption.label}
            selected={selectedCode === regionOption.code}
            onPress={() => onSelect(regionOption.code)}
          />
        ))}
      </ScrollView>
    </View>
  );
}

function createRegionPickerListStyles(colors: ThemeColors) {
  return StyleSheet.create({
    searchInput: {
      backgroundColor: colors.fieldMuted,
      borderColor: colors.controlLine,
      borderRadius: radii.md,
      borderWidth: 1,
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 17,
      marginTop: spacing.xs,
      minHeight: 40,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm,
    },
    list: {
      gap: 2,
      paddingBottom: spacing.sm,
      paddingRight: 4,
    },
  });
}
