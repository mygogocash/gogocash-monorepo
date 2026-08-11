/**
 * /conversion/add — record a manual conversion.
 *
 * Was blocked because the web screen it would have been ported from posted to
 * a mock and lied about success. That endpoint now exists for real
 * (POST /admin/add-conversion), so this is a port against a working contract
 * rather than a replica of a broken one.
 */
import { useCallback, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";

import { getSharedAdminApiClient } from "@admin/api/sharedClient";
import {
  assertConversionRecordable,
  describeManualConversion,
  type ManualConversionInput,
  recordManualConversion,
} from "@admin/api/manualConversionApi";
import { useSharedAdminSession } from "@admin/auth/AdminSessionProvider";
import { canAdminister } from "@admin/auth/adminRole";
import { ConfirmWriteSheet } from "@admin/mutations/ConfirmWriteSheet";
import { useConfirmedMutation } from "@admin/mutations/useConfirmedMutation";
import {
  buttonStyle,
  buttonTextStyle,
  inputStyle,
  screenContentStyle,
  screenStyle,
  space,
  type as typeScale,
  useThemedStyles,
  type AdminTheme,
} from "@admin/theme";

export function ManualConversionScreen() {
  const styles = useThemedStyles(createManualConversionStyles);
  const [offerId, setOfferId] = useState("");
  const [userId, setUserId] = useState("");
  const [saleAmount, setSaleAmount] = useState("");
  const [payout, setPayout] = useState("");
  const [currency, setCurrency] = useState("THB");
  const [orderId, setOrderId] = useState("");
  const [remark, setRemark] = useState("");
  const [invalid, setInvalid] = useState<string | null>(null);
  const [recorded, setRecorded] = useState<string | null>(null);
  const stagedConversion = useRef<ManualConversionInput | null>(null);

  const { state: sessionState } = useSharedAdminSession();

  const fields = {
    offerId: Number(offerId),
    userId,
    saleAmount: saleAmount.trim() === "" ? Number.NaN : Number(saleAmount),
    payout: payout.trim() === "" ? Number.NaN : Number(payout),
    currency,
    orderId,
    remark,
  };

  const run = useCallback(async () => {
    const approvedConversion = stagedConversion.current;
    if (!approvedConversion) {
      throw new Error("No manual conversion is staged.");
    }
    const result = await recordManualConversion(
      await getSharedAdminApiClient(),
      approvedConversion,
    );
    // Server truth. The status is the part an operator must not assume.
    setRecorded(`${result.conversion_status} · ${result.offer_name}`);
  }, []);

  // Default deny: the server has to say yes, and it re-says it every refresh.
  const writesEnabled =
    sessionState.status === "signed-in" && sessionState.identity.writesEnabled;
  const mutation = useConfirmedMutation(run, { writesEnabled });

  // Match @Roles('superadmin') exactly. Offering this to approvers/admins only
  // trains operators to treat the API's inevitable 403 as application noise.
  const mayRecord =
    sessionState.status === "signed-in" &&
    canAdminister(sessionState.identity.role);

  const ask = () => {
    try {
      setInvalid(null);
      assertConversionRecordable(fields);
      const { effect, consequences } = describeManualConversion(fields);
      // Bind the payload to the prose the operator is about to approve. The
      // form remains editable while the sheet is open.
      stagedConversion.current = { ...fields };
      mutation.request({ effect, band: "money-path", consequences });
    } catch (caught) {
      setInvalid(caught instanceof Error ? caught.message : "Cannot continue.");
    }
  };

  return (
    <View style={styles.container}>
      <Text style={styles.heading}>Record conversion</Text>

      <TextInput
        accessibilityLabel="Offer id"
        inputMode="numeric"
        onChangeText={setOfferId}
        placeholder="Offer id"
        placeholderTextColor={styles.placeholderColor.color}
        style={styles.input}
        value={offerId}
      />
      <TextInput
        accessibilityLabel="Member id"
        autoCapitalize="none"
        onChangeText={setUserId}
        placeholder="Member id (24 characters)"
        placeholderTextColor={styles.placeholderColor.color}
        style={styles.input}
        value={userId}
      />
      <TextInput
        accessibilityLabel="Order id"
        autoCapitalize="none"
        onChangeText={setOrderId}
        placeholder="Merchant order id"
        placeholderTextColor={styles.placeholderColor.color}
        style={styles.input}
        value={orderId}
      />
      <TextInput
        accessibilityLabel="Sale amount"
        inputMode="decimal"
        onChangeText={setSaleAmount}
        placeholder="Sale amount"
        placeholderTextColor={styles.placeholderColor.color}
        style={styles.input}
        value={saleAmount}
      />
      <TextInput
        accessibilityLabel="Payout"
        inputMode="decimal"
        onChangeText={setPayout}
        placeholder="Payout"
        placeholderTextColor={styles.placeholderColor.color}
        style={styles.input}
        value={payout}
      />
      <TextInput
        accessibilityLabel="Currency"
        autoCapitalize="characters"
        onChangeText={setCurrency}
        placeholder="Currency"
        placeholderTextColor={styles.placeholderColor.color}
        style={styles.input}
        value={currency}
      />
      <TextInput
        accessibilityLabel="Remark"
        onChangeText={setRemark}
        placeholder="Remark (optional)"
        placeholderTextColor={styles.placeholderColor.color}
        style={styles.input}
        value={remark}
      />

      {invalid ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {invalid}
        </Text>
      ) : null}

      {recorded ? <Text style={styles.done}>Recorded: {recorded}</Text> : null}

      {mayRecord ? (
        <Pressable
          accessibilityRole="button"
          onPress={ask}
          style={styles.submitButton}
        >
          <Text style={styles.submitText}>Review conversion</Text>
        </Pressable>
      ) : (
        <Text style={styles.readOnly}>
          Your role cannot record conversions.
        </Text>
      )}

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

/**
 * "Review conversion" was a bare `Text` with 10pt of vertical padding — roughly
 * 38pt against the 44pt floor — and all seven inputs declared `borderWidth: 1`
 * with no `borderColor`, which React Native resolves to BLACK. The submit now
 * goes through `buttonStyle` on the PRESSABLE (not on the label) and the inputs
 * through `inputStyle`, where the border colour is mandatory.
 *
 * `readOnly` is `warningText`, not a muted grey: "your role cannot record
 * conversions" is the sentence explaining why the button an operator came here
 * to press is absent, so it is a caution rather than a caption.
 */
function createManualConversionStyles(t: AdminTheme) {
  return StyleSheet.create({
    container: {
      ...screenContentStyle(t.layout.screenPadding, t.layout.maxContentWidth),
      ...screenStyle(t.colors),
      gap: space.sm,
    },
    heading: { ...typeScale.subtitle, color: t.colors.ink },
    input: inputStyle(t.colors),
    placeholderColor: { color: t.colors.placeholder },
    submitButton: buttonStyle(t.colors, "primary"),
    submitText: buttonTextStyle(t.colors, "primary"),
    readOnly: {
      ...typeScale.label,
      color: t.colors.warningText,
      paddingVertical: space.sm,
    },
    error: { ...typeScale.body, color: t.colors.dangerText },
    /** `accentText`, never `accent`: mint on the canvas is 1.99:1. */
    done: { ...typeScale.value, color: t.colors.accentText },
  });
}
