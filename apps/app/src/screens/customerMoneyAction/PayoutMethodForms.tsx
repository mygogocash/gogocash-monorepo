import { Pressable, View } from "react-native";

import { useCopy } from "@mobile/i18n/useCopy";
import { Text, TextInput } from "@mobile/theme/AppText";
import { Save as SaveIcon } from "@mobile/theme/icons";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";

import { createMoneyActionScreenStyles } from "./moneyActionStyles";

/*
 * Payout method add/edit form bodies (one per tab) and the Cancel/Save row.
 * Field values, input normalization, the default toggles and save live in
 * CustomerMoneyActionScreen; these render them and forward input events.
 * `focusedField` only drives the brand-green focus ring.
 */

type FocusFieldProps = {
  focusedField: string | null;
  onFocusField: (field: string | null) => void;
};

/** Bank tab: bank, account number, owner names and the default switch. */
export function BankPayoutForm({
  bankAccountName,
  bankAccountNo,
  bankEnglishName,
  bankIsDefault,
  bankName,
  focusedField,
  onChangeBankAccountName,
  onChangeBankAccountNo,
  onChangeBankEnglishName,
  onChangeBankName,
  onFocusField,
  onToggleBankIsDefault,
}: FocusFieldProps & {
  bankAccountName: string;
  bankAccountNo: string;
  bankEnglishName: string;
  bankIsDefault: boolean;
  bankName: string;
  onChangeBankAccountName: (value: string) => void;
  onChangeBankAccountNo: (value: string) => void;
  onChangeBankEnglishName: (value: string) => void;
  onChangeBankName: (value: string) => void;
  onToggleBankIsDefault: () => void;
}) {
  const styles = useThemedStyles(createMoneyActionScreenStyles);
  const { colors } = useTheme();
  const tc = useCopy();

  return (
    <View style={styles.formSection}>
      <View style={styles.inputGroup}>
        <Text style={styles.inputLabel}>{tc("Bank Name")}</Text>
        <View
          style={[
            styles.inputBox,
            focusedField === "bankName" ? styles.inputFocused : null,
          ]}
        >
          <TextInput
            onBlur={() => onFocusField(null)}
            onChangeText={onChangeBankName}
            onFocus={() => onFocusField("bankName")}
            placeholder={tc("Select bank (e.g. SCB, Kasikorn)")}
            placeholderTextColor={colors.placeholder}
            style={styles.textInput}
            value={bankName}
          />
        </View>
      </View>
      <View style={styles.inputGroup}>
        <Text style={styles.inputLabel}>{tc("Account Number")}</Text>
        <View
          style={[
            styles.inputBox,
            focusedField === "bankAccountNo" ? styles.inputFocused : null,
          ]}
        >
          <TextInput
            // @ts-expect-error RN Web dataSet → data-ph-block (D8 DOM backstop)
            dataSet={{ phBlock: "true" }}
            keyboardType="numeric"
            onBlur={() => onFocusField(null)}
            onChangeText={onChangeBankAccountNo}
            onFocus={() => onFocusField("bankAccountNo")}
            placeholder={tc("Account Number")}
            placeholderTextColor={colors.placeholder}
            style={styles.textInput}
            value={bankAccountNo}
          />
        </View>
      </View>
      <View style={styles.inputGroup}>
        <Text style={styles.inputLabel}>{tc("Account Owner Name")}</Text>
        <View
          style={[
            styles.inputBox,
            focusedField === "bankAccountName" ? styles.inputFocused : null,
          ]}
        >
          <TextInput
            // @ts-expect-error RN Web dataSet → data-ph-block (D8 DOM backstop)
            dataSet={{ phBlock: "true" }}
            onBlur={() => onFocusField(null)}
            onChangeText={onChangeBankAccountName}
            onFocus={() => onFocusField("bankAccountName")}
            placeholder={tc("Full Name")}
            placeholderTextColor={colors.placeholder}
            style={styles.textInput}
            value={bankAccountName}
          />
        </View>
      </View>
      <View style={styles.inputGroup}>
        <Text style={styles.inputLabel}>{tc("Owner English Name")}</Text>
        <View
          style={[
            styles.inputBox,
            focusedField === "bankEnglishName" ? styles.inputFocused : null,
          ]}
        >
          <TextInput
            // @ts-expect-error RN Web dataSet → data-ph-block (D8 DOM backstop)
            dataSet={{ phBlock: "true" }}
            onBlur={() => onFocusField(null)}
            onChangeText={onChangeBankEnglishName}
            onFocus={() => onFocusField("bankEnglishName")}
            placeholder={tc("English Name")}
            placeholderTextColor={colors.placeholder}
            style={styles.textInput}
            value={bankEnglishName}
          />
        </View>
      </View>
      <View style={styles.defaultRow}>
        <Text style={styles.inputLabel}>{tc("Set as Default Method")}</Text>
        <Pressable
          onPress={onToggleBankIsDefault}
          style={[styles.switchOuter, bankIsDefault && styles.switchOuterOn]}
        >
          <View
            style={[styles.switchInner, bankIsDefault && styles.switchInnerOn]}
          />
        </Pressable>
      </View>
    </View>
  );
}

