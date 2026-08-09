/**
 * /fee — withdrawal fee rates.
 *
 * The most leveraged write in the admin panel. Every other money screen moves
 * value for one user; this changes what every future withdrawal costs, for
 * everyone, until someone changes it back.
 *
 * One field at a time, on purpose. A form that saves four numbers at once
 * invites an operator to correct one and resubmit the other three from a stale
 * read — and on this screen "stale" means overwriting a change another admin
 * made a minute ago.
 */
import { useCallback, useEffect, useState } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";

import {
  type FeeField,
  type FeeRate,
  FEE_FIELDS_PORTED,
  describeFeeChange,
  feeFieldLabel,
  fetchFeeRate,
  updateFeeField,
} from "@admin/api/feeRateApi";
import { getSharedAdminApiClient } from "@admin/api/sharedClient";
import { useSharedAdminSession } from "@admin/auth/AdminSessionProvider";
import { ConfirmWriteSheet } from "@admin/mutations/ConfirmWriteSheet";
import { useConfirmedMutation } from "@admin/mutations/useConfirmedMutation";

export function FeeRateScreen() {
  const [rate, setRate] = useState<FeeRate | null>(null);
  const [drafts, setDrafts] = useState<Partial<Record<FeeField, string>>>({});
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<{
    field: FeeField;
    value: number;
  } | null>(null);

  const load = useCallback(async () => {
    try {
      setRate(await fetchFeeRate(await getSharedAdminApiClient()));
      setError(null);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not load.");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const run = useCallback(async () => {
    if (!rate || !pending) return;
    await updateFeeField(
      await getSharedAdminApiClient(),
      rate._id,
      pending.field,
      pending.value,
    );
    // Re-read rather than patching locally: the server is authoritative about
    // what the rate now is, including any field this screen does not show.
    await load();
    setDrafts((d) => ({ ...d, [pending.field]: undefined }));
  }, [rate, pending, load]);

  const { state: sessionState } = useSharedAdminSession();

  // Default deny: the server has to say yes, and it re-says it every refresh.

  const writesEnabled =
    sessionState.status === "signed-in" && sessionState.identity.writesEnabled;

  const mutation = useConfirmedMutation(run, { writesEnabled });

  const ask = (field: FeeField) => {
    const raw = drafts[field];
    const value =
      raw === undefined || raw.trim() === "" ? Number.NaN : Number(raw);
    if (!Number.isFinite(value)) {
      setError("Enter a number.");
      return;
    }
    if (value < 0) {
      setError("A fee cannot be negative.");
      return;
    }
    setError(null);
    setPending({ field, value });
    const { effect, consequences } = describeFeeChange(
      field,
      rate?.[field],
      value,
    );
    mutation.request({ effect, band: "money-path", consequences });
  };

  return (
    <View style={styles.container}>
      <Text style={styles.heading}>Withdrawal fees</Text>

      {error ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {error}
        </Text>
      ) : null}

      {FEE_FIELDS_PORTED.map((field) => (
        <View key={field} style={styles.row}>
          <Text style={styles.label}>{feeFieldLabel(field)}</Text>
          {/* The live value, always visible next to the input. An operator
              editing a fee needs to see what it is now, not what they typed. */}
          <Text style={styles.current}>Now: {rate?.[field] ?? "unset"}</Text>
          <TextInput
            accessibilityLabel={feeFieldLabel(field)}
            inputMode="decimal"
            onChangeText={(text) => setDrafts((d) => ({ ...d, [field]: text }))}
            placeholder="New value"
            style={styles.input}
            value={drafts[field] ?? ""}
          />
          {/* Named per field. Four buttons reading "Review change" are
              indistinguishable to a screen reader, and on a narrow screen the
              visible label is far from the input it belongs to. */}
          <Pressable
            accessibilityLabel={`Review ${feeFieldLabel(field)}`}
            accessibilityRole="button"
            onPress={() => ask(field)}
          >
            <Text style={styles.action}>Review change</Text>
          </Pressable>
        </View>
      ))}

      <ConfirmWriteSheet
        error={mutation.error}
        failure={mutation.failure}
        intent={mutation.pendingIntent}
        isRunning={mutation.status === "running"}
        onCancel={() => {
          mutation.cancel();
          setPending(null);
        }}
        onConfirm={() => void mutation.confirm()}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, gap: 8, padding: 16 },
  heading: { fontSize: 16, fontWeight: "600" },
  row: { gap: 4, paddingVertical: 10 },
  label: { fontSize: 14, fontWeight: "500" },
  current: { fontSize: 13 },
  input: { borderRadius: 8, borderWidth: 1, padding: 10 },
  action: { fontSize: 14, fontWeight: "600", paddingVertical: 6 },
  error: { fontSize: 13 },
});
