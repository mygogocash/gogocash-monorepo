import { useCallback, useContext, useMemo, useState } from "react";
import { IntlContext } from "react-intl";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { useCopy } from "@mobile/i18n/useCopy";
import {
  spendCalendarMonthLabel,
  spendCalendarWeeks,
  spendFullDateLabel,
} from "@mobile/spend/spendCalendar";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { radii, spacing, typography } from "@mobile/theme/tokens";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";

/** 44pt floor — every control a finger touches (UI_DESIGN_SYSTEM §1). */
const CONTROL_HEIGHT = 44;

/**
 * The day this record is filed under (owner call 2026-09-07, design C).
 *
 * A field spelling the chosen day out in full, with our own calendar under it.
 * The browser's `<input type="date">` is what this replaces: it cannot be
 * styled, Chrome and Safari draw different ones, and on a phone it becomes the
 * OS wheel — so the same control looked like three different things and none of
 * them looked like GoGoSpend.
 *
 * The calendar starts OPEN, as drawn, and folds away once a day is chosen — so
 * the panel is short again by the time the amount is being typed.
 */
export function SpendDatePicker({
  onChange,
  today,
  value,
}: {
  onChange: (next: string) => void;
  /** `YYYY-MM-DD` in the member's own day, so the strip never starts on yesterday. */
  today: string;
  /** `YYYY-MM-DD`. */
  value: string;
}) {
  const styles = useThemedStyles(createStyles);
  const tc = useCopy();
  const locale = useContext(IntlContext)?.locale ?? "en";

  const [calendarOpen, setCalendarOpen] = useState(true);
  /** Which month the calendar is showing — not which day is chosen. */
  const [visibleMonth, setVisibleMonth] = useState(() => value.slice(0, 7));

  const weeks = useMemo(
    () => spendCalendarWeeks(visibleMonth, today),
    [today, visibleMonth],
  );

  const toggleCalendar = useCallback(() => {
    setCalendarOpen((open) => {
      // Always reopen on the chosen day's month, not wherever it was left.
      if (!open) setVisibleMonth(value.slice(0, 7));
      return !open;
    });
  }, [value]);

  const stepMonth = useCallback((by: number) => {
    setVisibleMonth((current) => {
      const [year, mon] = current.split("-").map(Number);
      return new Date(Date.UTC(year, mon - 1 + by, 1)).toISOString().slice(0, 7);
    });
  }, []);

  const pick = useCallback(
    (date: string) => {
      onChange(date);
      setCalendarOpen(false);
    },
    [onChange],
  );

  return (
    <View style={styles.root}>
      <Text style={styles.heading}>{tc("Date")}</Text>

      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: calendarOpen }}
        accessibilityLabel={tc("Pick another date")}
        onPress={toggleCalendar}
        style={[styles.field, calendarOpen && styles.fieldOn]}
      >
        <Text style={styles.fieldValue}>
          {spendFullDateLabel(value, locale)}
        </Text>
        <Text style={styles.fieldGlyph}>📅</Text>
      </Pressable>

      {calendarOpen ? (
        <View style={styles.sheet}>
          <View style={styles.sheetHead}>
            <Text style={styles.sheetMonth}>
              {spendCalendarMonthLabel(visibleMonth, locale)}
            </Text>
            <View style={styles.sheetNav}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={tc("Previous month")}
                hitSlop={8}
                onPress={() => stepMonth(-1)}
              >
                <Text style={styles.sheetNavGlyph}>‹</Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={tc("Next month")}
                disabled={visibleMonth >= today.slice(0, 7)}
                hitSlop={8}
                onPress={() => stepMonth(1)}
              >
                <Text
                  style={[
                    styles.sheetNavGlyph,
                    visibleMonth >= today.slice(0, 7) && styles.sheetNavOff,
                  ]}
                >
                  ›
                </Text>
              </Pressable>
            </View>
          </View>

          <View style={styles.weekHead}>
            {weekdayInitials(locale).map((initial, index) => (
              <Text key={`${initial}-${index}`} style={styles.weekHeadCell}>
                {initial}
              </Text>
            ))}
          </View>

          {weeks.map((week) => (
            <View key={week[0]?.date} style={styles.weekRow}>
              {week.map((day) => {
                const chosen = day.date === value;
                return (
                  <Pressable
                    key={day.date}
                    accessibilityRole="button"
                    accessibilityState={{ disabled: day.future, selected: chosen }}
                    accessibilityLabel={day.date}
                    disabled={day.future}
                    onPress={() => pick(day.date)}
                    style={[styles.calCell, chosen && styles.calCellOn]}
                  >
                    <Text
                      style={[
                        styles.calCellText,
                        !day.inMonth && styles.calCellOutside,
                        day.future && styles.calCellFuture,
                        chosen && styles.calCellTextOn,
                      ]}
                    >
                      {Number(day.date.slice(8, 10))}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          ))}

          <Pressable
            accessibilityRole="button"
            onPress={() => pick(today)}
            style={styles.sheetFoot}
          >
            <Text style={styles.sheetFootLabel}>{tc("Back to today")}</Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}

function formatDay(
  day: string,
  locale: string,
  options: Intl.DateTimeFormatOptions,
): string {
  const when = new Date(`${day}T00:00:00Z`);
  if (Number.isNaN(when.getTime())) return "";
  try {
    return new Intl.DateTimeFormat(locale, {
      calendar: "gregory",
      timeZone: "UTC",
      ...options,
    }).format(when);
  } catch {
    return "";
  }
}

/**
 * The seven column heads, Sunday first, taken from real dates rather than a
 * hardcoded list so Thai and Vietnamese get their own initials.
 */
function weekdayInitials(locale: string): string[] {
  // 2026-02-01 is a Sunday, so this walks one whole week from a known Sunday.
  return Array.from({ length: 7 }, (_, index) =>
    formatDay(`2026-02-0${index + 1}`, locale, { weekday: "narrow" }),
  );
}

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    root: {
      gap: spacing.sm,
    },
    heading: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: typography.caption,
      fontWeight: typography.labelWeight,
      lineHeight: typography.captionLineHeight,
    },
    /* The same shape as the note field below it, so the panel reads as one form. */
    field: {
      alignItems: "center",
      borderColor: colors.panelLine,
      borderRadius: radii.md,
      borderWidth: 1,
      flexDirection: "row",
      justifyContent: "space-between",
      minHeight: CONTROL_HEIGHT,
      paddingHorizontal: spacing.sm,
    },
    /** While the calendar is open the field is its head, not a separate control. */
    fieldOn: {
      borderColor: colors.borderStrong,
    },
    fieldValue: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: typography.body,
      fontWeight: typography.actionWeight,
    },
    fieldGlyph: {
      fontFamily: typography.family,
      fontSize: 17,
    },
    sheet: {
      backgroundColor: colors.card,
      borderColor: colors.borderStrong,
      borderRadius: radii.lg,
      borderWidth: 1,
      gap: spacing.xs,
      padding: spacing.sm,
    },
    sheetHead: {
      alignItems: "center",
      flexDirection: "row",
      justifyContent: "space-between",
      paddingBottom: 2,
    },
    sheetMonth: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: typography.label,
      fontWeight: typography.actionWeight,
      lineHeight: typography.labelLineHeight,
    },
    sheetNav: {
      flexDirection: "row",
      gap: spacing.md,
    },
    sheetNavGlyph: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 18,
      lineHeight: 22,
    },
    sheetNavOff: {
      color: colors.placeholder,
    },
    weekHead: {
      flexDirection: "row",
    },
    weekHeadCell: {
      color: colors.placeholder,
      flex: 1,
      fontFamily: typography.family,
      fontSize: 9.5,
      fontWeight: typography.captionWeight,
      textAlign: "center",
    },
    weekRow: {
      flexDirection: "row",
      gap: 3,
    },
    calCell: {
      alignItems: "center",
      aspectRatio: 1,
      borderRadius: radii.sm,
      flex: 1,
      justifyContent: "center",
    },
    calCellOn: {
      backgroundColor: colors.primary,
    },
    calCellText: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 11.5,
      lineHeight: 15,
    },
    /** A padding day from the month either side — reachable, just quieter. */
    calCellOutside: {
      color: colors.muted,
    },
    /** After today. Not a style choice: these cannot be tapped at all. */
    calCellFuture: {
      color: colors.placeholder,
      opacity: 0.45,
    },
    calCellTextOn: {
      color: colors.onPrimaryDark,
      fontWeight: "700",
    },
    sheetFoot: {
      alignItems: "center",
      borderTopColor: colors.border,
      borderTopWidth: 1,
      justifyContent: "center",
      marginTop: 2,
      minHeight: CONTROL_HEIGHT,
    },
    sheetFootLabel: {
      color: colors.primary,
      fontFamily: typography.family,
      fontSize: typography.caption,
      fontWeight: typography.actionWeight,
      lineHeight: typography.captionLineHeight,
    },
  });
}
