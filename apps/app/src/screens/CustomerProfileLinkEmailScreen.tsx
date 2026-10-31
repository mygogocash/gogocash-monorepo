import { useRouter } from "expo-router";
import { useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";

import {
  EmailLinkError,
  linkEmailPassword,
  requestEmailOtp,
  verifyEmailOtp,
} from "@mobile/auth/emailLink";
import {
  emailAuthErrorCopy,
  toEmailAuthErrorKind,
} from "@mobile/auth/emailAuthErrorKind";
import {
  registerWithEmail,
  signInWithEmail,
} from "@mobile/auth/emailPasswordAuth";
import { getSharedSessionStore } from "@mobile/auth/sharedSessionStore";
import {
  mobileSessionMatchesIdentity,
  resolveMobileSessionIdentity,
} from "@mobile/auth/session";
import { hasUsableMobileSessionToken } from "@mobile/auth/sessionValidity";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { ProfileSubPageFrame } from "@mobile/components/ProfileSubPageFrame";
import { getMobileEnv } from "@mobile/config/env";
import { useCopy } from "@mobile/i18n/useCopy";
import { useDeadlineCountdown } from "@mobile/auth/useDeadlineCountdown";
import { playHaptic } from "@mobile/lib/hapticMoment";
import { pickThemed, type ThemeColors } from "@mobile/theme/colorPalettes";
import { Text, TextInput } from "@mobile/theme/AppText";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { radii, spacing, typography } from "@mobile/theme/tokens";
import { useSecureWindow } from "../../modules/secure-window/useSecureWindow";
import { useAddSignInStepUp } from "@mobile/screens/guide/profileInfo/useAddSignInStepUp";

const MIN_PASSWORD_LENGTH = 6;

export const lineMiniAppLinkEmailTitle = "Link email and create a password";
export const lineMiniAppLinkEmailBody =
  "Verify an email you own, then create a password. You will sign in on the GoGoCash app with that email. This keeps your current LINE account and cashback.";
export const lineMiniAppLinkEmailSendCode = "Send code";
export const lineMiniAppLinkEmailVerify = "Verify and create password";

/**
 * Mirrors EMAIL_OTP_RESEND_COOLDOWN_MS on the server. Used only when the server
 * does not name its own remaining seconds, so the two can never disagree by
 * more than one send.
 */
const OTP_RESEND_COOLDOWN_SECONDS = 60;
export const lineMiniAppLinkEmailExistingHint =
  "This account already has an email. Verify it again here to create a password, or use Forgot password on the app login screen.";

export function CustomerProfileLinkEmailScreen() {
  // One-time code entry: Android window protection (obscured touches,
  // overlays) while this route is focused.
  useSecureWindow();
  const styles = useThemedStyles(createLinkEmailStyles);
  const tc = useCopy();
  const router = useRouter();
  const session = useMobileSessionSnapshot();
  const ownerIdentity = resolveMobileSessionIdentity(session);
  const sessionEmail =
    typeof session?.email === "string" ? session.email.trim() : "";
  const [email, setEmail] = useState(sessionEmail);
  const [otp, setOtp] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [codeSent, setCodeSent] = useState(false);
  /**
   * When another code may be sent. The server enforces this too; the screen
   * mirrors it so the wait is visible rather than arriving as a refusal after
   * the member has already tapped.
   */
  const [resendUnlocksAt, setResendUnlocksAt] = useState<number | null>(null);
  const resendSecondsRemaining = useDeadlineCountdown(resendUnlocksAt);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const stepUp = useAddSignInStepUp();

  const normalizedEmail = email.trim().toLowerCase();

  const handleSendCode = async () => {
    if (!normalizedEmail.includes("@") || pending || resendSecondsRemaining > 0) {
      return;
    }
    setError(null);
    setPending(true);
    try {
      await requestEmailOtp({
        apiUrl: getMobileEnv().apiUrl,
        email: normalizedEmail,
      });
      setCodeSent(true);
      setResendUnlocksAt(Date.now() + OTP_RESEND_COOLDOWN_SECONDS * 1000);
      playHaptic("saveLanded");
    } catch (thrown) {
      // A cooldown is not a failure. Saying "could not send" when the truth is
      // "you already have one, wait a moment" names no way forward for the
      // member whose first code went to spam — which is the whole reason they
      // are tapping this button again.
      if (
        thrown instanceof EmailLinkError &&
        thrown.code === "EMAIL_OTP_COOLDOWN"
      ) {
        setCodeSent(true);
        setResendUnlocksAt(
          Date.now() +
            (thrown.retryAfterSeconds ?? OTP_RESEND_COOLDOWN_SECONDS) * 1000,
        );
        setError(null);
      } else {
        setError(tc("Could not send the email code. Please try again."));
        playHaptic("saveFailed");
      }
    } finally {
      setPending(false);
    }
  };

  const handleSubmit = async () => {
    if (pending) {
      return;
    }
    if (otp.trim().length !== 6) {
      setError(tc("Enter the 6-digit code from your email."));
      return;
    }
    if (password.length < MIN_PASSWORD_LENGTH) {
      setError(tc("Use at least 6 characters for your password."));
      return;
    }
    if (password !== confirmPassword) {
      setError(tc("The passwords do not match."));
      return;
    }
    if (!ownerIdentity) {
      setError(tc("Sign in on LINE first, then link this email."));
      return;
    }
    setError(null);
    setPending(true);
    try {
      const env = getMobileEnv();
      const store = await getSharedSessionStore();
      const current = await store?.getSession();
      if (
        !store ||
        !current ||
        !mobileSessionMatchesIdentity(current, ownerIdentity) ||
        !hasUsableMobileSessionToken(current, env.accountDataSource)
      ) {
        throw new EmailLinkError("SESSION_REAUTH_REQUIRED");
      }
      const { tempToken } = await verifyEmailOtp({
        apiUrl: env.apiUrl,
        email: normalizedEmail,
        otp: otp.trim(),
      });
      let idToken: string;
      try {
        ({ idToken } = await registerWithEmail(normalizedEmail, password));
      } catch (createError) {
        if (toEmailAuthErrorKind(createError) !== "email-in-use") {
          throw createError;
        }
        ({ idToken } = await signInWithEmail(normalizedEmail, password));
      }
      // #4417: while a server switch is on, the link may ask "confirm it's
      // you" first. Step 1 runs in the sheet, then the same email token and
      // password login go again with the proof. Twice at most; the proof
      // lives only in this call.
      let linked: { email?: string } | null = null;
      let reauthProof: string | undefined;
      for (let round = 0; linked === null; round += 1) {
        const stillCurrent = await store.getSession();
        if (
          !stillCurrent ||
          !mobileSessionMatchesIdentity(stillCurrent, ownerIdentity) ||
          !hasUsableMobileSessionToken(stillCurrent, env.accountDataSource)
        ) {
          throw new EmailLinkError("SESSION_REAUTH_REQUIRED");
        }
        try {
          linked = await linkEmailPassword({
            apiUrl: env.apiUrl,
            backendAccessToken: String(stillCurrent.access_token),
            firebaseIdToken: idToken,
            tempToken,
            ...(reauthProof ? { reauthProof } : {}),
          });
        } catch (linkError) {
          if (
            !(linkError instanceof EmailLinkError) ||
            (linkError.code !== "ADD_SIGN_IN_PROOF_REQUIRED" &&
              linkError.code !== "SUPPORT_REQUIRED") ||
            round >= 2
          ) {
            throw linkError;
          }
          const proof = await stepUp.requestProof({
            again: reauthProof !== undefined,
            purpose: "email_password_link",
            support: linkError.code === "SUPPORT_REQUIRED",
          });
          // Closed: nothing was linked, and the form keeps what was typed.
          if (!proof) return;
          reauthProof = proof;
        }
      }
      if (!linked) throw new EmailLinkError("EMAIL_LINK_FAILED");
      const after = await store.getSession();
      const accessToken = resolveMobileSessionIdentity(after)?.accessToken;
      if (!accessToken || !store.updateSessionIfAccessTokenMatches) {
        throw new EmailLinkError("SESSION_REAUTH_REQUIRED");
      }
      const updated = await store.updateSessionIfAccessTokenMatches(
        accessToken,
        {
          email: linked.email || normalizedEmail,
          has_email_password: true,
        },
      );
      if (!updated) {
        throw new EmailLinkError("SESSION_REAUTH_REQUIRED");
      }
      playHaptic("saveLanded");
      router.replace("/");
    } catch (caught) {
      playHaptic("saveFailed");
      if (caught instanceof EmailLinkError) {
        setError(tc(caught.message));
        return;
      }
      const kind = toEmailAuthErrorKind(caught);
      if (kind !== "generic") {
        setError(tc(emailAuthErrorCopy[kind]));
        return;
      }
      setError(
        tc(
          "Could not link this email. Try a different email, or link a phone number instead.",
        ),
      );
    } finally {
      setPending(false);
    }
  };

  return (
    <ProfileSubPageFrame keyboardAware title={tc(lineMiniAppLinkEmailTitle)}>
      <View style={styles.stack}>
        <Text style={styles.body}>{tc(lineMiniAppLinkEmailBody)}</Text>
        {sessionEmail.includes("@") ? (
          <Text style={styles.body}>
            {tc(lineMiniAppLinkEmailExistingHint)}
          </Text>
        ) : null}
        <TextInput
          accessibilityLabel={tc("Email")}
          autoCapitalize="none"
          autoComplete="email"
          keyboardType="email-address"
          onChangeText={setEmail}
          placeholder={tc("Email")}
          style={styles.input}
          value={email}
        />
        <Pressable
          accessibilityRole="button"
          disabled={pending || resendSecondsRemaining > 0}
          onPress={() => {
            void handleSendCode();
          }}
          style={styles.secondaryButton}
        >
          <Text style={styles.secondaryButtonText}>
            {resendSecondsRemaining > 0
              ? tc("Send again in {seconds}s", {
                  seconds: resendSecondsRemaining,
                })
              : codeSent
                ? tc("Send the code again")
                : tc(lineMiniAppLinkEmailSendCode)}
          </Text>
        </Pressable>
        {codeSent ? (
          <Text style={styles.body}>
            {tc(
              "No code yet? Check your spam folder, then send it again — the newest code is the one that works.",
            )}
          </Text>
        ) : null}
        {codeSent ? (
          <>
            <TextInput
              accessibilityLabel={tc("Verification code")}
              autoComplete="one-time-code"
              keyboardType="number-pad"
              maxLength={6}
              onChangeText={setOtp}
              placeholder={tc("Verification code")}
              style={styles.input}
              textContentType="oneTimeCode"
              value={otp}
            />
            <TextInput
              accessibilityLabel={tc("New password")}
              onChangeText={setPassword}
              placeholder={tc("New password")}
              secureTextEntry
              style={styles.input}
              value={password}
            />
            <TextInput
              accessibilityLabel={tc("Confirm password")}
              onChangeText={setConfirmPassword}
              placeholder={tc("Confirm password")}
              secureTextEntry
              style={styles.input}
              value={confirmPassword}
            />
            <Pressable
              accessibilityRole="button"
              disabled={pending}
              onPress={() => {
                void handleSubmit();
              }}
              style={styles.primaryButton}
            >
              <Text style={styles.primaryButtonText}>
                {tc(lineMiniAppLinkEmailVerify)}
              </Text>
            </Pressable>
          </>
        ) : null}
        {error ? <Text style={styles.error}>{error}</Text> : null}
      </View>
      {stepUp.sheet}
    </ProfileSubPageFrame>
  );
}

function createLinkEmailStyles(colors: ThemeColors) {
  return StyleSheet.create({
    stack: {
      gap: spacing.sm,
      paddingBottom: spacing.lg,
    },
    body: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: "500",
      lineHeight: 20,
    },
    input: {
      backgroundColor: pickThemed(colors, "#FFFFFF", "#1C1C1E"),
      borderColor: colors.controlLine,
      borderRadius: radii.md,
      borderWidth: 1,
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 17,
      minHeight: 48,
      paddingHorizontal: spacing.md,
    },
    primaryButton: {
      alignItems: "center",
      backgroundColor: colors.primary,
      borderRadius: radii.chip,
      justifyContent: "center",
      minHeight: 48,
    },
    primaryButtonText: {
      color: colors.onPrimary,
      fontFamily: typography.family,
      fontSize: 17,
      fontWeight: "600",
    },
    secondaryButton: {
      alignItems: "center",
      borderColor: colors.primary,
      borderRadius: radii.chip,
      borderWidth: 1,
      justifyContent: "center",
      minHeight: 48,
    },
    secondaryButtonText: {
      color: colors.primary,
      fontFamily: typography.family,
      fontSize: 17,
      fontWeight: "600",
    },
    error: {
      color: colors.danger,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: "500",
      lineHeight: 18,
    },
  });
}