/** PromptPay tab: ID type, PromptPay code, owner names and the default switch. */
export function PromptPayPayoutForm({
  focusedField,
  onChangePpCode,
  onChangePpEnglishName,
  onChangePpThaiName,
  onFocusField,
  onSelectPpIdType,
  onTogglePpIsDefault,
  ppCode,
  ppEnglishName,
  ppIdType,
  ppIsDefault,
  ppThaiName,
}: FocusFieldProps & {
  onChangePpCode: (value: string) => void;
  onChangePpEnglishName: (value: string) => void;
  onChangePpThaiName: (value: string) => void;
  onSelectPpIdType: (idType: "phone" | "citizen") => void;
  onTogglePpIsDefault: () => void;
  ppCode: string;
  ppEnglishName: string;
  ppIdType: "phone" | "citizen";
  ppIsDefault: boolean;
  ppThaiName: string;
}) {
  const styles = useThemedStyles(createMoneyActionScreenStyles);
  const { colors } = useTheme();
  const tc = useCopy();

  return (
    <View style={styles.formSection}>
      <View style={styles.idTypeRow}>
        <Pressable
          onPress={() => onSelectPpIdType("phone")}
          style={[
            styles.idTypeBtn,
            ppIdType === "phone" && styles.idTypeBtnActive,
          ]}
        >
          <View
            style={[
              styles.radioOuter,
              ppIdType === "phone" && styles.radioOuterActive,
            ]}
          >
            {ppIdType === "phone" ? <View style={styles.radioInner} /> : null}
          </View>
          <Text
            style={[
              styles.idTypeBtnText,
              ppIdType === "phone" && styles.idTypeBtnTextActive,
            ]}
          >
            {tc("Phone ID")}
          </Text>
        </Pressable>
        <Pressable
          onPress={() => onSelectPpIdType("citizen")}
          style={[
            styles.idTypeBtn,
            ppIdType === "citizen" && styles.idTypeBtnActive,
          ]}
        >
          <View
            style={[
              styles.radioOuter,
              ppIdType === "citizen" && styles.radioOuterActive,
            ]}
          >
            {ppIdType === "citizen" ? <View style={styles.radioInner} /> : null}
          </View>
          <Text
            style={[
              styles.idTypeBtnText,
              ppIdType === "citizen" && styles.idTypeBtnTextActive,
            ]}
          >
            {tc("Citizen ID")}
          </Text>
        </Pressable>
      </View>

      <View style={styles.inputGroup}>
        <Text style={styles.inputLabel}>{tc("PromptPay Code")}</Text>
        <View
          style={[
            styles.inputBox,
            focusedField === "ppCode" ? styles.inputFocused : null,
          ]}
        >
          <TextInput
            keyboardType="numeric"
            onBlur={() => onFocusField(null)}
            onChangeText={onChangePpCode}
            onFocus={() => onFocusField("ppCode")}
            placeholder={tc("Phone number or 13-digit ID")}
            placeholderTextColor={colors.placeholder}
            style={styles.textInput}
            value={ppCode}
          />
        </View>
      </View>

      <View style={styles.inputGroup}>
        <Text style={styles.inputLabel}>{tc("Owner Thai Name")}</Text>
        <View
          style={[
            styles.inputBox,
            focusedField === "ppThaiName" ? styles.inputFocused : null,
          ]}
        >
          <TextInput
            onBlur={() => onFocusField(null)}
            onChangeText={onChangePpThaiName}
            onFocus={() => onFocusField("ppThaiName")}
            placeholder={tc("ภาษาไทย")}
            placeholderTextColor={colors.placeholder}
            style={styles.textInput}
            value={ppThaiName}
          />
        </View>
      </View>

      <View style={styles.inputGroup}>
        <Text style={styles.inputLabel}>{tc("Owner English Name")}</Text>
        <View
          style={[
            styles.inputBox,
            focusedField === "ppEnglishName" ? styles.inputFocused : null,
          ]}
        >
          <TextInput
            onBlur={() => onFocusField(null)}
            onChangeText={onChangePpEnglishName}
            onFocus={() => onFocusField("ppEnglishName")}
            placeholder={tc("English Name")}
            placeholderTextColor={colors.placeholder}
            style={styles.textInput}
            value={ppEnglishName}
          />
        </View>
      </View>

      <View style={styles.defaultRow}>
        <Text style={styles.inputLabel}>{tc("Set as Default Method")}</Text>
        <Pressable
          onPress={onTogglePpIsDefault}
          style={[styles.switchOuter, ppIsDefault && styles.switchOuterOn]}
        >
          <View
            style={[styles.switchInner, ppIsDefault && styles.switchInnerOn]}
          />
        </Pressable>
      </View>
    </View>
  );
}

