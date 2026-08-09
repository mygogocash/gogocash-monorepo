/**
 * /points and /reward — credit value to a user.
 *
 * One screen for both. They differ only in the endpoint and whether a currency
 * applies; they are identical in the thing that matters, which is that a wrong
 * entry mints balance a customer can withdraw.
 *
 * No optimistic state: the form does not clear until the server confirms. A
 * cleared form is how an operator concludes a grant landed and grants again.
 */
import { useCallback, useState } from "react";
import { StyleSheet, Text, TextInput, View, Pressable } from "react-native";

import {
  type ValueGrant,
  type ValueGrantKind,
  assertGrantable,
  describeGrant,
  grantValue,
} from "@admin/api/valueGrantApi";
import { getSharedAdminApiClient } from "@admin/api/sharedClient";
import { useSharedAdminSession } from "@admin/auth/AdminSessionProvider";
import { ConfirmWriteSheet } from "@admin/mutations/ConfirmWriteSheet";
import { useConfirmedMutation } from "@admin/mutations/useConfirmedMutation";

export function ValueGrantScreen({ kind }: { kind: ValueGrantKind }) {
  const [label, setLabel] = useState("");
  const [amount, setAmount] = useState("");
  const [user, setUser] = useState("");
  const [currency, setCurrency] = useState("THB");
  const [invalid, setInvalid] = useState<string | null>(null);

  const grant: ValueGrant = {
    kind,
    label,
    // An empty field is NaN, not 0. assertGrantable rejects both, but the
    // distinction matters: 0 would look like a deliberate zero grant.
    amount: amount.trim() === "" ? Number.NaN : Number(amount),
    user,
    currency: kind === "reward" ? currency : undefined,
  };

  const run = useCallback(
    async () => grantValue(await getSharedAdminApiClient(), grant),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [kind, label, amount, user, currency],
  );
  const { state: sessionState } = useSharedAdminSession();
  // Default deny: the server has to say yes, and it re-says it every refresh.
  const writesEnabled =
    sessionState.status === "signed-in" && sessionState.identity.writesEnabled;
  const mutation = useConfirmedMutation(run, { writesEnabled });

  const ask = () => {
    try {
      setInvalid(null);
      // Validate BEFORE staging the confirmation. Without this an empty form
      // produced a sheet reading 'Credit NaN points to  as ""' — long enough to
      // pass assertSpecificEffect, and exactly the nonsense prompt the
      // substrate exists to prevent. grantValue re-checks; this is about what
      // the operator is asked to approve.
      assertGrantable(grant);
      mutation.request({
        effect: describeGrant(grant),
        band: "money-path",
        consequences: ["The recipient can withdraw this balance."],
      });
    } catch (caught) {
      // Covers both an invalid grant and a confirmation too vague to show.
      setInvalid(caught instanceof Error ? caught.message : "Cannot continue.");
    }
  };

  const done = mutation.status === "done";

  return (
    <View style={styles.container}>
      <Text style={styles.heading}>
        {kind === "points" ? "Grant points" : "Grant reward"}
      </Text>

      <TextInput
        accessibilityLabel="Recipient"
        autoCapitalize="none"
        onChangeText={setUser}
        placeholder="Recipient"
        style={styles.input}
        value={user}
      />
      <TextInput
        accessibilityLabel="Amount"
        inputMode="numeric"
        onChangeText={setAmount}
        placeholder="Amount"
        style={styles.input}
        value={amount}
      />
      {kind === "reward" ? (
        <TextInput
          accessibilityLabel="Currency"
          autoCapitalize="characters"
          onChangeText={setCurrency}
          placeholder="Currency"
          style={styles.input}
          value={currency}
        />
      ) : null}
      <TextInput
        accessibilityLabel="Label"
        onChangeText={setLabel}
        placeholder={kind === "points" ? "Point name" : "Reward type"}
        style={styles.input}
        value={label}
      />

      {invalid ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {invalid}
        </Text>
      ) : null}

      {done ? (
        // Stated only after the server answered. The form is left filled so the
        // operator can see exactly what was sent.
        <Text style={styles.done}>Credited.</Text>
      ) : null}

      <Pressable accessibilityRole="button" onPress={ask}>
        <Text style={styles.submit}>Review grant</Text>
      </Pressable>

      <ConfirmWriteSheet
        error={mutation.error}
        failure={mutation.failure}
        intent={mutation.pendingIntent}
        isRunning={mutation.status === "running"}
        onCancel={mutation.cancel}
        onConfirm={() => void mutation.confirm()}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, gap: 8, padding: 16 },
  heading: { fontSize: 16, fontWeight: "600" },
  input: { borderRadius: 8, borderWidth: 1, padding: 10 },
  submit: { fontSize: 15, fontWeight: "600", paddingVertical: 10 },
  error: { fontSize: 13 },
  done: { fontSize: 14, fontWeight: "500" },
});
