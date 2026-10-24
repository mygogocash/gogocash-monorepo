import { useRouter } from "expo-router";
import { useState } from "react";
import { StyleSheet, View } from "react-native";

import { ApiError } from "@mobile/api/client";
import { getSharedMobileApiClient } from "@mobile/api/sharedClient";
import {
  mobileSessionMatchesIdentity,
  resolveMobileSessionIdentity,
} from "@mobile/auth/session";
import { getSharedSessionStore } from "@mobile/auth/sharedSessionStore";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { MotionPressable } from "@mobile/components/MotionPressable";
import { ProfileSubPageFrame } from "@mobile/components/ProfileSubPageFrame";
import { getMobileEnv } from "@mobile/config/env";
import {
  toastErrorMessages,
  userErrorMessageFromUnknown,
} from "@mobile/i18n/toastMessages";
import { useCopy } from "@mobile/i18n/useCopy";
import { playHaptic } from "@mobile/lib/hapticMoment";
import { pickThemed, type ThemeColors } from "@mobile/theme/colorPalettes";
import { Text, TextInput } from "@mobile/theme/AppText";
import { BadgePercent as CouponIcon } from "@mobile/theme/icons";
import { radii, spacing, typography } from "@mobile/theme/tokens";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import {
  createWithdrawApi,
  type WithdrawFeeCouponLookupResponse,
} from "@mobile/withdraw/api";

export const WALLET_COUPONS_TITLE = "Redeem coupon";
export const WALLET_COUPONS_HELPER =
  "Enter a GoGoCash withdrawal coupon code. Checking it does not use it up.";
export const WALLET_COUPONS_CHECK = "Check coupon";
export const WALLET_COUPONS_USE_ON_WITHDRAW = "Use on withdraw";
export const WALLET_COUPONS_FREE_LEFT = "{count} free withdrawals left";
export const WALLET_COUPONS_USES_LEFT = "{count} uses left";
export const WALLET_COUPONS_VALID = "This coupon is valid.";

function couponLookupErrorMessage(error: unknown): string {
  if (
    error instanceof ApiError &&
    error.status >= 400 &&
    error.status < 500 &&
    error.message.trim()
  ) {
    return error.message;
  }
  return userErrorMessageFromUnknown(error, toastErrorMessages.requestFailed);
}

function remainingUsesCopy(
  result: WithdrawFeeCouponLookupResponse,
  tc: (english: string) => string,
): string {
  const template =
    result.discount_mode === "waive"
      ? WALLET_COUPONS_FREE_LEFT
      : WALLET_COUPONS_USES_LEFT;
  return tc(template).replace("{count}", String(result.remaining_uses));
}

