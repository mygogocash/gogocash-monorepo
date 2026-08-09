/**
 * The confirmation an operator actually reads.
 *
 * Renders the effect line verbatim and every consequence as its own row. The
 * money-path variant is visually and textually distinct because an operator
 * approving a payout and an operator renaming a banner are in different
 * situations, and a dialog that looks identical in both invites the same reflex.
 */
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";

import type { MutationIntent } from "./useConfirmedMutation";

export type ConfirmWriteSheetProps = {
  intent: MutationIntent | null;
  isRunning: boolean;
  error: string | null;
  onConfirm(): void;
  onCancel(): void;
};

export function ConfirmWriteSheet({
  intent,
  isRunning,
  error,
  onConfirm,
  onCancel,
}: ConfirmWriteSheetProps) {
  if (!intent) return null;
  const isMoney = intent.band === "money-path";

  return (
    <View accessibilityRole="alert" style={styles.sheet}>
      <Text style={styles.band}>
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

      {isRunning ? (
        <ActivityIndicator accessibilityLabel="Saving" />
      ) : (
        <View style={styles.actions}>
          {/* Cancel first in source order so it is the first focusable control
              for a screen reader, and so a mistap lands on the safe one. */}
          <Pressable accessibilityRole="button" onPress={onCancel}>
            <Text style={styles.cancel}>Cancel</Text>
          </Pressable>
          <Pressable accessibilityRole="button" onPress={onConfirm}>
            <Text style={styles.confirm}>
              {error ? "Try again" : isMoney ? "Approve" : "Save"}
            </Text>
          </Pressable>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  sheet: { borderRadius: 12, borderWidth: 1, gap: 8, padding: 16 },
  band: { fontSize: 12, fontWeight: "600" },
  effect: { fontSize: 16, fontWeight: "500" },
  consequence: { fontSize: 14 },
  irreversible: { fontSize: 13, fontWeight: "500" },
  error: { fontSize: 13 },
  actions: { flexDirection: "row", gap: 24, justifyContent: "flex-end" },
  cancel: { fontSize: 15, paddingVertical: 8 },
  confirm: { fontSize: 15, fontWeight: "600", paddingVertical: 8 },
});
