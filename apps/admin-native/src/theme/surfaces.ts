/**
 * Composite recipes — where a screen actually shops.
 *
 * Tokens answer "what is the border colour"; these answer "what is a row". Every
 * recipe is a plain function of the theme returning a `ViewStyle`/`TextStyle`, so
 * it composes into a `StyleSheet.create` inside `useThemedStyles` and stays
 * assertable by a plain unit test.
 *
 * THE 44pt RULE IS ENCODED HERE, NOT REMEMBERED. `listRowStyle` and
 * `buttonStyle` take the interactive flag and size themselves; a caller cannot
 * accidentally draw a 34pt tap target by forgetting a token. That is the whole
 * reason these exist rather than a docs page.
 */

import type { TextStyle, ViewStyle } from "react-native";

import { getElevation, type ElevationLevel } from "./elevation";
import type { AdminColors } from "./palette";
import { control, radii, space } from "./tokens";
import { type as typeScale } from "./typography";

/** Full-bleed screen background. */
export function screenStyle(colors: AdminColors): ViewStyle {
  return { backgroundColor: colors.canvas, flex: 1 };
}

/** Content column inside a screen, respecting the layout's gutter and max width. */
export function screenContentStyle(
  padding: number,
  maxWidth: number | undefined,
): ViewStyle {
  return {
    padding,
    ...(maxWidth === undefined
      ? {}
      : { alignSelf: "center", maxWidth, width: "100%" }),
  };
}

export function cardStyle(
  colors: AdminColors,
  level: ElevationLevel = "raised",
): ViewStyle {
  return {
    ...getElevation(colors, level),
    borderRadius: radii.card,
    gap: space.sm,
    padding: space.lg,
  };
}

/** A recessed block nested inside a card — a sub-panel, not a second card. */
export function insetStyle(colors: AdminColors): ViewStyle {
  return {
    backgroundColor: colors.fieldMuted,
    borderColor: colors.border,
    borderRadius: radii.control,
    borderWidth: control.hairline,
    gap: space.hair,
    padding: space.md,
  };
}

/**
 * A list row.
 *
 * `interactive` is not cosmetic: it selects between the 44pt tap-target floor
 * and the denser display height. A row that responds to a press is ALWAYS 44.
 */
export function listRowStyle(
  colors: AdminColors,
  options: { interactive: boolean; dense?: boolean } = { interactive: false },
): ViewStyle {
  const minHeight = options.interactive
    ? control.minTouch
    : options.dense
      ? control.displayRowDense
      : control.displayRow;
  return {
    borderBottomColor: colors.divider,
    borderBottomWidth: control.hairline,
    gap: space.hair,
    justifyContent: "center",
    minHeight,
    paddingVertical: control.rowPaddingVertical,
  };
}

/** Hairline separator for a stack that is not a list. */
export function dividerStyle(colors: AdminColors): ViewStyle {
  return { backgroundColor: colors.divider, height: control.hairline };
}

/**
 * A text input.
 *
 * `borderColor` is explicit and mandatory. Eighteen surfaces in this app declared
 * `borderWidth: 1` with no colour, and React Native resolves that to BLACK — so
 * they rendered as opaque black frames. `controlBorder` is also deliberately
 * heavier than a hairline: WCAG 1.4.11 wants 3:1 for a control whose border is
 * its only identification, which a slate-200 line (1.23:1) fails.
 */
export function inputStyle(colors: AdminColors): ViewStyle & TextStyle {
  return {
    backgroundColor: colors.field,
    borderColor: colors.controlBorder,
    borderRadius: radii.control,
    borderWidth: control.hairline,
    color: colors.ink,
    minHeight: control.inputHeight,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    ...typeScale.body,
  };
}

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";

/** A button container. Always at least 44pt tall — see the note in tokens.ts. */
export function buttonStyle(
  colors: AdminColors,
  variant: ButtonVariant = "primary",
): ViewStyle {
  const base: ViewStyle = {
    alignItems: "center",
    borderRadius: radii.control,
    borderWidth: control.hairline,
    justifyContent: "center",
    minHeight: control.buttonHeight,
    paddingHorizontal: space.lg,
  };
  if (variant === "primary") {
    return {
      ...base,
      backgroundColor: colors.accentFill,
      borderColor: colors.accentFill,
    };
  }
  if (variant === "danger") {
    return {
      ...base,
      backgroundColor: colors.danger,
      borderColor: colors.danger,
    };
  }
  if (variant === "secondary") {
    return {
      ...base,
      backgroundColor: colors.field,
      borderColor: colors.borderStrong,
    };
  }
  return {
    ...base,
    backgroundColor: "transparent",
    borderColor: "transparent",
  };
}

/** The label inside a `buttonStyle` container. */
export function buttonTextStyle(
  colors: AdminColors,
  variant: ButtonVariant = "primary",
): TextStyle {
  const color =
    variant === "primary"
      ? colors.onAccent
      : variant === "danger"
        ? colors.onDanger
        : variant === "ghost"
          ? colors.accentText
          : colors.ink;
  return { ...typeScale.action, color, textAlign: "center" };
}

export type StatusTone = "neutral" | "positive" | "warning" | "danger" | "info";

/**
 * A status chip.
 *
 * Status and action are separated by SHAPE, not by a second green: a chip is an
 * outlined rounded-rect with uppercase micro type, an action is a filled 44pt
 * control. Mint is both the brand and the positive status, so shape is the only
 * channel that keeps them apart.
 */
export function statusChipStyle(
  colors: AdminColors,
  tone: StatusTone = "neutral",
): ViewStyle {
  const fills: Record<StatusTone, { bg: string; border: string }> = {
    neutral: { bg: colors.fieldMuted, border: colors.border },
    positive: {
      bg: colors.accentContainer,
      border: colors.accentContainerBorder,
    },
    warning: { bg: colors.warningSoft, border: colors.warningBorder },
    danger: { bg: colors.dangerSoft, border: colors.dangerBorder },
    info: { bg: colors.fieldMuted, border: colors.borderStrong },
  };
  const { bg, border } = fills[tone];
  return {
    alignSelf: "flex-start",
    backgroundColor: bg,
    borderColor: border,
    borderRadius: radii.chip,
    borderWidth: control.hairline,
    paddingHorizontal: space.sm,
    paddingVertical: space.hair,
  };
}

export function statusChipTextStyle(
  colors: AdminColors,
  tone: StatusTone = "neutral",
): TextStyle {
  const inks: Record<StatusTone, string> = {
    neutral: colors.inkMuted,
    positive: colors.accentText,
    warning: colors.warningText,
    danger: colors.dangerText,
    info: colors.inkMuted,
  };
  return {
    ...typeScale.micro,
    color: inks[tone],
    textTransform: "uppercase",
  };
}

/**
 * Chart bar track and fill.
 *
 * The fill's `backgroundColor` is the whole point: `BarChart` shipped with a bar
 * that had a radius, a height and a minimum width but NO colour, so every bar on
 * the dashboard and the executive screen rendered transparent. The chart looked
 * empty and read as missing data rather than as a styling bug.
 */
export function barTrackStyle(colors: AdminColors): ViewStyle {
  return {
    backgroundColor: colors.chartTrack,
    borderRadius: radii.bar,
    flex: 1,
    height: 10,
    overflow: "hidden",
  };
}

export function barFillStyle(colors: AdminColors, seriesIndex = 0): ViewStyle {
  const series = colors.chartSeries;
  return {
    backgroundColor: series[seriesIndex % series.length]!,
    borderRadius: radii.bar,
    height: 10,
    minWidth: 2,
  };
}
