import { useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { StyleSheet, View } from "react-native";

import { invalidateCustomerWalletQueries } from "@mobile/account/invalidateCustomerWalletQueries";
import { getSharedMobileApiClient } from "@mobile/api/sharedClient";
import { resolveMobileSessionIdentity } from "@mobile/auth/session";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { getMobileEnv } from "@mobile/config/env";
import { useActiveLocale, useCopy } from "@mobile/i18n/useCopy";
import { formatDayIn } from "@mobile/i18n/dateLocale";
import { MotionPressable } from "@mobile/components/MotionPressable";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { Text, TextInput } from "@mobile/theme/AppText";
import { radii, spacing, typography } from "@mobile/theme/tokens";
import { createWithdrawApi } from "@mobile/withdraw/api";
import {
  PAYOUT_ACCOUNT_NUMBER_MAX_DIGITS,
  PAYOUT_ACCOUNT_NUMBER_MIN_DIGITS,
  evaluatePayoutAccountNumber,
  evaluatePayoutAccountName,
  evaluatePayoutBankName,
} from "@gogocash/contracts";
import { normalizeDigitPayoutAccountInput } from "@mobile/withdraw/payoutMethodModel";
import {
  payoutCorrectionLastDay,
  payoutCorrectionErrorCopy,
  type AwaitingPayoutCorrection,
} from "@mobile/withdraw/payoutDetailCorrection";
import {
  getPlayIntegrityHeaders,
  isPlayIntegrityRefusal,
  maybeShowPlayIntegrityRemediation,
  playIntegrityChallengePost,
  playIntegrityErrorCopy,
  type PlayIntegrityHeaders,
} from "@mobile/withdraw/playIntegrity";

const TITLE = "Update your bank details";
const BODY =
  "This withdrawal is waiting because the bank details look wrong. Your cash stays reserved.";
// #3473: the last day, the same day the deadline notice states.
const DEADLINE =
  "Update your bank details by {date}. If they are not updated in time, the request ends and the full amount, including the fee, goes back to your balance.";
const ACCOUNT_NUMBER_LABEL = "Bank account number";
const ACCOUNT_NAME_LABEL = "Bank account name";
const BANK_NAME_LABEL = "Bank name";
const SAVE_LABEL = "Save updated bank details";
const SUCCESS_LABEL =
  "Bank details updated. We will transfer your cash shortly.";
// #3113: a transfer the bank sent back was refunded in full, so nothing is
// reserved and no transfer follows the fix. The member withdraws again.
const RETURNED_BODY =
  "Your bank sent back a withdrawal. The full amount, including the fee, is back in your balance. Update your bank details before you withdraw again.";
const RETURNED_SUCCESS_LABEL = "Bank details updated. You can withdraw again.";
const ERROR_LABEL = "Could not update bank details. Please try again.";
const DIGITS_ONLY = "Account number must contain digits only.";
const DIGITS_LENGTH = "Account number must be 4-20 digits.";

export function PayoutDetailCorrectionPanel({
  rows,
}: {
  rows: readonly AwaitingPayoutCorrection[];
}) {
  const tc = useCopy();
  const styles = useThemedStyles(createStyles);
  const queryClient = useQueryClient();
  const session = useMobileSessionSnapshot();
  const seed = rows[0];
  const [accountNumber, setAccountNumber] = useState(seed?.accountNumber ?? "");
  const [accountName, setAccountName] = useState(seed?.accountName ?? "");
  const [bankName, setBankName] = useState(seed?.bankName ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");

  const note = useMemo(() => {
    for (const row of rows) {
      if (row.note) return row.note;
    }
    return "";
  }, [rows]);
  const locale = useActiveLocale();
  const lastDay = useMemo(() => payoutCorrectionLastDay(rows), [rows]);
  // The last day is a Bangkok calendar date. Noon local time on that date
  // formats as that same date in any time zone.
  const deadlineDate = lastDay
    ? formatDayIn(`${lastDay}T12:00:00`, locale)
    : null;
  // A hold keeps its cash reserved and is transferred after the fix; a
  // returned transfer (#3113) is already back in the balance. Each row kind
  // gets only the copy that is true for it.
  const hasHold = rows.some((row) => row.returned !== true);
  const hasReturn = rows.some((row) => row.returned === true);

  if (rows.length === 0 || getMobileEnv().accountDataSource !== "backend") {
    return null;
  }

  const onSave = async () => {
    const number = normalizeDigitPayoutAccountInput(accountNumber);
    const name = accountName.trim();
    const bank = bankName.trim();
    const numberResult = evaluatePayoutAccountNumber(number, bank);
    const nameResult = evaluatePayoutAccountName(name);
    const bankResult = evaluatePayoutBankName(bank);
    if (numberResult.ok !== true) {
      setError(
        numberResult.reason === "account_number_length"
          ? tc(DIGITS_LENGTH)
          : tc(DIGITS_ONLY),
      );
      return;
    }
    if (nameResult.ok !== true || bankResult.ok !== true) {
      setError(tc(ERROR_LABEL));
      return;
    }
    const requestIdentity = resolveMobileSessionIdentity(session);
    if (!requestIdentity) {
      setError(tc(ERROR_LABEL));
      return;
    }
    setBusy(true);
    setError("");
    setSuccess("");
    let integrity: PlayIntegrityHeaders | undefined;
    try {
      const client = await getSharedMobileApiClient(getMobileEnv().apiUrl);
      if (!client) {
        setError(tc(ERROR_LABEL));
        return;
      }
      const api = createWithdrawApi(client, requestIdentity);
      // Correcting payout details redirects money, so each save gets its own
      // single-use Play Integrity challenge (no headers off Android or with
      // the API mode off).
      integrity = await getPlayIntegrityHeaders({
        action: "withdraw.payout_details",
        post: playIntegrityChallengePost(client, requestIdentity),
      });
      await api.correctPayoutDetails(
        {
          account_number: number,
          account_name: name,
          bank_name: bank,
        },
        integrity.headers,
      );
      await invalidateCustomerWalletQueries(queryClient);
      setSuccess(tc(hasHold ? SUCCESS_LABEL : RETURNED_SUCCESS_LABEL));
    } catch (caught) {
      if (isPlayIntegrityRefusal(caught)) {
        await maybeShowPlayIntegrityRemediation(caught, integrity);
      }
      setError(
        tc(
          playIntegrityErrorCopy(caught) ??
            payoutCorrectionErrorCopy(caught) ??
            ERROR_LABEL,
        ),
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={styles.card} testID="payout-detail-correction-panel">
      <Text style={styles.title}>{tc(TITLE)}</Text>
      {hasHold ? <Text style={styles.body}>{tc(BODY)}</Text> : null}
      {hasHold && deadlineDate ? (
        <Text style={styles.note} testID="payout-detail-correction-deadline">
          {tc(DEADLINE, { date: deadlineDate })}
        </Text>
      ) : null}
      {hasReturn ? <Text style={styles.body}>{tc(RETURNED_BODY)}</Text> : null}
      {note ? <Text style={styles.note}>{note}</Text> : null}
      <Text style={styles.label}>{tc(BANK_NAME_LABEL)}</Text>
      <TextInput
        accessibilityLabel={tc(BANK_NAME_LABEL)}
        onChangeText={setBankName}
        style={styles.input}
        value={bankName}
      />
      <Text style={styles.label}>{tc(ACCOUNT_NAME_LABEL)}</Text>
      <TextInput
        accessibilityLabel={tc(ACCOUNT_NAME_LABEL)}
        onChangeText={setAccountName}
        style={styles.input}
        value={accountName}
      />
      <Text style={styles.label}>{tc(ACCOUNT_NUMBER_LABEL)}</Text>
      <TextInput
        accessibilityLabel={tc(ACCOUNT_NUMBER_LABEL)}
        autoCapitalize="none"
        keyboardType="number-pad"
        maxLength={PAYOUT_ACCOUNT_NUMBER_MAX_DIGITS}
        onChangeText={setAccountNumber}
        style={styles.input}
        value={accountNumber}
      />
      {error ? <Text style={styles.error}>{error}</Text> : null}
      {success ? <Text style={styles.success}>{success}</Text> : null}
      <MotionPressable
        accessibilityRole="button"
        disabled={
          busy || accountNumber.length < PAYOUT_ACCOUNT_NUMBER_MIN_DIGITS
        }
        onPress={() => {
          void onSave();
        }}
        style={styles.button}
      >
        <Text style={styles.buttonLabel}>{tc(SAVE_LABEL)}</Text>
      </MotionPressable>
    </View>
  );
}

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    card: {
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderRadius: radii.md,
      borderWidth: 1,
      gap: spacing.sm,
      marginBottom: spacing.md,
      padding: spacing.md,
    },
    title: {
      color: colors.ink,
      fontSize: typography.title,
      fontWeight: typography.titleWeight,
    },
    body: {
      color: colors.muted,
      fontSize: typography.body,
    },
    note: {
      color: colors.ink,
      fontSize: typography.body,
    },
    label: {
      color: colors.muted,
      fontSize: typography.caption,
      marginTop: spacing.xs,
    },
    input: {
      backgroundColor: colors.field,
      borderColor: colors.controlLine,
      borderRadius: 16,
      borderWidth: 1.5,
      color: colors.ink,
      fontSize: typography.body,
      minHeight: 44,
      paddingHorizontal: 16,
    },
    error: {
      color: colors.danger,
      fontSize: typography.body,
    },
    success: {
      color: colors.primaryDark,
      fontSize: typography.body,
    },
    button: {
      alignItems: "center",
      backgroundColor: colors.primary,
      borderRadius: radii.chip,
      marginTop: spacing.sm,
      paddingVertical: spacing.sm,
    },
    buttonLabel: {
      color: colors.onPrimary,
      fontSize: typography.action,
      fontWeight: typography.actionWeight,
    },
  });
}
