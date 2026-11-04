import { useRef, type ChangeEvent } from "react";
import { Platform, StyleSheet, View } from "react-native";

import { MotionPressable } from "@mobile/components/MotionPressable";
import { BirthDateField } from "@mobile/components/BirthDateField";
import { GText } from "@mobile/design/guide/GuideText";
import { type GuidePalette } from "@mobile/design/guide/guideTokens";
import { useActiveLocale, useCopy } from "@mobile/i18n/useCopy";
import { dmyToIso, isoToDmy } from "@mobile/lib/birthdate";
import { earliestClaimablePurchaseDate } from "@mobile/lib/missingOrdersClaimWindow";
import { CalendarDays } from "@mobile/theme/icons";
import { useGuide, useGuideStyles } from "@mobile/design/guide/useGuide";

import { missingDateFromDmy } from "./missingGuideModel";

function isoDay(date: Date): string {
  const pad = (part: number) => String(part).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

type WebDateInput = HTMLInputElement & { showPicker?: () => void };

/**
 * "วันที่ซื้อ" as drawn: the 52 box shows the day as "15 ก.ย. 2026" with a
 * calendar icon; a tap opens the browser's own calendar, inside today's claim
 * window (#1433: no future days, none older than the window). Phones keep
 * today's picker inside the same box.
 */
export function MissingDateBox({ label, onChange, value }: { label: string; onChange(value: string): void; value: string }) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const tc = useCopy();
  const locale = useActiveLocale();
  const input = useRef<WebDateInput | null>(null);
  const shown = missingDateFromDmy(value, locale === "th" ? "th" : locale === "vi" ? "vi" : "en");
  const edge = { borderColor: value ? g.greenText : g.line };

  if (Platform.OS !== "web") {
    return (
      <View style={[styles.box, edge]}>
        <BirthDateField
          accessibilityLabel={label}
          defaultDate={new Date()}
          maxToday
          minDate={earliestClaimablePurchaseDate()}
          onChange={onChange}
          value={value}
        />
        <CalendarDays color={g.ink2} size={20} />
      </View>
    );
  }

  return (
    <MotionPressable
      hoverLift={false}
      accessibilityLabel={`${label}, ${shown || tc("Choose a date")}`}
      accessibilityRole="button"
      onPress={() => {
        const field = input.current;
        if (!field) return;
        try {
          field.showPicker?.();
        } catch {
          // showPicker refuses outside a tap in some browsers; focusing still lets the keyboard pick a day.
        }
        field.focus();
      }}
      style={[styles.box, edge]}
      testID="missing-guide-date"
    >
      <GText color={shown ? g.ink : g.ink3} numberOfLines={1} size={16} style={styles.grow}>
        {shown || tc("Choose a date")}
      </GText>
      <CalendarDays color={g.ink2} size={20} />
      <input
        aria-hidden
        aria-label={label}
        max={isoDay(new Date())}
        min={isoDay(earliestClaimablePurchaseDate())}
        onChange={(event: ChangeEvent<HTMLInputElement>) => onChange(isoToDmy(event.target.value))}
        ref={input}
        style={{ border: 0, height: 1, left: 0, opacity: 0, pointerEvents: "none", position: "absolute", top: 0, width: 1 }}
        tabIndex={-1}
        type="date"
        value={dmyToIso(value)}
      />
    </MotionPressable>
  );
}

const createStyles = (g: GuidePalette) =>
  StyleSheet.create({
    box: {
      alignItems: "center",
      backgroundColor: g.card,
      borderRadius: 12,
      borderWidth: 1,
      flexDirection: "row",
      gap: 12,
      height: 52,
      paddingHorizontal: 16,
      position: "relative",
    },
    grow: { flex: 1, minWidth: 0 },
  });
