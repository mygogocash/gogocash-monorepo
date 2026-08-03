import { Link } from "expo-router";
import { useQueryClient } from "@tanstack/react-query";
import {
  ChevronLeft as ChevronLeftIcon,
  Check as CheckIcon,
  ShieldCheck as ShieldCheckIcon,
} from "@mobile/theme/icons";
import { useMemo, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";

import { planAgeVerificationSubmit } from "@mobile/account/ageVerification";
import { persistVerifiedBirthdate } from "@mobile/account/ageVerificationResource";
import { invalidateCustomerProfileQueries } from "@mobile/account/invalidateCustomerProfileQueries";
import { useStoredAgeVerification } from "@mobile/account/useStoredAgeVerification";
import { AccountPageShell } from "@mobile/components/AccountPageShell";
import { BirthDateField } from "@mobile/components/BirthDateField";
import { resolveMobileSessionIdentity } from "@mobile/auth/session";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { KeyboardAwareScreen } from "@mobile/components/KeyboardAwareScreen";
import { getMobileEnv } from "@mobile/config/env";
import { useCopy } from "@mobile/i18n/useCopy";
import { haptics } from "@mobile/lib/haptics";
import { mobileShellLayout } from "@mobile/design/webDesignParity";
import { pickThemed, type ThemeColors } from "@mobile/theme/colorPalettes";
import {
  premiumOutlineButtonStyle,
  premiumOutlineButtonTextStyle,
} from "@mobile/theme/premiumPanelCard";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { radii, shadows, spacing, typography } from "@mobile/theme/tokens";

const pdpaAgeVerifyTitle = "Age verification";
const pdpaAgeVerifyBody =
  "To meet PDPA requirements and unlock the full service, enter your birth date below. You must be at least 20 years old to continue.";
const pdpaAgeVerifyPlaceholder = "Birth date";
const pdpaAgeVerifySubmit = "Verify";
const pdpaAgeVerifyHint =
  "Use your real birth date. Access is available only for users who are at least 20 years old.";
const pdpaAgeVerifySuccess = "Verification complete";
const pdpaAgeVerifyIncompleteCode = "Please enter your birth date, then tap Verify.";
const pdpaAgeVerifyUnder20 = "You must be at least 20 years old to continue.";
const pdpaAgeVerifyChecking = "Checking your age verification…";
const pdpaAgeVerifyAlreadyVerified = "Your age is already verified. You will not be asked again.";
const pdpaAgeVerifySaving = "Saving your verification…";
const pdpaAgeVerifySaveFailed = "We could not save your verification. Please try again.";
const pdpaAgeVerifyStoredBirthdateLabel = "Verified birth date";

// The gate itself lives in @mobile/account/ageVerification (pure, `now`-injectable, unit-tested);
// re-exported here because it shipped from this module and callers/tests import it from here.
export { isOver20 } from "@mobile/account/ageVerification";

/** Local submit state; the persisted answer is separate and always outranks it for display. */
type AgeVerificationLocalStatus = "error" | "idle" | "saving" | "success";

function resolveAgeVerificationMessage({
  hasStoredVerification,
  isLoading,
  localMessage,
  status,
}: {
  hasStoredVerification: boolean;
  isLoading: boolean;
  localMessage: string | null;
  status: AgeVerificationLocalStatus;
}): string {
  if (hasStoredVerification && status !== "success") {
    return pdpaAgeVerifyAlreadyVerified;
  }

  if (localMessage !== null) {
    return localMessage;
  }

  return isLoading ? pdpaAgeVerifyChecking : pdpaAgeVerifyHint;
}

export function CustomerAgeVerificationScreen() {
  const styles = useThemedStyles(createAgeVerificationScreenStyles);
  const { colors } = useTheme();
  const tc = useCopy();
  const { width } = useWindowDimensions();
  const isDesktop = width >= mobileShellLayout.desktopBreakpoint;
  const env = useMemo(() => getMobileEnv(), []);
  const queryClient = useQueryClient();
  const sessionSnapshot = useMobileSessionSnapshot();
  const snapshotIdentity = resolveMobileSessionIdentity(sessionSnapshot);
  const formOwnerRef = useRef(snapshotIdentity);
  if (!formOwnerRef.current && snapshotIdentity) {
    formOwnerRef.current = snapshotIdentity;
  }
  const formReady =
    env.accountDataSource !== "backend" || Boolean(formOwnerRef.current);
  // Persisted answer (the user doc's `birthdate`, read back from GET /user/profile). A verified user
  // must never be asked again; a failed/absent read resolves to null, so we ask rather than assume.
  const storedVerification = useStoredAgeVerification();
  const [birthDate, setBirthDate] = useState("");
  // null = "no local outcome yet", so the hint stays derived from the persisted state while it loads.
  const [message, setMessage] = useState<string | null>(null);
  const [status, setStatus] = useState<AgeVerificationLocalStatus>("idle");
  // Swap the resting border for a brand-green focus ring (and suppress the orange OS-accent UA
  // outline). One flag suffices: this screen has a single editable input.
  const [isInputFocused, setInputFocused] = useState(false);

  const storedBirthdate = storedVerification.verifiedBirthdate;
  const isVerified = storedBirthdate !== null || status === "success";
  // A stored verification wins over the empty field so returning users see their own date.
  const fieldValue = storedBirthdate ?? birthDate;
  const resolvedMessage = resolveAgeVerificationMessage({
    hasStoredVerification: storedBirthdate !== null,
    isLoading: storedVerification.isLoading,
    localMessage: message,
    status,
  });
  const isSuccessTone = isVerified;
  // A stored verification outranks a stale local error (e.g. a failed save whose refetch later
  // proved the write did land), so the tone can never contradict the button.
  const isErrorTone = status === "error" && !isVerified;

  const markVerifiedLocally = () => {
    setStatus("success");
    setMessage(pdpaAgeVerifySuccess);
    void haptics.success();
  };

  const persistVerification = async (isoBirthdate: string) => {
    try {
      const formOwner = formOwnerRef.current;
      if (!formOwner) {
        throw new Error("The signed-in account changed.");
      }
      await persistVerifiedBirthdate(env.apiUrl, isoBirthdate, formOwner);
    } catch {
      // Never leave the user staring at a dead button, and never claim a save that did not happen.
      setStatus("error");
      setMessage(pdpaAgeVerifySaveFailed);
      void haptics.error();
      return;
    }

    markVerifiedLocally();
    // Drop the cached profile doc so a return visit inside the stale window reads the stored value.
    void invalidateCustomerProfileQueries(queryClient);
  };

  const submit = () => {
    if (isVerified || status === "saving") {
      return;
    }

    const plan = planAgeVerificationSubmit({
      accountDataSource: env.accountDataSource,
      apiUrl: env.apiUrl,
      birthDate,
    });

    if (plan.kind === "incomplete") {
      setStatus("error");
      setMessage(pdpaAgeVerifyIncompleteCode);
      void haptics.error();
      return;
    }

    if (plan.kind === "under-age") {
      setStatus("error");
      setMessage(pdpaAgeVerifyUnder20);
      void haptics.error();
      return;
    }

    if (plan.kind === "verify-locally") {
      // Fixtures/demo builds have no authenticated backend to persist to — verify without a write
      // rather than failing the user on a call that cannot succeed.
      markVerifiedLocally();
      return;
    }

    setStatus("saving");
    setMessage(pdpaAgeVerifySaving);
    void persistVerification(plan.storedBirthdate);
  };

  return (
    <AccountPageShell activeRouteId="profile" showTitle={false} title={tc(pdpaAgeVerifyTitle)}>
      <KeyboardAwareScreen>
        <View style={styles.surface}>
          {/* Mobile-only back link — on desktop the persistent sidebar handles navigation
              (web parity: the SubPage topbar is md:hidden). */}
          {isDesktop ? null : (
            <Link asChild href="/profile">
              <Pressable accessibilityRole="link" style={styles.topBar}>
                <ChevronLeftIcon
                  color={colors.accent}
                  size={26}
                  strokeWidth={typography.iconStrokeWidth}
                />
                <Text style={styles.topBarTitle}>{tc(pdpaAgeVerifyTitle)}</Text>
              </Pressable>
            </Link>
          )}

          <View accessibilityLabel={tc(pdpaAgeVerifyTitle)} style={styles.card}>
            <View style={styles.iconFrame}>
              <ShieldCheckIcon
                color={colors.white}
                size={28}
                strokeWidth={typography.iconStrokeWidth}
              />
            </View>
            <View style={styles.copy}>
              <Text style={styles.title}>{tc(pdpaAgeVerifyTitle)}</Text>
              <Text style={styles.body}>{tc(pdpaAgeVerifyBody)}</Text>
            </View>
            {/* #1425 — once verified this is a fact, not a task.
                It used to keep rendering the whole form: a disabled birth-date
                input and a disabled button relabelled "Verification complete",
                which reads as an action you failed to complete rather than one
                already done. Verified members now get a status row; the form is
                only built while there is still something to submit. Both strings
                are already keyed with Thai, so no new copy. */}
            {isVerified ? (
              <View accessibilityRole="summary" style={styles.verifiedStatus}>
                <CheckIcon
                  color={colors.primaryDark}
                  size={20}
                  strokeWidth={typography.iconStrokeWidth}
                />
                <View style={styles.verifiedCopy}>
                  <Text style={styles.verifiedTitle}>
                    {tc(pdpaAgeVerifySuccess)}
                  </Text>
                  {fieldValue ? (
                    <Text style={styles.storedBirthdate}>
                      {`${tc(pdpaAgeVerifyStoredBirthdateLabel)}: ${fieldValue}`}
                    </Text>
                  ) : null}
                </View>
              </View>
            ) : (
              <View style={styles.formRow}>
                <View style={styles.inputWrap}>
                  <Text style={styles.inputLabel}>{tc(pdpaAgeVerifyPlaceholder)}</Text>
                  <View style={[styles.input, isInputFocused ? styles.inputFocused : null]}>
                    <BirthDateField
                      accessibilityLabel={tc(pdpaAgeVerifyPlaceholder)}
                      editable={formReady}
                      onBlur={() => setInputFocused(false)}
                      onChange={setBirthDate}
                      onFocus={() => setInputFocused(true)}
                      value={fieldValue}
                    />
                  </View>
                </View>
                <Pressable
                  accessibilityRole="button"
                  disabled={status === "saving" || !formReady}
                  onPress={submit}
                  style={styles.submitButton}
                >
                  <Text style={styles.submitText}>
                    {tc(pdpaAgeVerifySubmit)}
                  </Text>
                </Pressable>
              </View>
            )}
            <Text
              accessibilityLiveRegion="polite"
              style={[
                styles.hint,
                isErrorTone ? styles.hintError : null,
                isSuccessTone ? styles.hintSuccess : null,
              ]}
            >
              {tc(resolvedMessage)}
            </Text>
          </View>
        </View>
      </KeyboardAwareScreen>
    </AccountPageShell>
  );
}

function createAgeVerificationScreenStyles(colors: ThemeColors) {
  return StyleSheet.create({
  surface: {
    backgroundColor: colors.card,
    borderColor: colors.border,
    borderRadius: radii.lg,
    borderWidth: 1,
    boxShadow: shadows.cardCss,
    marginTop: 18,
    overflow: "hidden",
  },
  topBar: {
    alignItems: "center",
    borderBottomColor: colors.border,
    borderBottomWidth: 1,
    flexDirection: "row",
    gap: spacing.md,
    minHeight: 66,
    paddingHorizontal: spacing.md,
  },
  topBarTitle: {
    color: colors.accent,
    fontFamily: typography.family,
    fontSize: 24,
    fontWeight: "700",
  },
  card: {
    gap: spacing.md,
    padding: spacing.lg,
  },
  iconFrame: {
    alignItems: "center",
    backgroundColor: colors.primary,
    borderRadius: 18,
    height: 52,
    justifyContent: "center",
    width: 52,
  },
  copy: {
    gap: spacing.sm,
  },
  title: {
    color: colors.ink,
    fontFamily: typography.family,
    fontSize: typography.title,
    fontWeight: "700",
  },
  body: {
    color: colors.muted,
    fontFamily: typography.family,
    fontSize: typography.body,
    lineHeight: 23,
  },
  formRow: {
    gap: spacing.md,
  },
  inputWrap: {
    gap: spacing.xs,
  },
  inputLabel: {
    color: colors.ink,
    fontFamily: typography.family,
    fontSize: typography.caption,
    fontWeight: "700",
    textTransform: "uppercase",
  },
  input: {
    alignItems: "center",
    flexDirection: "row",
    backgroundColor: pickThemed(colors, colors.fieldMuted, colors.field),
    borderColor: colors.border,
    borderRadius: radii.md,
    borderWidth: 1,
    color: colors.ink,
    fontFamily: typography.family,
    fontSize: typography.body,
    minHeight: 48,
    // Web: suppress the orange OS-accent UA focus outline; focus is conveyed by the green border.
    outlineColor: "transparent",
    outlineWidth: 0,
    paddingHorizontal: spacing.md,
  },
  inputFocused: {
    borderColor: colors.primary,
  },
  submitButton: premiumOutlineButtonStyle(colors),
  submitText: premiumOutlineButtonTextStyle(colors),
  // #1425 — the verified state reads as a status, not a disabled form control.
  verifiedStatus: {
    alignItems: "center",
    flexDirection: "row",
    gap: spacing.sm,
  },
  verifiedCopy: {
    flex: 1,
    gap: 2,
  },
  verifiedTitle: {
    color: colors.ink,
    fontFamily: typography.family,
    fontSize: 15,
    fontWeight: "600",
    lineHeight: 20,
  },
  storedBirthdate: {
    color: colors.ink,
    fontFamily: typography.family,
    fontSize: typography.caption,
    fontWeight: "700",
  },
  hint: {
    color: colors.muted,
    fontFamily: typography.family,
    fontSize: typography.caption,
    lineHeight: 18,
  },
  hintError: {
    color: colors.danger,
    fontWeight: "700",
  },
  hintSuccess: {
    color: colors.primaryDark,
    fontWeight: "700",
  },
});
}