export function CustomerWalletCouponsScreen() {
  const tc = useCopy();
  const router = useRouter();
  const styles = useThemedStyles(createWalletCouponsStyles);
  const { colors } = useTheme();
  const session = useMobileSessionSnapshot();
  const [codeInput, setCodeInput] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<WithdrawFeeCouponLookupResponse | null>(
    null,
  );

  const handleCheck = async () => {
    const code = codeInput.trim().toUpperCase();
    if (!code) {
      setError(tc("Enter a coupon code."));
      return;
    }
    if (pending) return;
    setPending(true);
    setError(null);
    setResult(null);
    try {
      const env = getMobileEnv();
      if (env.accountDataSource !== "backend") {
        setResult({
          code,
          discount_mode: "waive",
          end_at: new Date().toISOString(),
          id: "fixture",
          name: code,
          remaining_uses: 12,
          start_at: new Date().toISOString(),
          usage_per_user: 12,
        });
        playHaptic("saveLanded");
        return;
      }
      const sessionStore = await getSharedSessionStore();
      const requestIdentity = resolveMobileSessionIdentity(session);
      const activeSession = await sessionStore?.getSession();
      if (
        !sessionStore ||
        !requestIdentity ||
        !mobileSessionMatchesIdentity(activeSession, requestIdentity)
      ) {
        throw new Error("No authenticated mobile session is available.");
      }
      const client = await getSharedMobileApiClient(env.apiUrl);
      if (!client) {
        throw new Error("No mobile session store is available.");
      }
      const lookup = await createWithdrawApi(
        client,
        requestIdentity,
      ).lookupCoupon(code);
      if (
        !mobileSessionMatchesIdentity(
          await sessionStore.getSession(),
          requestIdentity,
        )
      ) {
        throw new Error("The signed-in account changed before coupon lookup.");
      }
      setCodeInput(lookup.code);
      setResult(lookup);
      playHaptic("saveLanded");
    } catch (caught) {
      setResult(null);
      setError(tc(couponLookupErrorMessage(caught)));
      playHaptic("saveFailed");
    } finally {
      setPending(false);
    }
  };

  return (
    <ProfileSubPageFrame
      activeRouteId="wallet"
      keyboardAware
      onBackPress={() => {
        router.replace("/wallet");
      }}
      title={tc(WALLET_COUPONS_TITLE)}
    >
      <View style={styles.card}>
        <Text style={styles.helper}>{tc(WALLET_COUPONS_HELPER)}</Text>
        <View style={styles.inputRow}>
          <CouponIcon color={colors.muted} size={19} />
          <TextInput
            accessibilityLabel={tc("Coupon code")}
            autoCapitalize="characters"
            autoCorrect={false}
            editable={!pending}
            onChangeText={(value) => {
              setCodeInput(value);
              if (error) setError(null);
              if (result) setResult(null);
            }}
            placeholder={tc("Enter coupon code")}
            placeholderTextColor={colors.placeholder}
            style={styles.input}
            testID="wallet-coupon-input"
            value={codeInput}
          />
        </View>
        <MotionPressable
          accessibilityLabel={tc(WALLET_COUPONS_CHECK)}
          accessibilityRole="button"
          accessibilityState={{ busy: pending, disabled: pending }}
          onPress={() => {
            void handleCheck();
          }}
          pressScale={0.98}
          style={styles.primaryButton}
          testID="wallet-coupon-check"
        >
          <Text style={styles.primaryButtonText}>
            {tc(WALLET_COUPONS_CHECK)}
          </Text>
        </MotionPressable>
        {error ? (
          <Text accessibilityRole="alert" style={styles.error}>
            {error}
          </Text>
        ) : null}
        {result ? (
          <View style={styles.result} testID="wallet-coupon-result">
            <Text style={styles.resultName}>{result.name}</Text>
            <Text style={styles.resultCode}>{result.code}</Text>
            <Text style={styles.resultValid}>{tc(WALLET_COUPONS_VALID)}</Text>
            <Text style={styles.resultUses}>
              {remainingUsesCopy(result, tc)}
            </Text>
            <MotionPressable
              accessibilityLabel={tc(WALLET_COUPONS_USE_ON_WITHDRAW)}
              accessibilityRole="button"
              onPress={() => {
                router.push(
                  `/withdraw?coupon=${encodeURIComponent(result.code)}`,
                );
              }}
              pressScale={0.98}
              style={styles.secondaryButton}
              testID="wallet-coupon-use-on-withdraw"
            >
              <Text style={styles.secondaryButtonText}>
                {tc(WALLET_COUPONS_USE_ON_WITHDRAW)}
              </Text>
            </MotionPressable>
          </View>
        ) : null}
      </View>
    </ProfileSubPageFrame>
  );
}

function createWalletCouponsStyles(colors: ThemeColors) {
  return StyleSheet.create({
    card: {
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderRadius: radii.lg,
      borderWidth: 1,
      gap: spacing.md,
      padding: spacing.lg,
    },
    helper: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 15,
      lineHeight: 20,
    },
    inputRow: {
      alignItems: "center",
      backgroundColor: colors.fieldMuted,
      borderColor: colors.controlLine,
      borderRadius: 16,
      borderWidth: 1.5,
      flexDirection: "row",
      gap: spacing.sm,
      minHeight: 44,
      paddingHorizontal: 16,
    },
    input: {
      color: colors.ink,
      flex: 1,
      fontFamily: typography.family,
      fontSize: 17,
      // GuideSearch's shape: Thai in the system font needs a line height of its
      // own, and the row owns the height. With vertical padding instead, iOS
      // drew the placeholder from mid-row and cut its lower vowels off.
      lineHeight: 22,
      minWidth: 0,
      paddingVertical: 0,
    },
    primaryButton: {
      alignItems: "center",
      backgroundColor: colors.primary,
      borderRadius: radii.md,
      justifyContent: "center",
      minHeight: 48,
    },
    primaryButtonText: {
      color: colors.onPrimary,
      fontFamily: typography.family,
      fontSize: 17,
      fontWeight: "700",
    },
    secondaryButton: {
      alignItems: "center",
      backgroundColor: colors.primarySoft,
      borderColor: pickThemed(
        colors,
        "rgba(0, 170, 128, 0.18)",
        colors.borderStrong,
      ),
      borderRadius: radii.md,
      borderWidth: 1,
      justifyContent: "center",
      minHeight: 48,
    },
    secondaryButtonText: {
      color: colors.primaryDark,
      fontFamily: typography.family,
      fontSize: 17,
      fontWeight: "700",
    },
    error: {
      color: colors.danger,
      fontFamily: typography.family,
      fontSize: 15,
      lineHeight: 20,
    },
    result: {
      gap: spacing.sm,
    },
    resultName: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 17,
      fontWeight: "700",
    },
    resultCode: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 15,
      letterSpacing: 0.4,
    },
    resultValid: {
      color: colors.primaryDark,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: "600",
    },
    resultUses: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 17,
    },
  });
}
