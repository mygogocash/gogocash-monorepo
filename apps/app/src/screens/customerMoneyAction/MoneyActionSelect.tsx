import { useState } from "react";
import { Pressable, View } from "react-native";

import { Text } from "@mobile/theme/AppText";
import {
  CheckCircle2 as SuccessIcon,
  ChevronDown as ChevronDownIcon,
} from "@mobile/theme/icons";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";

import { createMoneyActionScreenStyles } from "./moneyActionStyles";

type SelectOption = {
  value: string;
  label: string;
  sublabel?: string;
  /**
   * What the CLOSED bar shows once this option is the chosen one, when that needs to say
   * more than the list row does. The bank select uses it to name the account as well as
   * the bank; every other caller omits it and the bar keeps showing `label`.
   */
  selectedLabel?: string;
};

/**
 * Tap-to-expand select that stands in for the web's MUI dropdowns (react-native has no native
 * <select>). Closed it reads as a bordered bar + chevron (web parity); tapping expands the options
 * inline below so it never clips inside the scroll view. `hasError` paints the brand-danger border
 * while nothing is selected — mirrors the web's red "Select your bank" empty state. Callers can
 * opt into a static confirmed-value row when one option is the only possible choice.
 */
export function MoneyActionSelect({
  value,
  options,
  placeholder,
  onSelect,
  accessibilityLabel,
  hasError = false,
  staticWhenSingleOption = false,
  testID,
}: {
  value: string | null;
  options: readonly SelectOption[];
  placeholder: string;
  onSelect: (value: string) => void;
  accessibilityLabel?: string;
  hasError?: boolean;
  staticWhenSingleOption?: boolean;
  testID?: string;
}) {
  const styles = useThemedStyles(createMoneyActionScreenStyles);
  const { colors } = useTheme();
  const [open, setOpen] = useState(false);
  const selected = options.find((option) => option.value === value) ?? null;
  const showError = hasError && !selected;
  const onlyOption =
    staticWhenSingleOption && options.length === 1 ? options[0] : null;

  if (onlyOption) {
    return (
      <View style={styles.selectWrap}>
        <View
          accessibilityLabel={`${accessibilityLabel ?? placeholder}: ${onlyOption.label}`}
          accessible
          style={[styles.selectBar, styles.selectBarStatic]}
          testID={testID}
        >
          <Text numberOfLines={1} style={styles.selectValue}>
            {onlyOption.label}
          </Text>
          <SuccessIcon color={colors.primaryDark} size={18} />
        </View>
      </View>
    );
  }

  return (
    <View style={styles.selectWrap}>
      <Pressable
        accessibilityLabel={
          selected?.selectedLabel
            ? `${accessibilityLabel ?? placeholder}: ${selected.selectedLabel}`
            : (accessibilityLabel ?? placeholder)
        }
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen((isOpen) => !isOpen)}
        style={[
          styles.selectBar,
          /* Founder call 2026-08-13: a chosen value wears a green frame. Ordered before
             the error border so that, if `showError` is ever allowed to fire while
             something IS selected, red still wins — a wrong value must not look
             confirmed. Today the two are mutually exclusive by construction. */
          selected ? styles.selectBarSelected : null,
          showError ? styles.selectBarError : null,
        ]}
        testID={testID}
      >
        <Text
          numberOfLines={1}
          style={[
            styles.selectValue,
            selected ? null : styles.selectPlaceholder,
          ]}
        >
          {selected ? (selected.selectedLabel ?? selected.label) : placeholder}
        </Text>
        <ChevronDownIcon color={colors.muted} size={18} />
      </Pressable>
      {open ? (
        <View style={styles.selectMenu}>
          {options.length === 0 ? (
            <View style={styles.selectOption}>
              <Text style={styles.selectOptionSub}>No options available</Text>
            </View>
          ) : (
            options.map((option) => (
              <Pressable
                accessibilityLabel={option.label}
                accessibilityRole="button"
                key={option.value}
                onPress={() => {
                  onSelect(option.value);
                  setOpen(false);
                }}
                style={styles.selectOption}
              >
                <Text style={styles.selectOptionLabel}>{option.label}</Text>
                {option.sublabel ? (
                  <Text style={styles.selectOptionSub}>{option.sublabel}</Text>
                ) : null}
              </Pressable>
            ))
          )}
        </View>
      ) : null}
    </View>
  );
}
