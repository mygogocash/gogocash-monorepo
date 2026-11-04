import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "expo-router";
import Svg, { Defs, LinearGradient, Path, Stop } from "react-native-svg";
import {
  LockKeyhole as LockKeyholeIcon,
} from "@mobile/theme/icons";
import { Text } from "@mobile/theme/AppText";
import { useMemo, useRef, useState, type ReactNode } from "react";
import { Pressable, StyleSheet, useWindowDimensions, View } from "react-native";

import { planAgeVerificationSubmit } from "@mobile/account/ageVerification";
import { persistVerifiedBirthdate } from "@mobile/account/ageVerificationResource";
import { invalidateCustomerProfileQueries } from "@mobile/account/invalidateCustomerProfileQueries";
import { useStoredAgeVerification } from "@mobile/account/useStoredAgeVerification";
import { ProfileSubPageFrame } from "@mobile/components/ProfileSubPageFrame";
import { BirthDateField } from "@mobile/components/BirthDateField";
import { resolveMobileSessionIdentity } from "@mobile/auth/session";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { getMobileEnv } from "@mobile/config/env";
import { isDesignMixOn } from "@mobile/design/designMix";
import { mobileShellLayout } from "@mobile/design/webDesignParity";
import { useCopy } from "@mobile/i18n/useCopy";
import { playHaptic } from "@mobile/lib/hapticMoment";
import { pickThemed, type ThemeColors } from "@mobile/theme/colorPalettes";
import {
  premiumOutlineButtonStyle,
  premiumOutlineButtonTextStyle,
} from "@mobile/theme/premiumPanelCard";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { radii, spacing, typography } from "@mobile/theme/tokens";
import { AgeGuide } from "@mobile/screens/guide/age/AgeGuide";
import { goBackOr } from "@mobile/navigation/goBackOr";

/* The profile menu label for this route — see profile-menu-headline-parity. */
const pdpaAgeVerifyTitle = "Age Verification";
const pdpaAgeVerifyBody =
  "To meet PDPA requirements and unlock the full service, enter your birth date below. You must be at least 20 years old to continue.";
const pdpaAgeVerifyPlaceholder = "Birth date";
const pdpaAgeVerifySubmit = "Verify";
const pdpaAgeVerifyHint =
  "Use your real birth date. Access is available only for users who are at least 20 years old.";
const pdpaAgeVerifySuccess = "Verification complete";
/** Founder call 2026-08-14: the mark names the law it satisfies. */
const pdpaAgeVerifyProtectedTag = "PDPA protected";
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

/**
 * Module constant because react-native-svg resolves `url(#id)` against a DOCUMENT-wide
 * table: two mounts of the same literal collide, and the second paints with the first
 * one's stops.
 */
const AGE_SHIELD_GRADIENT_ID = "ageVerificationShieldGradient";

/**
 * The security mark (founder call 2026-08-14, option 3 of three shown in preview).
 *
 * A shield SILHOUETTE rather than an icon inside a rounded square — the square read as
 * decorative header chrome and would have looked at home on any page in the app. The
 * keyhole sits over the shape rather than being composed into the path, so it stays a real
 * icon the theme can recolour.
 */
function AgeVerificationSecurityMark({
  children,
}: {
  /**
   * Rendered UNDER the PDPA tag, in the mark's second column. The verified confirmation
   * lives here (founder call 2026-08-14) so the badge and the words it vouches for read
   * as one block instead of two stacked rows.
   */
  children?: ReactNode;
}) {
  const styles = useThemedStyles(createAgeVerificationScreenStyles);
  const { colors } = useTheme();
  const tc = useCopy();

  return (
    <View style={styles.securityMark}>
      <View style={styles.securityShield}>
        <Svg height={64} viewBox="0 0 24 24" width={64}>
          <Defs>
            <LinearGradient id={AGE_SHIELD_GRADIENT_ID} x1="0" x2="1" y1="0" y2="1">
              <Stop
                offset="0"
                stopColor={pickThemed(colors, "#7BE3C0", colors.accent)}
              />
              <Stop offset="1" stopColor={colors.primaryDark} />
            </LinearGradient>
          </Defs>
          <Path
            d="M12 2l8 3v6c0 5-3.5 9-8 11-4.5-2-8-6-8-11V5l8-3z"
            fill={`url(#${AGE_SHIELD_GRADIENT_ID})`}
          />
        </Svg>
        <View style={styles.securityGlyph}>
          <LockKeyholeIcon
            color={colors.white}
            size={24}
            strokeWidth={typography.iconStrokeWidth}
          />
        </View>
      </View>
      <View style={styles.securityColumn}>
        <View style={styles.securityTag}>
          <Text style={styles.securityTagText}>{tc(pdpaAgeVerifyProtectedTag)}</Text>
        </View>
        {children}
      </View>
    </View>
  );
}

