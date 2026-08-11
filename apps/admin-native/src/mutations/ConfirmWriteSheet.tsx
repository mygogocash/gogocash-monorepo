/**
 * The confirmation an operator actually reads.
 *
 * Renders the effect line verbatim and every consequence as its own row. The
 * money-path variant is visually and textually distinct because an operator
 * approving a payout and an operator renaming a banner are in different
 * situations, and a dialog that looks identical in both invites the same reflex.
 *
 * THE VISUAL HALF OF THAT PROMISE WAS MISSING UNTIL THE THEME MIGRATION. Both
 * bands rendered with identical styles — only the wording differed. Worse, the
 * sheet had no `backgroundColor` at all and a `borderWidth: 1` with no colour, so
 * a payout confirmation drew a black hairline around transparent content, over
 * whatever happened to be behind it. And Cancel/Approve were bare Text with 8pt
 * of padding, landing near 35pt on the highest-risk control in the app.
 *
 * Now: money-path gets the danger border and a danger-filled confirm; catalog
 * gets a neutral card. Both buttons are 44pt (docs/UI_DESIGN_SYSTEM.md §1).
 */
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";

import {
  buttonStyle,
  buttonTextStyle,
  cardStyle,
  space,
  type as typeScale,
  useThemedStyles,
  type AdminTheme,
} from "@admin/theme";

import type { WriteFailure } from "./describeWriteFailure";
import type { MutationIntent } from "./useConfirmedMutation";

export type ConfirmWriteSheetProps = {
  intent: MutationIntent | null;
  isRunning: boolean;
  error: string | null;
  /** Present after a failure. Says whether the write might have landed. */
  failure?: WriteFailure | null;
  onConfirm(): void;
  onCancel(): void;
};

export function ConfirmWriteSheet({
  intent,
  isRunning,
  error,
  failure,
  onConfirm,
  onCancel,
}: ConfirmWriteSheetProps) {
  const styles = useThemedStyles(createConfirmSheetStyles);
  if (!intent) return null;
  const isMoney = intent.band === "money-path";

  return (
    <View
      accessibilityRole="alert"
      style={[styles.sheet, isMoney ? styles.sheetMoney : styles.sheetCatalog]}
    >
      <Text style={isMoney ? styles.bandMoney : styles.bandCatalog}>
        {isMoney ? "Moves money" : "Changes what customers see"}
      </Text>

      {/* The effect verbatim. Not summarised, not truncated — this line is the
          entire point of the dialog. */}
      <Text style={styles.effect}>{intent.effect}</Text>

      {intent.consequences?.map((line) => (
        <Text key={line} style={styles.consequence}>
          {line}
        </Text>
      ))}

      {isMoney ? (
        <Text style={styles.irreversible}>
          Reversing this is an operations task, not another edit.
        </Text>
      ) : null}

      {error ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {error}
        </Text>
      ) : null}

      {/* The retry warning is separate from the message on purpose: an operator
          skimming an error needs "do not just tap again" to be its own line. */}
      {failure?.retryWarning ? (
        <Text accessibilityRole="alert" style={styles.retryWarning}>
          {failure.retryWarning}
        </Text>
      ) : null}

      {isRunning ? (
        <ActivityIndicator accessibilityLabel="Saving" />
      ) : (
        <View style={styles.actions}>
          {/* Cancel first in source order so it is the first focusable control
              for a screen reader, and so a mistap lands on the safe one. */}
          <Pressable
            accessibilityRole="button"
            onPress={onCancel}
            style={styles.cancelButton}
          >
            <Text style={styles.cancelText}>Cancel</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            onPress={onConfirm}
            style={isMoney ? styles.confirmMoneyButton : styles.confirmButton}
          >
            <Text
              style={isMoney ? styles.confirmMoneyText : styles.confirmText}
            >
              {/* Never "Try again" when the outcome is unknown — that is the
                  wording that produces a double credit. */}
              {failure?.certainty === "unknown"
                ? "Send again"
                : error
                  ? "Try again"
                  : isMoney
                    ? "Approve"
                    : "Save"}
            </Text>
          </Pressable>
        </View>
      )}
    </View>
  );
}

function createConfirmSheetStyles(t: AdminTheme) {
  return StyleSheet.create({
    // "modal" elevation: this floats above the screen it is confirming.
    sheet: cardStyle(t.colors, "modal"),
    // The band is carried by the border, not only by the sentence.
    sheetMoney: { borderColor: t.colors.dangerBorder },
    sheetCatalog: { borderColor: t.colors.borderStrong },
    bandMoney: {
      ...typeScale.micro,
      color: t.colors.dangerText,
      textTransform: "uppercase",
    },
    bandCatalog: {
      ...typeScale.micro,
      color: t.colors.inkMuted,
      textTransform: "uppercase",
    },
    effect: { ...typeScale.subtitle, color: t.colors.ink },
    consequence: { ...typeScale.value, color: t.colors.inkMuted },
    irreversible: { ...typeScale.bodyStrong, color: t.colors.dangerText },
    error: { ...typeScale.body, color: t.colors.dangerText },
    retryWarning: { ...typeScale.bodyStrong, color: t.colors.dangerText },
    actions: {
      flexDirection: "row",
      gap: space.md,
      justifyContent: "flex-end",
      paddingTop: space.sm,
    },
    cancelButton: buttonStyle(t.colors, "secondary"),
    cancelText: buttonTextStyle(t.colors, "secondary"),
    confirmButton: buttonStyle(t.colors, "primary"),
    confirmText: buttonTextStyle(t.colors, "primary"),
    // A payout approval does not get the same button as "Save".
    confirmMoneyButton: buttonStyle(t.colors, "danger"),
    confirmMoneyText: buttonTextStyle(t.colors, "danger"),
  });
}