/** Crypto tab: wallet address and the default switch. */
export function CryptoPayoutForm({
  cryptoAddress,
  cryptoIsDefault,
  focusedField,
  onChangeCryptoAddress,
  onFocusField,
  onToggleCryptoIsDefault,
}: FocusFieldProps & {
  cryptoAddress: string;
  cryptoIsDefault: boolean;
  onChangeCryptoAddress: (value: string) => void;
  onToggleCryptoIsDefault: () => void;
}) {
  const styles = useThemedStyles(createMoneyActionScreenStyles);
  const { colors } = useTheme();
  const tc = useCopy();

  return (
    <View style={styles.formSection}>
      <View style={styles.inputGroup}>
        <Text style={styles.inputLabel}>{tc("Crypto Wallet Address")}</Text>
        <View
          style={[
            styles.inputBox,
            focusedField === "cryptoAddress" ? styles.inputFocused : null,
          ]}
        >
          <TextInput
            onBlur={() => onFocusField(null)}
            onChangeText={onChangeCryptoAddress}
            onFocus={() => onFocusField("cryptoAddress")}
            placeholder="0x..."
            placeholderTextColor={colors.placeholder}
            style={styles.textInput}
            value={cryptoAddress}
          />
        </View>
      </View>
      <View style={styles.defaultRow}>
        <Text style={styles.inputLabel}>{tc("Set as Default Method")}</Text>
        <Pressable
          onPress={onToggleCryptoIsDefault}
          style={[styles.switchOuter, cryptoIsDefault && styles.switchOuterOn]}
        >
          <View
            style={[
              styles.switchInner,
              cryptoIsDefault && styles.switchInnerOn,
            ]}
          />
        </Pressable>
      </View>
    </View>
  );
}

/** Commit row INSIDE the form card, right-aligned (Cancel + Save). */
export function PayoutMethodActions({
  hasPayoutChanges,
  onCancel,
  onSave,
}: {
  hasPayoutChanges: boolean;
  onCancel: () => void;
  onSave: () => void;
}) {
  const styles = useThemedStyles(createMoneyActionScreenStyles);
  const { colors } = useTheme();
  const tc = useCopy();

  return (
    <View style={styles.payoutActionsRow}>
      <Pressable
        accessibilityLabel={tc("Cancel")}
        accessibilityRole="button"
        onPress={onCancel}
        style={styles.payoutCancelBtn}
      >
        <Text style={styles.payoutCancelBtnText}>{tc("Cancel")}</Text>
      </Pressable>
      <Pressable
        accessibilityLabel={tc("Save")}
        accessibilityRole="button"
        accessibilityState={{ disabled: !hasPayoutChanges }}
        disabled={!hasPayoutChanges}
        onPress={onSave}
        style={[
          styles.payoutSaveBtn,
          hasPayoutChanges ? null : styles.payoutSaveBtnDisabled,
        ]}
      >
        <Text style={styles.payoutSaveBtnText}>{tc("Save")}</Text>
        <SaveIcon color={colors.white} size={14} />
      </Pressable>
    </View>
  );
}
