import { useCallback, type ChangeEvent } from "react";

import type { BirthDateFieldProps } from "@mobile/components/BirthDateField.types";
import { designMixTextSize, isDesignMixTextRulesOn } from "@mobile/design/designMixType";
import { dmyToIso, isoToDmy } from "@mobile/lib/birthdate";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { typography } from "@mobile/theme/tokens";

/**
 * Local-calendar ISO date for `<input type="date">`.
 *
 * Deliberately not `toISOString()`: that converts to UTC first, so for a member
 * in Bangkok (UTC+7) any time before 07:00 local yields yesterday's date — the
 * min/max bound would be a day out for the first seven hours of every day.
 */
function dateToIso(value: Date): string {
  const pad = (part: number) => String(part).padStart(2, "0");
  return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
}

function todayIso(): string {
  return dateToIso(new Date());
}

/**
 * Web birthdate picker — the browser-native `<input type="date">` calendar. It stores YYYY-MM-DD per
 * the HTML spec and DISPLAYS in the user's locale (DD/MM/YYYY in th-TH), but converts to/from the
 * app's DD-MM-YYYY string so the shared validators (parseDmyDate / isValidBirthdate / isOver20) are
 * reused unchanged. Native uses @react-native-community/datetimepicker (BirthDateField.native.tsx).
 * The element renders transparently to fill the box the screen wraps it in (the box carries the
 * border/radius + the green focus affordance via the forwarded onFocus/onBlur).
 */
export function BirthDateField({
  value,
  onChange,
  accessibilityLabel,
  // `defaultDate` is intentionally not destructured here: an empty
  // <input type="date"> already opens its calendar on today, which is exactly
  // what that prop achieves on native (#1433). Accepting it in the shared
  // contract keeps one prop list across both platforms.
  editable = true,
  maxToday = true,
  minDate,
  onFocus,
  onBlur,
  testID,
}: BirthDateFieldProps) {
  const { colors, resolved } = useTheme();
  const handleChange = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      onChange(isoToDmy(event.target.value));
    },
    [onChange],
  );

  return (
    <input
      aria-label={accessibilityLabel}
      data-testid={testID}
      disabled={!editable}
      max={maxToday ? todayIso() : undefined}
      /*
        #1433 — `minDate` becomes the input's floor. `defaultDate` has no web
        counterpart and needs none: an empty <input type="date"> already opens
        its calendar on today, which is what that prop exists to achieve on
        native.
      */
      min={minDate ? dateToIso(minDate) : undefined}
      onBlur={onBlur}
      onChange={handleChange}
      onFocus={onFocus}
      type="date"
      value={dmyToIso(value)}
      style={{
        backgroundColor: "transparent",
        border: "none",
        color: colors.ink,
        colorScheme: resolved,
        cursor: editable ? "pointer" : "default",
        flex: 1,
        fontFamily: typography.family,
        // A plain web input skips AppText, so the local design mix's size ladder applies here by hand.
        fontSize: isDesignMixTextRulesOn() ? designMixTextSize(17) : 17,
        minHeight: 24,
        minWidth: 0,
        outline: "none",
        width: "100%",
      }}
    />
  );
}