export function CustomerAgeVerificationScreen() {
  const styles = useThemedStyles(createAgeVerificationScreenStyles);
  const tc = useCopy();
  const env = useMemo(() => getMobileEnv(), []);
  const queryClient = useQueryClient();
  const router = useRouter();
  const { width } = useWindowDimensions();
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
    playHaptic("saveLanded");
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
      playHaptic("saveFailed");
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

    // Both refusals are decided on the device before anything is sent: the
    // message says why, and the haptic language keeps them silent.
    if (plan.kind === "incomplete") {
      setStatus("error");
      setMessage(pdpaAgeVerifyIncompleteCode);
      return;
    }

    if (plan.kind === "under-age") {
      setStatus("error");
      setMessage(pdpaAgeVerifyUnder20);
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

  // Local design mix: the age check, design B (owner, 2026-10-09) — the same rule and save.
  if (width < mobileShellLayout.desktopBreakpoint && isDesignMixOn("guideAge")) {
    return (
      <AgeGuide
        busy={status === "saving"}
        disabled={!formReady}
        isError={isErrorTone}
        message={resolvedMessage}
        onBack={() => goBackOr(router, "/profile")}
        onChange={setBirthDate}
        onVerify={submit}
        value={birthDate}
        verifiedDate={isVerified && fieldValue ? fieldValue : null}
      />
    );
  }

  return (
    /*
     * The shared Profile sub-page layout — see ProfileSubPageFrame. It supplies the back
     * bar, the sheet and the edge-to-edge shell this page used to hand-roll, along with
     * the locked 24/16 rhythm.
     *
     * `keyboardAware` replaces the KeyboardAwareScreen the page wrapped itself in: the
     * frame mounts the same component, so the birth-date field keeps its keyboard-
     * occlusion fix. Layout no-op on web.
     */
    <ProfileSubPageFrame keyboardAware title={tc(pdpaAgeVerifyTitle)}>
      <View accessibilityLabel={tc(pdpaAgeVerifyTitle)} style={styles.card}>
        {/* Founder call 2026-08-14: the shield sits UNDER the description. These are plain
            siblings in one column, so their ORDER is the whole layout — nothing else puts
            them where they are. */}
        <View style={styles.copy}>
          <Text style={styles.title}>{tc(pdpaAgeVerifyTitle)}</Text>
          <Text style={styles.body}>{tc(pdpaAgeVerifyBody)}</Text>
        </View>
        {/* #1425 — once verified this is a fact, not a task. It used to keep rendering the
            whole form: a disabled birth-date input and a disabled button relabelled
            "Verification complete", which reads as an action you failed to complete rather
            than one already done.

            2026-08-14: the confirmation moved INTO the security mark's second column, under
            the PDPA tag. The green tick went with the move — the shield badge directly above
            the words already says "verified", so the tick was saying it a second time. */}
        <AgeVerificationSecurityMark>
          {isVerified ? (
            <View accessibilityRole="summary" style={styles.verifiedCopy}>
              <Text style={styles.verifiedTitle}>{tc(pdpaAgeVerifySuccess)}</Text>
              {fieldValue ? (
                <Text style={styles.storedBirthdate}>
                  {`${tc(pdpaAgeVerifyStoredBirthdateLabel)}: ${fieldValue}`}
                </Text>
              ) : null}
            </View>
          ) : null}
        </AgeVerificationSecurityMark>
            {isVerified ? null : (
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
    </ProfileSubPageFrame>
  );
}

function createAgeVerificationScreenStyles(colors: ThemeColors) {
  return StyleSheet.create({
  /**
   * Inner rhythm only. The padding moved out on 2026-08-14: the frame's sheet already
   * gutters 16, and a second 24 inside it made this page's content sit further from the
   * edge than its six siblings.
   */
  card: {
    gap: spacing.md,
  },
  /**
   * The security mark (founder call 2026-08-14). Replaces `iconFrame`, a 52pt mint
   * rounded square that read as decorative header chrome rather than a security signal.
   */
  securityMark: {
    // Top-aligned, not centred: column two grows once the confirmation is in it, and a
    // centred shield would drift down the page as the copy got taller.
    alignItems: "flex-start",
    flexDirection: "row",
    gap: spacing.sm,
  },
  securityShield: {
    alignItems: "center",
    height: 64,
    justifyContent: "center",
    width: 64,
  },
  /** Column two: the PDPA tag, and the confirmation beneath it once verified. */
  securityColumn: {
    flexShrink: 1,
    gap: spacing.sm,
    minWidth: 0,
  },
  /** Over the silhouette, not composed into it — the glyph stays themeable. */
  securityGlyph: {
    position: "absolute",
  },
  securityTag: {
    backgroundColor: pickThemed(colors, "#E4FBF4", colors.primarySoft),
    borderRadius: radii.chip,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  securityTagText: {
    color: colors.primaryDark,
    fontFamily: typography.family,
    fontSize: 13,
    fontWeight: "700",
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
    borderColor: colors.controlLine,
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
  verifiedCopy: {
    flex: 1,
    gap: 2,
  },
  verifiedTitle: {
    color: colors.ink,
    fontFamily: typography.family,
    fontSize: 17,
    fontWeight: "600",
    lineHeight: 20,
  },
  /**
   * Founder call 2026-08-14: regular weight, in the system gray.
   *
   * `colors.muted` is what every other piece of secondary text on this page uses,
   * including the description above it — so the stored date now reads as supporting
   * detail under "Verification complete" rather than competing with it in bold ink.
   */
  storedBirthdate: {
    color: colors.muted,
    fontFamily: typography.family,
    fontSize: typography.caption,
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
  /**
   * Regular weight (founder call 2026-08-14) — the colour already carries the tone.
   *
   * `hintError` deliberately keeps its bold: a failure has to interrupt, a confirmation
   * does not.
   */
  hintSuccess: {
    color: colors.primaryDark,
  },
});
}
