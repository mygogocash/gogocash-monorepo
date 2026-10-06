import { Link } from "expo-router";
import { Pressable, View } from "react-native";

import { useCopy } from "@mobile/i18n/useCopy";
import { Text, TextInput } from "@mobile/theme/AppText";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import {
  MANUAL_WITHDRAW_CURRENCIES,
  type ManualWithdrawCurrency,
} from "@mobile/withdraw/api";
import {
  maskAccountNumber,
  type PayoutMethod,
} from "@mobile/withdraw/payoutMethodModel";

import { MoneyActionSelect } from "./MoneyActionSelect";
import { formatThb, withdrawCopy } from "./moneyActionCopy";
import { createMoneyActionScreenStyles } from "./moneyActionStyles";

/**
 * Withdrawal method + bank selectors, the MiniPay address/currency fields and
 * the minimum-withdrawal row. Selection handlers (analytics, coupon reset,
 * validation clearing) stay in CustomerMoneyActionScreen and arrive as
 * callbacks; this only lays the controls out.
 */
export function WithdrawMethodField({
  effectiveMinWithdraw,
  isMiniPayWithdraw,
  knownBalanceUsd,
  manualCurrency,
  methods,
  miniPayWithdrawAddress,
  minipayRuntime,
  onChangeMiniPayAddress,
  onSelectBank,
  onSelectManualCurrency,
  onSelectMethod,
  selectedMethodId,
  solanaWalletListed = false,
  withdrawMethod,
  withdrawMethodValidationAttempted,
}: {
  effectiveMinWithdraw: number;
  isMiniPayWithdraw: boolean;
  knownBalanceUsd: number;
  manualCurrency: ManualWithdrawCurrency;
  methods: readonly PayoutMethod[];
  miniPayWithdrawAddress: string;
  minipayRuntime: boolean;
  onChangeMiniPayAddress: (value: string) => void;
  onSelectBank: (methodId: string) => void;
  onSelectManualCurrency: (currency: ManualWithdrawCurrency) => void;
  onSelectMethod: (method: string) => void;
  selectedMethodId: string;
  /**
   * #2997: "Solana wallet (USDC)" is listed only when the build ceiling, the
   * MWA module and GET /withdraw/solana/config agree, or while a Solana
   * withdrawal is in progress (useSolanaWithdrawOption `listed`).
   */
  solanaWalletListed?: boolean;
  withdrawMethod: string;
  withdrawMethodValidationAttempted: boolean;
}) {
  const styles = useThemedStyles(createMoneyActionScreenStyles);
  const { colors } = useTheme();
  const tc = useCopy();

  return (
    <View style={styles.fieldBlock}>
      <Text style={styles.fieldLabel}>{tc(withdrawCopy.methodLabel)}</Text>
      {/* One available method is a confirmed value, not a decision. The
          selector becomes interactive automatically when MiniPay adds a
          second option. */}
      <MoneyActionSelect
        accessibilityLabel={tc(withdrawCopy.methodLabel)}
        onSelect={onSelectMethod}
        options={[
          {
            value: "bank_transfer",
            label: tc(withdrawCopy.bankTransfer),
          },
          ...(minipayRuntime
            ? [
                {
                  value: "minipay_manual",
                  label: tc("MiniPay (Crypto)"),
                },
              ]
            : []),
          ...(solanaWalletListed
            ? [{ value: "solana_usdc", label: tc("Solana wallet (USDC)") }]
            : []),
        ]}
        placeholder={tc(withdrawCopy.bankTransfer)}
        staticWhenSingleOption
        testID="withdraw-method-select"
        value={withdrawMethod}
      />
      {isMiniPayWithdraw ? (
        <View style={{ gap: 10 }}>
          <TextInput
            autoCapitalize="none"
            autoCorrect={false}
            onChangeText={onChangeMiniPayAddress}
            placeholder={tc("0x… MiniPay wallet address")}
            placeholderTextColor={colors.placeholder}
            style={styles.amountInput}
            testID="withdraw-minipay-address"
            value={miniPayWithdrawAddress}
          />
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            {MANUAL_WITHDRAW_CURRENCIES.map((currency) => (
              <Pressable
                key={currency}
                accessibilityRole="button"
                onPress={() => onSelectManualCurrency(currency)}
                style={[
                  styles.manageButton,
                  manualCurrency === currency && {
                    borderColor: colors.primary,
                  },
                ]}
                testID={`withdraw-currency-${currency}`}
              >
                <Text style={styles.manageButtonText}>{currency}</Text>
              </Pressable>
            ))}
          </View>
          <Text style={styles.minText}>
            {tc(withdrawCopy.availableLabel)}: {formatThb(knownBalanceUsd)}{" "}
            {manualCurrency}
          </Text>
        </View>
      ) : solanaWalletListed && withdrawMethod === "solana_usdc" ? null : (
        /* Only show the required-field border after a rejected submit. A saved
            default method is hydrated above and should never look invalid on load. */
        <MoneyActionSelect
          accessibilityLabel={tc(withdrawCopy.bankPlaceholder)}
          hasError={withdrawMethodValidationAttempted}
          onSelect={onSelectBank}
          options={methods.map((m) => ({
            value: m.id,
            label: m.bankName,
            /* The list row disambiguates two accounts at one bank, so it keeps the
               full number. The closed bar is the payout destination a member
               confirms at a glance — bank alone could not answer "which account?"
               Masked with the SAME expression the Withdraw Methods page uses, so
               one account never shows two different tails across the two screens.
               Display only: #1134: a mask written back fails digits-only
               validation, and `accountNo` above stays the raw value. */
            selectedLabel: `${m.bankName} ${
              m.maskedAccount ?? maskAccountNumber(m.accountNo)
            }`,
            sublabel: m.accountNo,
          }))}
          placeholder={tc(withdrawCopy.bankPlaceholder)}
          testID="withdraw-bank-select"
          value={selectedMethodId || null}
        />
      )}
      <View style={styles.minRow}>
        <Text style={styles.minText}>
          {tc(withdrawCopy.minWithdrawLabel)}: {formatThb(effectiveMinWithdraw)}{" "}
          THB
        </Text>
        <Link asChild href="/method">
          <Pressable accessibilityRole="button" style={styles.manageButton}>
            <Text style={styles.manageButtonText}>
              {tc(withdrawCopy.manageMethod)}
            </Text>
          </Pressable>
        </Link>
      </View>
    </View>
  );
}
