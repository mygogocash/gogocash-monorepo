import { View } from "react-native";

import { MotionPressable } from "@mobile/components/MotionPressable";
import { useCopy } from "@mobile/i18n/useCopy";
import { Text, TextInput } from "@mobile/theme/AppText";
import {
  AlertCircle as AlertIcon,
  BadgePercent as CouponIcon,
  CheckCircle2 as SuccessIcon,
} from "@mobile/theme/icons";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { typography } from "@mobile/theme/tokens";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";

import { formatThb, withdrawCopy } from "./moneyActionCopy";
import { createMoneyActionScreenStyles } from "./moneyActionStyles";

/**
 * Optional fee-coupon card: code field, Apply/Remove, and the error/applied
 * status lines. Apply, remove, the in-flight flag and the quoted discount are
 * CustomerMoneyActionScreen's; this renders them and forwards input events.
 */
export function WithdrawCouponCard({
  appliedCouponCode,
  couponApplying,
  couponError,
  couponFocused,
  couponInput,
  displayDiscount,
  onApplyCoupon,
  onBlurCoupon,
  onChangeCoupon,
  onFocusCoupon,
  onRemoveCoupon,
  stackCouponField,
}: {
  appliedCouponCode: string | null;
  couponApplying: boolean;
  couponError: string | null;
  couponFocused: boolean;
  couponInput: string;
  displayDiscount: number;
  onApplyCoupon: () => void;
  onBlurCoupon: () => void;
  onChangeCoupon: (value: string) => void;
  onFocusCoupon: () => void;
  onRemoveCoupon: () => void;
  stackCouponField: boolean;
}) {
  const styles = useThemedStyles(createMoneyActionScreenStyles);
  const { colors } = useTheme();
  const tc = useCopy();

  return (
    <View style={styles.couponCard}>
      <View style={styles.couponHeader}>
        <View style={styles.couponIcon}>
          <CouponIcon
            color={colors.primaryDark}
            size={20}
            strokeWidth={typography.iconStrokeWidth}
          />
        </View>
        <View style={styles.couponHeadingCopy}>
          <View style={styles.couponTitleRow}>
            <Text style={styles.fieldLabel}>
              {tc(withdrawCopy.couponLabel)}
            </Text>
            <View style={styles.optionalPill}>
              <Text style={styles.optionalPillText}>{tc("Optional")}</Text>
            </View>
          </View>
          <Text style={styles.couponHelper}>
            {tc(
              "Apply a valid code to reduce the withdrawal fee. Your balance stays unchanged.",
            )}
          </Text>
        </View>
      </View>
      <View
        style={[
          styles.couponInputRow,
          stackCouponField ? styles.couponInputRowStacked : null,
        ]}
      >
        <View
          style={[
            styles.couponInputShell,
            stackCouponField
              ? styles.couponInputShellStacked
              : styles.couponInputShellInline,
            couponFocused ? styles.couponInputShellFocused : null,
            couponError ? styles.couponInputShellError : null,
            appliedCouponCode ? styles.couponInputShellApplied : null,
          ]}
        >
          {appliedCouponCode ? (
            <SuccessIcon color={colors.primaryDark} size={19} />
          ) : (
            <CouponIcon
              color={couponError ? colors.danger : colors.muted}
              size={19}
            />
          )}
          <TextInput
            accessibilityLabel={tc(withdrawCopy.couponLabel)}
            autoCapitalize="characters"
            autoCorrect={false}
            editable={!appliedCouponCode && !couponApplying}
            onBlur={onBlurCoupon}
            onChangeText={onChangeCoupon}
            onFocus={onFocusCoupon}
            placeholder={tc(withdrawCopy.couponPlaceholder)}
            placeholderTextColor={colors.placeholder}
            style={styles.couponInput}
            testID="withdraw-coupon-input"
            value={couponInput}
          />
        </View>
        {appliedCouponCode ? (
          <MotionPressable
            accessibilityLabel={tc(withdrawCopy.couponRemove)}
            accessibilityRole="button"
            onPress={onRemoveCoupon}
            pressScale={0.98}
            style={[
              styles.couponActionButton,
              styles.couponRemoveButton,
              stackCouponField ? styles.couponActionButtonStacked : null,
            ]}
          >
            <Text style={[styles.couponActionText, styles.couponRemoveText]}>
              {tc(withdrawCopy.couponRemove)}
            </Text>
          </MotionPressable>
        ) : (
          <MotionPressable
            accessibilityLabel={tc(withdrawCopy.couponApply)}
            accessibilityRole="button"
            accessibilityState={{
              busy: couponApplying,
              disabled: couponApplying || couponInput.trim().length === 0,
            }}
            disabled={couponApplying || couponInput.trim().length === 0}
            onPress={onApplyCoupon}
            pressScale={0.98}
            style={[
              styles.couponActionButton,
              stackCouponField ? styles.couponActionButtonStacked : null,
              couponApplying || couponInput.trim().length === 0
                ? styles.couponActionButtonDisabled
                : null,
            ]}
          >
            <Text style={styles.couponActionText}>
              {couponApplying ? tc("Applying…") : tc(withdrawCopy.couponApply)}
            </Text>
          </MotionPressable>
        )}
      </View>
      {couponError ? (
        <View
          accessibilityLiveRegion="polite"
          style={[styles.couponStatus, styles.couponStatusError]}
        >
          <AlertIcon color={colors.danger} size={16} />
          <Text style={styles.couponErrorText}>{couponError}</Text>
        </View>
      ) : null}
      {appliedCouponCode ? (
        <View
          accessibilityLiveRegion="polite"
          style={[styles.couponStatus, styles.couponStatusApplied]}
        >
          <SuccessIcon color={colors.primaryDark} size={16} />
          <Text style={styles.couponAppliedText}>
            {appliedCouponCode} {tc("applied")} · {tc("You save")}{" "}
            {formatThb(displayDiscount)} THB
          </Text>
        </View>
      ) : null}
    </View>
  );
}
