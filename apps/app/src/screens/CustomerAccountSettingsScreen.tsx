import {
  Bell as BellIcon,
  Download as DownloadIcon,
  Mail as MailIcon,
  Trash as TrashIcon,
} from "@mobile/theme/icons";
import { Text, TextInput } from "@mobile/theme/AppText";
import { Link } from "expo-router";
import { useEffect, useRef, useState } from "react";
import type { UserProfileResponse } from "@mobile/api/profileTypes";
import {
  AppState,
  Image,
  type ImageSourcePropType,
  Linking,
  Platform,
  Pressable,
  StyleSheet,
  Switch,
  useWindowDimensions,
  View,
} from "react-native";

import { ProfileSubPageFrame } from "@mobile/components/ProfileSubPageFrame";
import { PushPermissionPrimer } from "@mobile/components/PushPermissionPrimer";
import { ShortcutCardGroup } from "@mobile/components/ShortcutCardGroup";
import {
  isGoGoPassEnabled,
  isPushNotificationsEnabled,
} from "@mobile/config/featureFlags";
import { AppearanceSection } from "@mobile/components/AppearanceSection";
import { NavigationBarSection } from "@mobile/components/NavigationBarSection";
import { BiometricUnlockSection } from "@mobile/components/BiometricUnlockSection";
import { SignOutEverywhereSection } from "@mobile/components/SignOutEverywhereSection";
import { LanguageRegionSection } from "@mobile/components/LanguageRegionSection";
import { LineAppIcon } from "@mobile/components/LineAppIcon";
import { MotionPressable } from "@mobile/components/MotionPressable";
import { OsGrantChecklistSection } from "@mobile/components/OsGrantChecklistSection";
import { openAppSettings } from "@mobile/lib/openAppSettings";
import { getSharedMobileApiClient } from "@mobile/api/sharedClient";
import { parseGoGoPassSubscriptionStatus } from "@mobile/api/billingTypes";
import { maskEmailForDisplay } from "@mobile/auth/maskEmail";
import { getSharedSessionStore } from "@mobile/auth/sharedSessionStore";
import {
  mobileSessionMatchesIdentity,
  resolveMobileSessionFirebaseId,
  resolveMobileSessionIdentity,
} from "@mobile/auth/session";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { getMobileEnv } from "@mobile/config/env";
import { useCopy } from "@mobile/i18n/useCopy";
import { useLocale } from "@mobile/i18n/LocaleProvider";
import {
  authEmailErrorMessages,
  authEmailNoticeMessages,
  toastErrorMessages,
  userErrorMessageFromUnknown,
} from "@mobile/i18n/toastMessages";
import { useToast } from "@mobile/hooks/useToast";
import { useMobileLogout } from "@mobile/auth/useMobileLogout";
import { createCustomerBillingApi } from "@mobile/billing/api";
import {
  resolveGoGoPassManageLink,
  type GoGoPassManageLink,
} from "@mobile/billing/gogopassManageLink";
import { revenueCatCustomerCenterClient } from "@mobile/billing/revenuecatCustomerCenter";
import { useGoGoPassPurchase } from "@mobile/billing/useGoGoPassPurchase";
import { createPdpaApi } from "@mobile/pdpa/api";
import {
  createNotificationsApi,
  notificationPreferencesFallback,
  type NotificationPreferences,
} from "@mobile/notifications/api";
import { pushPermissionCopy } from "@mobile/push/pushPermissionCopy";
import {
  trackPushOpenSettings,
  trackPushPermissionDenied,
  trackPushPermissionGranted,
  trackPushPermissionRequested,
} from "@mobile/push/pushPermissionTelemetry";
import {
  completePushOptIn,
  disablePushOptIn,
  type PushOptInStatus,
} from "@mobile/push/pushOptIn";
import { readServerPushPreferenceEnabled } from "@mobile/push/pushDeviceRegistry";
import {
  peekCurrentPlatformPushPermissionStatus,
  requestCurrentPlatformPushRegistration,
  unregisterCurrentPlatformPushDevice,
} from "@mobile/push/pushRegistration";
import {
  mobileShellLayout,
  webAccountSettingsPage,
} from "@mobile/design/webDesignParity";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { radii, shadows, spacing, typography } from "@mobile/theme/tokens";
import { sectionHeaderStyle } from "@mobile/theme/sectionHeader";

// Web-parity "Join our Community" banner images. The "Join Us on" text + brand logo are baked
// into each PNG, matching the web SubPage which renders /images/account-settings/community/<id>.png.
import angellistBanner from "../../assets/account-settings-community/angellist.png";
import crunchbaseBanner from "../../assets/account-settings-community/crunchbase.png";
import discordBanner from "../../assets/account-settings-community/discord.png";
import facebookBanner from "../../assets/account-settings-community/facebook.png";
import githubBanner from "../../assets/account-settings-community/github.png";
import instagramBanner from "../../assets/account-settings-community/instagram.png";
import lineBanner from "../../assets/account-settings-community/line.png";
import linkedinBanner from "../../assets/account-settings-community/linkedin.png";
import lumaBanner from "../../assets/account-settings-community/luma.png";
import questnBanner from "../../assets/account-settings-community/questn.png";
import telegramBanner from "../../assets/account-settings-community/telegram.png";
import xBanner from "../../assets/account-settings-community/x.png";
import youtubeBanner from "../../assets/account-settings-community/youtube.png";
import { loadEmailPasswordAuth } from "@mobile/auth/loadFirebaseAuth";

type CommunityCardModel =
  (typeof webAccountSettingsPage.community.cards)[number];
type NotificationRowModel =
  (typeof webAccountSettingsPage.notifications.rows)[number];

// Each community brand maps to its baked web-parity banner image (imported above).
const communityBanners: Record<CommunityCardModel["id"], ImageSourcePropType> =
  {
    facebook: facebookBanner,
    instagram: instagramBanner,
    line: lineBanner,
    youtube: youtubeBanner,
    x: xBanner,
    telegram: telegramBanner,
    luma: lumaBanner,
    linkedin: linkedinBanner,
    discord: discordBanner,
    questn: questnBanner,
    github: githubBanner,
    angellist: angellistBanner,
    crunchbase: crunchbaseBanner,
  };

/**
 * #1429 — the word a member must type to confirm account deletion.
 *
 * Case-sensitive on purpose: "delete" is what someone types by habit, "DELETE"
 * is what they type because they read the instruction and meant it. Not
 * translated — the member types these exact latin characters regardless of
 * locale, so translating it would make the gate unpassable for anyone whose
 * keyboard does not produce the localised word.
 */
const ACCOUNT_DELETION_CONFIRM_WORD = "DELETE";

export function CustomerAccountSettingsScreen() {
  const styles = useThemedStyles(createAccountSettingsScreenStyles);
  const tc = useCopy();
  return (
    // Password + notification fields make this page keyboard-aware.
    <ProfileSubPageFrame
      contentStyle={styles.content}
      keyboardAware
      title={tc(webAccountSettingsPage.title)}
    >
      <LanguageRegionSection />
      <AppearanceSection />
      <NavigationBarSection />
      <ChangePasswordSection />
      <ResetPasswordViaEmailSection />
      {/* GoGoPass rollout flag: the Stripe subscription card is a GoGoPass
          surface — hidden builds drop it, neighbouring sections stay. */}
      {isGoGoPassEnabled() ? <SubscriptionSection /> : null}
      {/*
       * #1870. Renders nothing unless the rollout flag is on, the platform is
       * native, and the device has a sufficiently secure biometric enrolled —
       * so this is invisible everywhere today. Placed after Change Password
       * because both are sign-in controls, and before Notifications because it
       * is about access rather than messaging.
       */}
      <BiometricUnlockSection />
      {/*
       * #1880 client half. Unlike the biometric toggle above there is no
       * capability gate — the endpoint exists for every member on every
       * platform, so the control is always offered.
       */}
      <SignOutEverywhereSection />
      <NotificationSection />
      {/*
       * #2652 — read-only OS grant checklist (same section as Privacy Center).
       * Placed after Notifications so push toggle + device status stay adjacent;
       * does not request permissions — status + Open Settings recovery only.
       */}
      <OsGrantChecklistSection />
      <CommunitySection />
      <PdpaDataRightsSection />
      {/* Owner placement 2026-08-15. Last on purpose: the terms are what the settings
          above are governed by, so the card closes the page rather than interrupting a
          run of controls. */}
      <ShortcutCardGroup cards={["terms"]} />
    </ProfileSubPageFrame>
  );
}

// Minimum matches Firebase's own weak-password floor (authEmailErrorMessages.weakPassword).
const MIN_PASSWORD_LENGTH = 6;

// Self-service password change for members who signed in with email/password.
// Hidden for phone/social-only accounts (no credential to change) and in
// fixtures mode. Uses Firebase updatePassword directly — the credential lives
// in Firebase, so there is no API round-trip (mirrors the reset flow on the
// auth screen). Together they give migrated users a way in and a way to rotate.
function ChangePasswordSection() {
  const styles = useThemedStyles(createAccountSettingsScreenStyles);
  const { colors } = useTheme();
  const tc = useCopy();
  const toast = useToast();
  const [available, setAvailable] = useState(false);
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [pending, setPending] = useState(false);
  const pendingRef = useRef(false);
  const sessionSnapshot = useMobileSessionSnapshot();
  const snapshotIdentity = resolveMobileSessionIdentity(sessionSnapshot);
  const formOwnerRef = useRef(snapshotIdentity);
  if (!formOwnerRef.current && snapshotIdentity) {
    formOwnerRef.current = snapshotIdentity;
  }
  const firebaseOwnerRef = useRef<{ email: string | null; uid: string } | null>(
    null,
  );

  useEffect(() => {
    // Fixtures mode has no real Firebase session — nothing to change.
    if (getMobileEnv().accountDataSource !== "backend") {
      return undefined;
    }
    let cancelled = false;
    void (async () => {
      try {
        const { getEmailPasswordCredentialOwner } =
          await loadEmailPasswordAuth();
        const firebaseOwner = await getEmailPasswordCredentialOwner();
        const backendEmail =
          typeof sessionSnapshot?.email === "string"
            ? sessionSnapshot.email.trim().toLowerCase()
            : "";
        const firebaseEmail = firebaseOwner?.email?.trim().toLowerCase() ?? "";
        const backendFirebaseId =
          resolveMobileSessionFirebaseId(sessionSnapshot);
        const identitiesAgree =
          Boolean(formOwnerRef.current && firebaseOwner) &&
          Boolean(
            formOwnerRef.current &&
            mobileSessionMatchesIdentity(sessionSnapshot, formOwnerRef.current),
          ) &&
          Boolean(
            firebaseOwner &&
            backendFirebaseId &&
            backendFirebaseId === firebaseOwner.uid,
          ) &&
          Boolean(
            backendEmail && firebaseEmail && backendEmail === firebaseEmail,
          );
        if (!cancelled) {
          firebaseOwnerRef.current = identitiesAgree ? firebaseOwner : null;
          setAvailable(identitiesAgree);
        }
      } catch {
        // Leave hidden — a probe failure must not render a control that can't work.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [
    sessionSnapshot?._id,
    sessionSnapshot?.access_token,
    sessionSnapshot?.email,
  ]);

  if (!available) {
    return null;
  }

  const canSubmit =
    newPassword.length >= MIN_PASSWORD_LENGTH &&
    confirmPassword.length > 0 &&
    !pending;

  const submit = async () => {
    if (pendingRef.current) {
      return;
    }
    if (newPassword.length < MIN_PASSWORD_LENGTH) {
      toast.show(tc(authEmailErrorMessages.weakPassword));
      return;
    }
    if (newPassword !== confirmPassword) {
      toast.show(
        tc("Passwords do not match. Please check them and try again."),
      );
      return;
    }
    pendingRef.current = true;
    setPending(true);
    try {
      const backendOwner = formOwnerRef.current;
      const firebaseOwner = firebaseOwnerRef.current;
      const sessionStore = await getSharedSessionStore();
      if (
        !backendOwner ||
        !firebaseOwner ||
        !sessionStore ||
        !mobileSessionMatchesIdentity(
          await sessionStore.getSession(),
          backendOwner,
        )
      ) {
        const { NO_CURRENT_USER_CODE } =
          await import("@mobile/auth/emailAuthErrorKind");
        throw Object.assign(new Error("The signed-in account changed."), {
          code: NO_CURRENT_USER_CODE,
        });
      }
      const { changeEmailPassword } =
        await loadEmailPasswordAuth();
      await changeEmailPassword(newPassword, firebaseOwner.uid);
      if (
        !mobileSessionMatchesIdentity(
          await sessionStore.getSession(),
          backendOwner,
        )
      ) {
        const { NO_CURRENT_USER_CODE } =
          await import("@mobile/auth/emailAuthErrorKind");
        throw Object.assign(new Error("The signed-in account changed."), {
          code: NO_CURRENT_USER_CODE,
        });
      }
      setNewPassword("");
      setConfirmPassword("");
      toast.show(tc(authEmailNoticeMessages.passwordChanged));
    } catch (error) {
      // Never surface raw Firebase error text — map to approved screen copy.
      const { emailAuthErrorCopy, toEmailAuthErrorKind } =
        await import("@mobile/auth/emailAuthErrorKind");
      toast.show(tc(emailAuthErrorCopy[toEmailAuthErrorKind(error)]));
    } finally {
      pendingRef.current = false;
      setPending(false);
    }
  };

  return (
    <View style={styles.section}>
      <Text style={styles.sectionTitle}>{tc("Password")}</Text>
      <View style={styles.subscriptionCard}>
        <Text style={styles.subscriptionDescription}>
          {tc("Change the password you use to sign in with email.")}
        </Text>
        <TextInput
          accessibilityLabel={tc("New password")}
          autoCapitalize="none"
          autoComplete="new-password"
          editable={!pending}
          onChangeText={setNewPassword}
          placeholder={tc("New password")}
          placeholderTextColor={colors.placeholder}
          secureTextEntry
          style={styles.passwordField}
          value={newPassword}
        />
        <TextInput
          accessibilityLabel={tc("Confirm new password")}
          autoCapitalize="none"
          autoComplete="new-password"
          editable={!pending}
          onChangeText={setConfirmPassword}
          placeholder={tc("Confirm new password")}
          placeholderTextColor={colors.placeholder}
          secureTextEntry
          style={styles.passwordField}
          value={confirmPassword}
        />
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ disabled: !canSubmit }}
          disabled={!canSubmit}
          onPress={() => void submit()}
          style={[
            styles.passwordButton,
            !canSubmit ? styles.passwordButtonDisabled : null,
          ]}
        >
          <Text style={styles.subscriptionButtonText}>
            {pending ? tc("Updating…") : tc("Update password")}
          </Text>
        </Pressable>
      </View>
    </View>
  );
}

function ResetPasswordViaEmailSection() {
  const styles = useThemedStyles(createAccountSettingsScreenStyles);
  const tc = useCopy();
  const toast = useToast();
  const [visible, setVisible] = useState(false);
  const [pending, setPending] = useState(false);
  const sessionSnapshot = useMobileSessionSnapshot();
  const backendEmail =
    typeof sessionSnapshot?.email === "string"
      ? sessionSnapshot.email.trim().toLowerCase()
      : "";
  const sessionProvider =
    typeof sessionSnapshot?.provider === "string"
      ? sessionSnapshot.provider.trim().toLowerCase()
      : "";
  const resetAppliesToProvider =
    sessionSnapshot?.has_email_password === true &&
    (sessionProvider === "line" || sessionProvider === "password");

  useEffect(() => {
    if (
      getMobileEnv().accountDataSource !== "backend" ||
      !backendEmail ||
      !resetAppliesToProvider
    ) {
      setVisible(false);
      return undefined;
    }
    let cancelled = false;
    void (async () => {
      try {
        const { getEmailPasswordCredentialOwner } =
          await loadEmailPasswordAuth();
        const firebaseOwner = await getEmailPasswordCredentialOwner();
        const backendFirebaseId =
          resolveMobileSessionFirebaseId(sessionSnapshot);
        const canChangeInPlace =
          Boolean(firebaseOwner) &&
          Boolean(
            backendFirebaseId &&
            firebaseOwner &&
            backendFirebaseId === firebaseOwner.uid,
          ) &&
          Boolean(
            backendEmail &&
            firebaseOwner?.email?.trim().toLowerCase() === backendEmail,
          );
        if (!cancelled) {
          setVisible(!canChangeInPlace);
        }
      } catch {
        if (!cancelled) {
          setVisible(true);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [
    backendEmail,
    resetAppliesToProvider,
    sessionSnapshot?._id,
    sessionSnapshot?.access_token,
    sessionSnapshot?.email,
    sessionSnapshot?.provider,
  ]);

  if (!visible || !backendEmail) {
    return null;
  }

  const submit = async () => {
    if (pending) {
      return;
    }
    setPending(true);
    try {
      const { sendEmailPasswordReset } =
        await loadEmailPasswordAuth();
      try {
        await sendEmailPasswordReset(backendEmail);
      } catch (error) {
        const { toEmailAuthErrorKind } =
          await import("@mobile/auth/emailAuthErrorKind");
        if (toEmailAuthErrorKind(error) === "rate-limit") {
          throw error;
        }
      }
      toast.show(tc(authEmailNoticeMessages.resetEmailSent));
    } catch (error) {
      const { emailAuthErrorCopy, toEmailAuthErrorKind } =
        await import("@mobile/auth/emailAuthErrorKind");
      toast.show(tc(emailAuthErrorCopy[toEmailAuthErrorKind(error)]));
    } finally {
      setPending(false);
    }
  };

  return (
    <View style={styles.section}>
      <Text style={styles.sectionTitle}>{tc("Password")}</Text>
      <View style={styles.subscriptionCard}>
        <Text style={styles.subscriptionDescription}>
          {tc("We'll email a link to change the password for this account.")}
        </Text>
        <Pressable
          accessibilityRole="button"
          disabled={pending}
          onPress={() => void submit()}
          style={styles.passwordButton}
        >
          <Text style={styles.subscriptionButtonText}>
            {pending ? tc("Sending...") : tc("Send a password reset email")}
          </Text>
        </Pressable>
      </View>
    </View>
  );
}

function SubscriptionSection() {
  const styles = useThemedStyles(createAccountSettingsScreenStyles);
  const tc = useCopy();
  return (
    <View style={styles.section}>
      <Text style={styles.sectionTitle}>
        {tc(webAccountSettingsPage.subscription.title)}
      </Text>
      <View style={styles.subscriptionCard}>
        <Text style={styles.subscriptionDescription}>
          {tc(
            "Review your GoGoPass plan, restore purchases, or manage an active subscription.",
          )}
        </Text>
        <Link asChild href="/membership">
          <Pressable accessibilityRole="link" style={styles.subscriptionButton}>
            <Text style={styles.subscriptionButtonText}>
              {tc("Open GoGoPass")}
            </Text>
          </Pressable>
        </Link>
        {/* #1665: only mounted where the RevenueCat Customer Center exists
            (native). Mount-level gating keeps the billing hook — and its
            status fetch — entirely off the web settings screen. */}
        {revenueCatCustomerCenterClient.supportsCustomerCenter ? (
          <ManageSubscriptionRow />
        ) : null}
      </View>
    </View>
  );
}

function ManageSubscriptionRow() {
  const styles = useThemedStyles(createAccountSettingsScreenStyles);
  const tc = useCopy();
  const toast = useToast();
  const billing = useGoGoPassPurchase();
  const managing = billing.phase === "managing";
  if (
    !billing.supportsManageSubscription ||
    billing.status?.isActive !== true
  ) {
    return null;
  }
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ busy: managing, disabled: managing }}
      disabled={managing}
      onPress={() => {
        void (async () => {
          const managed = await billing.manageSubscription();
          if (!managed) {
            toast.show(
              tc("Could not open subscription management. Please try again."),
            );
          }
        })();
      }}
      style={styles.subscriptionButton}
    >
      <Text style={styles.subscriptionButtonText}>
        {tc("Manage subscription")}
      </Text>
    </Pressable>
  );
}

// Email notifications are live (Resend transport + per-user opt-in persisted by
// the API). The toggle reflects SERVER state, never a hardcoded default: the
// backend treats "no stored preference" as opted-out, so showing ON locally
// would promise emails that never arrive. LINE stays "Coming soon" — no sender.
function NotificationSection() {
  const styles = useThemedStyles(createAccountSettingsScreenStyles);
  const { colors } = useTheme();
  const tc = useCopy();
  const toast = useToast();
  const { locale } = useLocale();
  const [preferences, setPreferences] = useState<NotificationPreferences>(
    notificationPreferencesFallback,
  );
  const [loaded, setLoaded] = useState(false);
  const [pendingChannel, setPendingChannel] = useState<
    NotificationRowModel["id"] | "push" | null
  >(null);
  const [pushFeedback, setPushFeedback] = useState<PushOptInStatus | null>(
    null,
  );
  const [showPushPrimer, setShowPushPrimer] = useState(false);
  const pushEnableInFlightRef = useRef(false);
  const env = getMobileEnv();
  const sessionSnapshot = useMobileSessionSnapshot();
  const snapshotIdentity = resolveMobileSessionIdentity(sessionSnapshot);
  const formOwnerRef = useRef(snapshotIdentity);
  if (!formOwnerRef.current && snapshotIdentity) {
    formOwnerRef.current = snapshotIdentity;
  }

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const requestIdentity = formOwnerRef.current;
        if (env.accountDataSource === "backend" && !requestIdentity) {
          return;
        }
        const client = await getSharedMobileApiClient(env.apiUrl);
        if (!client) {
          return;
        }
        const next = await createNotificationsApi(
          client,
          requestIdentity ?? undefined,
        ).getPreferences();
        if (!cancelled) {
          setPreferences(next);
        }
      } catch {
        // Leave the fail-safe fallback in place; a read failure must not render
        // the toggle as ON.
      } finally {
        if (!cancelled) {
          setLoaded(true);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [
    env.accountDataSource,
    env.apiUrl,
    sessionSnapshot?._id,
    sessionSnapshot?.access_token,
  ]);

  const submitEmailToggle = async (nextEnabled: boolean) => {
    if (pendingChannel) {
      return;
    }
    setPendingChannel("email");
    // Optimistic flip so the switch feels immediate; rolled back on failure.
    const previous = preferences;
    setPreferences({
      ...previous,
      email: { ...previous.email, enabled: nextEnabled },
    });
    try {
      const requestIdentity = formOwnerRef.current;
      if (env.accountDataSource === "backend" && !requestIdentity) {
        throw new Error("The signed-in account changed.");
      }
      const client = await getSharedMobileApiClient(env.apiUrl);
      if (!client) {
        throw new Error("No session client");
      }
      const confirmed = await createNotificationsApi(
        client,
        requestIdentity ?? undefined,
      ).updatePreferences({ email: nextEnabled });
      setPreferences(confirmed);
      // #1866 — every other save on this screen confirms; this one used to
      // succeed in silence, leaving a stored preference indistinguishable from
      // a dropped one. The switch position is not the confirmation: it flips
      // optimistically above, before the PATCH is even sent.
      //
      // Quote the SERVER's stored value, never `nextEnabled`. If the backend
      // stored something else (verification lapsed between the read and the
      // write, or a partial payload coerced to false), echoing the tap would
      // report a choice the member does not have, contradicting the switch
      // sitting right next to the toast.
      toast.show(
        tc(
          confirmed.email.enabled
            ? "Email notifications are on."
            : "Email notifications are off.",
        ),
      );
    } catch (error) {
      setPreferences(previous);
      toast.show(
        tc(
          userErrorMessageFromUnknown(
            error,
            toastErrorMessages.submitRequestFailed,
          ),
        ),
      );
    } finally {
      setPendingChannel(null);
    }
  };

  const updatePushPreference = async (enabled: boolean): Promise<boolean> => {
    const requestIdentity = formOwnerRef.current;
    if (env.accountDataSource === "backend" && !requestIdentity) {
      throw new Error("The signed-in account changed.");
    }
    const client = await getSharedMobileApiClient(env.apiUrl);
    if (!client) {
      throw new Error("No session client");
    }
    const confirmed = await createNotificationsApi(
      client,
      requestIdentity ?? undefined,
    ).updatePreferences({ push: enabled });
    setPreferences(confirmed);
    return confirmed.push.enabled;
  };

  const runPushEnable = async (fromPrimer: boolean) => {
    if (pendingChannel || !loaded || pushEnableInFlightRef.current) return;
    pushEnableInFlightRef.current = true;
    setPendingChannel("push");
    setPushFeedback(null);
    if (fromPrimer) {
      trackPushPermissionRequested();
    }
    try {
      const status = await completePushOptIn({
        register: () => requestCurrentPlatformPushRegistration(locale),
        updatePreference: () => updatePushPreference(true),
        readPreference: readServerPushPreferenceEnabled,
        unregister: unregisterCurrentPlatformPushDevice,
        ensurePreferenceDisabled: () => updatePushPreference(false),
      });
      if (fromPrimer) {
        if (status === "enabled") {
          trackPushPermissionGranted();
        } else if (status === "denied") {
          trackPushPermissionDenied();
        }
      } else if (status === "denied") {
        trackPushPermissionDenied({ isReprompt: true });
      }
      setPushFeedback(status);
    } finally {
      pushEnableInFlightRef.current = false;
      setPendingChannel(null);
    }
  };
  const runPushEnableRef = useRef(runPushEnable);
  runPushEnableRef.current = runPushEnable;

  /**
   * Account Settings toggle only — never cold start (#2650).
   * Undetermined → in-app primer, then OS sheet.
   * Denied → surface denied state (Open Settings CTA); do not burn Retry.
   */
  const submitPushEnable = async () => {
    if (pendingChannel || !loaded || showPushPrimer) return;
    const permission = await peekCurrentPlatformPushPermissionStatus();
    if (permission === "undetermined") {
      setShowPushPrimer(true);
      return;
    }
    if (permission === "denied") {
      trackPushPermissionDenied({ isReprompt: true });
      setPushFeedback("denied");
      return;
    }
    await runPushEnable(false);
  };

  const confirmPushPrimer = () => {
    if (pushEnableInFlightRef.current || pendingChannel) return;
    setShowPushPrimer(false);
    void runPushEnable(true);
  };

  const dismissPushPrimer = () => {
    setShowPushPrimer(false);
  };

  const openPushSettings = async () => {
    const result = await openAppSettings({ surface: "notifications" });
    trackPushOpenSettings({
      outcome: result.ok
        ? "opened"
        : result.reason === "unsupported_platform"
          ? "unsupported"
          : "failed",
      ...(result.ok ? { method: result.method } : {}),
    });
  };

  // After Open Settings, re-peek when the app returns — same recovery loop as
  // GoGoTrack Usage Access. If the OS grant flipped on, finish registration.
  useEffect(() => {
    if (pushFeedback !== "denied") return;
    const subscription = AppState.addEventListener("change", (next) => {
      if (next !== "active") return;
      void (async () => {
        const permission = await peekCurrentPlatformPushPermissionStatus();
        if (permission === "granted") {
          await runPushEnableRef.current(false);
        }
      })();
    });
    return () => subscription.remove();
  }, [pushFeedback]);

  const submitPushDisable = async () => {
    if (pendingChannel || !loaded) return;
    setPendingChannel("push");
    const status = await disablePushOptIn(() => updatePushPreference(false));
    setPushFeedback(status);
    setPendingChannel(null);
  };

  const pushClientEnabled = isPushNotificationsEnabled();
  const pushStatus: PushOptInStatus | "loading" | "disabled-build" =
    !loaded || pendingChannel === "push"
      ? "loading"
      : !pushClientEnabled
        ? "disabled-build"
        : preferences.push.enabled
          ? preferences.push.available
            ? "enabled"
            : "retry"
          : (pushFeedback ?? "disabled");

  const pushStatusText = (() => {
    switch (pushStatus) {
      case "loading":
        return "Checking notification settings…";
      case "enabled":
        return "Notifications are on.";
      case "disabled":
        return "Notifications are off.";
      case "denied":
        return "Notifications are blocked in your device or browser settings.";
      case "unsupported":
        return "This device or browser does not support push notifications.";
      case "retry":
        return "Could not turn on notifications. Check your connection and try again.";
      case "disabled-build":
        return "Notifications are not available in this app version.";
      default: {
        const exhaustive: never = pushStatus;
        return exhaustive;
      }
    }
  })();

  const pushActionLabel =
    pushStatus === "loading"
      ? "Turning on notifications…"
      : pushStatus === "enabled"
        ? "Turn off notifications"
        : pushStatus === "denied"
          ? Platform.OS === "web"
            ? "Retry notifications"
            : pushPermissionCopy.openSettings
          : pushStatus === "unsupported" || pushStatus === "retry"
            ? "Retry notifications"
            : "Turn on notifications";
  const pushActionDisabled =
    pushStatus === "loading" || pushStatus === "disabled-build";

  return (
    <View style={styles.sectionCard}>
      {showPushPrimer ? (
        <PushPermissionPrimer
          onCancel={dismissPushPrimer}
          onContinue={confirmPushPrimer}
        />
      ) : null}
      <Text style={styles.sectionTitle}>
        {tc(webAccountSettingsPage.notifications.title)}
      </Text>
      <View style={styles.notificationStack}>
        {webAccountSettingsPage.notifications.rows.map((row) => (
          <NotificationRow
            enabled={row.id === "email" ? preferences.email.enabled : false}
            key={row.id}
            // Disabled until the server state has arrived, so a tap cannot race
            // the initial read and write a value the member never saw.
            interactive={
              row.id === "email" && loaded && preferences.email.available
            }
            onToggle={row.id === "email" ? submitEmailToggle : undefined}
            pending={pendingChannel === row.id}
            row={row}
          />
        ))}
        <View style={styles.pushNotificationRow}>
          <View style={styles.pushNotificationHeader}>
            <BellIcon
              color={colors.muted}
              size={24}
              strokeWidth={typography.iconStrokeWidth}
            />
            <View style={styles.pushNotificationCopy}>
              <Text style={styles.notificationLabel}>
                {tc("Push notifications")}
              </Text>
              <Text
                accessibilityLiveRegion="polite"
                style={styles.notificationNote}
              >
                {tc(pushStatusText)}
              </Text>
            </View>
          </View>
          <Pressable
            accessibilityLabel={tc(pushActionLabel)}
            accessibilityRole="button"
            accessibilityState={{
              busy: pushStatus === "loading",
              disabled: pushActionDisabled,
            }}
            disabled={pushActionDisabled}
            onPress={() => {
              if (pushStatus === "enabled") {
                void submitPushDisable();
                return;
              }
              if (pushStatus === "denied") {
                // Native: Open Settings (T2 helper). Web cannot open OS
                // notification settings — Retry re-runs the opt-in path.
                if (Platform.OS === "web") {
                  void submitPushEnable();
                } else {
                  void openPushSettings();
                }
                return;
              }
              void submitPushEnable();
            }}
            style={[
              styles.pushNotificationButton,
              pushActionDisabled ? styles.passwordButtonDisabled : null,
            ]}
          >
            <Text style={styles.pushNotificationButtonText}>
              {tc(pushActionLabel)}
            </Text>
          </Pressable>
        </View>
      </View>
      {loaded &&
      !preferences.email.available &&
      !preferences.email.comingSoon ? (
        <Text style={styles.notificationNote}>
          {tc(webAccountSettingsPage.notifications.unverifiedEmailNote)}
        </Text>
      ) : null}
    </View>
  );
}

function NotificationRow({
  enabled,
  interactive,
  onToggle,
  pending,
  row,
}: {
  enabled: boolean;
  interactive: boolean;
  onToggle?: (next: boolean) => Promise<void>;
  pending: boolean;
  row: NotificationRowModel;
}) {
  const styles = useThemedStyles(createAccountSettingsScreenStyles);
  const { colors } = useTheme();
  const tc = useCopy();
  const disabled = !interactive || pending;

  return (
    <View style={styles.notificationRow}>
      <View style={styles.notificationCopy}>
        {row.id === "line" ? (
          // Web parity: the LINE brand mark (ported from the Next.js LineAppIcon), not a generic bubble.
          <LineAppIcon color={colors.muted} size={24} />
        ) : (
          <MailIcon
            color={colors.muted}
            size={24}
            strokeWidth={typography.iconStrokeWidth}
          />
        )}
        <Text numberOfLines={1} style={styles.notificationLabel}>
          {tc(row.label)}
        </Text>
        {row.comingSoon ? (
          <View style={styles.comingSoonPill}>
            <Text style={styles.comingSoonText}>
              {tc(webAccountSettingsPage.notifications.comingSoonLabel)}
            </Text>
          </View>
        ) : null}
      </View>
      <Switch
        accessibilityLabel={tc(row.label)}
        disabled={disabled}
        ios_backgroundColor={colors.border}
        onValueChange={(next) => {
          void onToggle?.(next);
        }}
        style={disabled ? styles.switchDisabled : undefined}
        thumbColor={colors.white}
        trackColor={{ false: colors.border, true: colors.primary }}
        value={enabled}
      />
    </View>
  );
}

function CommunitySection() {
  const styles = useThemedStyles(createAccountSettingsScreenStyles);
  const tc = useCopy();
  const { width } = useWindowDimensions();
  const columns = width >= mobileShellLayout.desktopBreakpoint ? 3 : 2;

  return (
    <View style={styles.section}>
      <Text style={styles.sectionTitle}>
        {tc(webAccountSettingsPage.community.title)}
      </Text>
      <View style={styles.communityGrid}>
        {webAccountSettingsPage.community.cards.map((card) => (
          <CommunityCard card={card} columns={columns} key={card.id} />
        ))}
      </View>
    </View>
  );
}

function CommunityCard({
  card,
  columns,
}: {
  card: CommunityCardModel;
  columns: 2 | 3;
}) {
  const styles = useThemedStyles(createAccountSettingsScreenStyles);
  const tc = useCopy();
  const joinLabel = tc(webAccountSettingsPage.community.joinLabel);

  // Web parity: the banner PNG already contains the "Join Us on <brand>" text + logo, so the card
  // is image-only (a11y name comes from the link label + the image alt, matching the web <a><img>).
  return (
    <MotionPressable
      accessibilityLabel={`${joinLabel} ${card.label}`}
      accessibilityRole="link"
      pressScale={0.99}
      style={[
        styles.communityCard,
        columns === 3 ? styles.communityCardDesktop : null,
      ]}
    >
      <Image
        alt={`${joinLabel} ${card.label}`}
        resizeMode="cover"
        source={communityBanners[card.id]}
        style={styles.communityCardImage}
      />
    </MotionPressable>
  );
}

// Web parity accent for PDPA delete actions (web: text-[#c45c00]).
const PDPA_DANGER = "#C45C00";

/**
 * Render the scheduled purge date for the member.
 *
 * Falls back to the raw ISO date rather than throwing or rendering "Invalid
 * Date": the point of showing it is that the member knows how long they have,
 * and an unparseable value should still show something they can act on.
 */
function formatDeletionDate(iso: string, locale: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) {
    return iso;
  }
  try {
    const dateLocale =
      locale === "th" ? "th-TH" : locale === "vi" ? "vi-VN" : "en-GB";
    return parsed.toLocaleDateString(dateLocale, {
      year: "numeric",
      month: "long",
      day: "numeric",
    });
  } catch {
    return iso.slice(0, 10);
  }
}

// PDPA data portability + erasure (web parity: PdpaDataRightsSection).
// Export posts to Nest POST /pdpa/data-export. Deletion is REAL (Google Play
// policy, 2026-07-11): a two-tap confirm POSTs /user/account-deletion — the
// backend schedules a 30-day anonymizing purge (cancellable by support within
// the window) — then the session signs out.
function PdpaDataRightsSection() {
  const styles = useThemedStyles(createAccountSettingsScreenStyles);
  const { colors } = useTheme();
  const tc = useCopy();
  const { locale } = useLocale();
  const toast = useToast();
  const { logout } = useMobileLogout();
  const [confirmingDeletion, setConfirmingDeletion] = useState(false);
  const [deletionBillingCheck, setDeletionBillingCheck] = useState<
    "active" | "idle" | "inactive" | "unknown"
  >("idle");
  // Native never links a Web Billing member out (no steering); see
  // resolveGoGoPassManageLink.
  const [deletionManageLink, setDeletionManageLink] =
    useState<GoGoPassManageLink>({ kind: "none" });
  const [deletionCheckPending, setDeletionCheckPending] = useState(false);
  /*
   * #1429 — the typed confirmation.
   *
   * Deleting an account is irreversible and takes the member's cashback balance
   * and history with it, but the guard was a second press of the SAME button in
   * the SAME position: an accidental double tap, a fat-finger while scrolling,
   * or a curious tap to see what happens all reached the same outcome as a
   * deliberate decision. A word no mis-tap can produce is the cheapest guard
   * that actually separates intent from accident.
   */
  const [deletionConfirmText, setDeletionConfirmText] = useState("");
  const [deletionPending, setDeletionPending] = useState(false);
  /*
   * The scheduled purge date, read from GET /user/profile.
   *
   * `POST /user/account-deletion/cancel` shipped without a caller, so the 30-day
   * grace window was real on the server and unreachable in the app — a member
   * who changed their mind had to open a support ticket. Requesting deletion
   * signs the session out, so this state is what a member sees when they sign
   * back in during the window.
   *
   * Absent means no deletion pending: Mongo omits unset fields, so a profile
   * response without the key is the normal case and must render nothing.
   */
  const [deletionScheduledFor, setDeletionScheduledFor] = useState<
    string | null
  >(null);
  const [cancelPending, setCancelPending] = useState(false);
  const [exportPending, setExportPending] = useState(false);
  const exportPendingRef = useRef(false);
  const sessionSnapshot = useMobileSessionSnapshot();
  const snapshotIdentity = resolveMobileSessionIdentity(sessionSnapshot);
  const sectionOwnerRef = useRef(snapshotIdentity);
  if (!sectionOwnerRef.current && snapshotIdentity) {
    sectionOwnerRef.current = snapshotIdentity;
  }
  const sectionReady = Boolean(sectionOwnerRef.current);
  const deletionConfirmed =
    !confirmingDeletion ||
    deletionConfirmText === ACCOUNT_DELETION_CONFIRM_WORD;
  const deletionOwnerRef = useRef(sectionOwnerRef.current);

  useEffect(() => {
    if (
      confirmingDeletion &&
      deletionOwnerRef.current &&
      snapshotIdentity &&
      !mobileSessionMatchesIdentity(sessionSnapshot, deletionOwnerRef.current)
    ) {
      deletionOwnerRef.current = null;
      setConfirmingDeletion(false);
      setDeletionConfirmText("");
      setDeletionBillingCheck("idle");
      setDeletionManageLink({ kind: "none" });
    }
  }, [confirmingDeletion, sessionSnapshot, snapshotIdentity]);

  // Read the pending-deletion state so the grace window is visible and
  // cancellable. Best-effort: a failed profile read must not block the export or
  // deletion actions, so it simply leaves the notice hidden.
  useEffect(() => {
    let cancelled = false;
    const readDeletionState = async () => {
      try {
        const client = await getSharedMobileApiClient(getMobileEnv().apiUrl);
        if (!client) {
          return;
        }
        const profile = (await client.get("/user/profile")) as
          | UserProfileResponse
          | null
          | undefined;
        if (cancelled) {
          return;
        }
        const scheduledFor = profile?.deletion_scheduled_for;
        setDeletionScheduledFor(
          typeof scheduledFor === "string" && scheduledFor ? scheduledFor : null,
        );
      } catch {
        // Leave the notice hidden rather than guessing at deletion state.
      }
    };
    void readDeletionState();
    return () => {
      cancelled = true;
    };
  }, []);

  const submitExportRequest = async () => {
    if (exportPendingRef.current) {
      return;
    }
    exportPendingRef.current = true;
    setExportPending(true);
    try {
      const env = getMobileEnv();
      const sessionStore = await getSharedSessionStore();
      const initiatingSession = await sessionStore?.getSession();
      const requestIdentity = sectionOwnerRef.current;
      if (
        !sessionStore ||
        !initiatingSession ||
        !requestIdentity ||
        !mobileSessionMatchesIdentity(initiatingSession, requestIdentity)
      ) {
        throw new Error("No authenticated session is available.");
      }
      const client = await getSharedMobileApiClient(env.apiUrl);
      if (!client) {
        toast.show(tc(toastErrorMessages.submitRequestFailed));
        return;
      }
      await createPdpaApi(client, requestIdentity).requestDataExport({
        // The PDPA export email ships in en/th only; other locales (vi, M2)
        // receive the English export until a translated template exists.
        locale: locale === "th" ? "th" : "en",
      });
      const currentSession = await sessionStore.getSession();
      if (!mobileSessionMatchesIdentity(currentSession, requestIdentity)) {
        throw new Error("The signed-in account changed during data export.");
      }
      const email =
        typeof initiatingSession.email === "string"
          ? initiatingSession.email.trim()
          : "";
      const masked = email ? maskEmailForDisplay(email) : null;
      toast.show(
        masked
          ? `${tc("Request submitted")} — we'll email ${masked}`
          : tc("Request submitted"),
      );
    } catch (error) {
      toast.show(
        tc(
          userErrorMessageFromUnknown(
            error,
            toastErrorMessages.submitRequestFailed,
          ),
        ),
      );
    } finally {
      exportPendingRef.current = false;
      setExportPending(false);
    }
  };

  const requestAccountDeletion = async () => {
    if (!confirmingDeletion) {
      if (deletionCheckPending) {
        return;
      }
      setDeletionCheckPending(true);
      try {
        const sessionStore = await getSharedSessionStore();
        const ownerIdentity = sectionOwnerRef.current;
        if (
          !sessionStore ||
          !ownerIdentity ||
          !mobileSessionMatchesIdentity(
            await sessionStore.getSession(),
            ownerIdentity,
          )
        ) {
          toast.show(tc(toastErrorMessages.submitRequestFailed));
          return;
        }
        let billingCheck: "active" | "inactive" | "unknown" = "unknown";
        let manageLink: GoGoPassManageLink = { kind: "none" };
        try {
          const client = await getSharedMobileApiClient(getMobileEnv().apiUrl);
          if (client) {
            const status = parseGoGoPassSubscriptionStatus(
              await createCustomerBillingApi(
                client,
                ownerIdentity,
              ).getGoGoPassStatus(),
            );
            if (status) {
              manageLink = resolveGoGoPassManageLink(status, Platform.OS);
              billingCheck = status.enabled
                ? status.isActive
                  ? "active"
                  : "inactive"
                : "unknown";
            } else {
              billingCheck = "unknown";
            }
          }
        } catch {
          billingCheck = "unknown";
        }
        deletionOwnerRef.current = ownerIdentity;
        setDeletionBillingCheck(billingCheck);
        setDeletionManageLink(manageLink);
        setConfirmingDeletion(true);
      } catch {
        toast.show(tc(toastErrorMessages.submitRequestFailed));
      } finally {
        setDeletionCheckPending(false);
      }
      return;
    }
    // #1429 — the word is the gate. Enforced here as well as on the button's
    // `disabled` prop, so a replayed or programmatic press cannot slip past a
    // guard that is only visual.
    if (deletionConfirmText !== ACCOUNT_DELETION_CONFIRM_WORD) {
      return;
    }
    if (deletionPending) {
      return;
    }
    setDeletionPending(true);
    try {
      const sessionStore = await getSharedSessionStore();
      const initiatingSession = await sessionStore?.getSession();
      const requestIdentity = deletionOwnerRef.current;
      if (
        !sessionStore ||
        !requestIdentity ||
        !mobileSessionMatchesIdentity(initiatingSession, requestIdentity)
      ) {
        deletionOwnerRef.current = null;
        setConfirmingDeletion(false);
        setDeletionConfirmText("");
        throw new Error("No authenticated session is available.");
      }
      const client = await getSharedMobileApiClient(getMobileEnv().apiUrl);
      if (!client) {
        throw new Error("No session client");
      }
      await client.post("/user/account-deletion", undefined, undefined, {
        expectedSessionIdentity: requestIdentity,
      });
      toast.show(
        tc(
          "Deletion scheduled. Your account will be permanently removed in 30 days.",
        ),
      );
      const currentSession = await sessionStore.getSession();
      if (!mobileSessionMatchesIdentity(currentSession, requestIdentity)) {
        return;
      }
      const currentAccessToken =
        resolveMobileSessionIdentity(currentSession)?.accessToken;
      if (currentAccessToken) {
        await logout({ expectedAccessToken: currentAccessToken });
      }
    } catch {
      toast.show(tc("Could not complete your request. Please try again."));
    } finally {
      setDeletionPending(false);
      setConfirmingDeletion(false);
      setDeletionConfirmText("");
      setDeletionBillingCheck("idle");
      setDeletionManageLink({ kind: "none" });
    }
  };

  const cancelScheduledDeletion = async () => {
    if (cancelPending) {
      return;
    }
    setCancelPending(true);
    try {
      const requestIdentity = deletionOwnerRef.current ?? sectionOwnerRef.current;
      const client = await getSharedMobileApiClient(getMobileEnv().apiUrl);
      if (!client) {
        throw new Error("No session client");
      }
      await client.post(
        "/user/account-deletion/cancel",
        undefined,
        undefined,
        requestIdentity ? { expectedSessionIdentity: requestIdentity } : undefined,
      );
      // Clear locally rather than refetching: the member needs immediate
      // confirmation that the account is staying, and the server has already
      // cleared both deletion fields.
      setDeletionScheduledFor(null);
      toast.show(tc("Your account will not be deleted."));
    } catch {
      // Leave the notice in place on failure — clearing it would tell the member
      // the deletion is cancelled when it is still scheduled.
      toast.show(tc("Could not complete your request. Please try again."));
    } finally {
      setCancelPending(false);
    }
  };

  return (
    <View style={styles.pdpaSection}>
      <Text style={styles.sectionTitle}>
        {`${tc("Download my data")} & ${tc("Account & deletion")}`}
      </Text>
      <View style={styles.pdpaCards}>
        <View style={styles.pdpaCard}>
          <View style={styles.pdpaCardHeader}>
            <DownloadIcon
              color={colors.primaryDark}
              size={24}
              strokeWidth={typography.iconStrokeWidth}
            />
            <Text style={styles.pdpaCardTitle}>{tc("Download my data")}</Text>
          </View>
          <Text style={styles.pdpaCardBody}>
            {tc(
              "We’ll send your data export to the email address you provided. This may take a little time depending on how much data we store.",
            )}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ disabled: exportPending || !sectionReady }}
            disabled={exportPending || !sectionReady}
            onPress={() => {
              void submitExportRequest();
            }}
            style={styles.pdpaPrimaryButton}
          >
            <Text style={styles.pdpaPrimaryButtonText}>
              {tc("Request data export")}
            </Text>
          </Pressable>
          <Text style={styles.pdpaFootnote}>
            {tc(
              "We’ll send your export data to the email address that you provided",
            )}
          </Text>
        </View>

        {deletionScheduledFor ? (
          <View style={[styles.pdpaCard, styles.pdpaCardDanger]}>
            <View style={styles.pdpaCardHeader}>
              <TrashIcon
                color={PDPA_DANGER}
                size={24}
                strokeWidth={typography.iconStrokeWidth}
              />
              <Text style={styles.pdpaCardTitle}>
                {tc("Deletion scheduled")}
              </Text>
            </View>
            <Text style={styles.pdpaCardBody}>
              {`${tc(
                "Your account is scheduled to be permanently removed on",
              )} ${formatDeletionDate(deletionScheduledFor, locale)}. ${tc(
                "You can keep your account by cancelling before then.",
              )}`}
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ disabled: cancelPending }}
              disabled={cancelPending}
              onPress={() => {
                void cancelScheduledDeletion();
              }}
              style={styles.pdpaPrimaryButton}
            >
              <Text style={styles.pdpaPrimaryButtonText}>
                {tc("Keep my account")}
              </Text>
            </Pressable>
          </View>
        ) : null}

        <View style={[styles.pdpaCard, styles.pdpaCardDanger]}>
          <View style={styles.pdpaCardHeader}>
            <TrashIcon
              color={PDPA_DANGER}
              size={24}
              strokeWidth={typography.iconStrokeWidth}
            />
            <Text style={styles.pdpaCardTitle}>{tc("Account & deletion")}</Text>
          </View>
          <Text style={styles.pdpaCardBody}>
            {tc(
              "Deletion is permanent for data we are allowed to erase. Some records must be kept or anonymized where the law requires (for example tax or fraud rules).",
            )}
          </Text>
          {confirmingDeletion && deletionBillingCheck === "active" ? (
            <View style={styles.deletionBillingWarning}>
              <Text style={styles.deletionBillingWarningText}>
                {tc(
                  "Deleting your GoGoCash account does not cancel App Store, Google Play, or web subscription billing. Manage or cancel GoGoPass first.",
                )}
              </Text>
              {isGoGoPassEnabled() ? (
                <Link asChild href="/membership">
                  <Pressable
                    accessibilityRole="link"
                    style={styles.subscriptionButton}
                  >
                    <Text style={styles.subscriptionButtonText}>
                      {tc("Manage subscription before deleting")}
                    </Text>
                  </Pressable>
                </Link>
              ) : deletionManageLink.kind === "link" ? (
                <Pressable
                  accessibilityRole="link"
                  onPress={() => {
                    void Linking.openURL(deletionManageLink.url);
                  }}
                  style={styles.subscriptionButton}
                >
                  <Text style={styles.subscriptionButtonText}>
                    {tc("Manage subscription before deleting")}
                  </Text>
                </Pressable>
              ) : deletionManageLink.kind === "elsewhere" ? (
                <Text style={styles.deletionBillingWarningText}>
                  {tc("You're already subscribed on another platform. Manage it there.")}
                </Text>
              ) : null}
            </View>
          ) : confirmingDeletion && deletionBillingCheck === "unknown" ? (
            <View style={styles.deletionBillingWarning}>
              <Text style={styles.deletionBillingWarningText}>
                {tc(
                  "We could not verify whether GoGoPass billing is active. Account deletion does not cancel a store or web subscription; check GoGoPass before continuing.",
                )}
              </Text>
              {isGoGoPassEnabled() ? (
                <Link asChild href="/membership">
                  <Pressable
                    accessibilityRole="link"
                    style={styles.subscriptionButton}
                  >
                    <Text style={styles.subscriptionButtonText}>
                      {tc("Check GoGoPass before deleting")}
                    </Text>
                  </Pressable>
                </Link>
              ) : deletionManageLink.kind === "link" ? (
                <Pressable
                  accessibilityRole="link"
                  onPress={() => {
                    void Linking.openURL(deletionManageLink.url);
                  }}
                  style={styles.subscriptionButton}
                >
                  <Text style={styles.subscriptionButtonText}>
                    {tc("Check GoGoPass before deleting")}
                  </Text>
                </Pressable>
              ) : deletionManageLink.kind === "elsewhere" ? (
                <Text style={styles.deletionBillingWarningText}>
                  {tc("You're already subscribed on another platform. Manage it there.")}
                </Text>
              ) : null}
            </View>
          ) : null}
          {confirmingDeletion ? (
            <TextInput
              accessibilityLabel={tc("Type DELETE to confirm")}
              autoCapitalize="characters"
              autoCorrect={false}
              onChangeText={setDeletionConfirmText}
              placeholder={tc("Type DELETE to confirm")}
              placeholderTextColor={colors.placeholder}
              style={styles.pdpaConfirmInput}
              value={deletionConfirmText}
            />
          ) : null}
          <Pressable
            accessibilityRole="button"
            accessibilityState={{
              disabled:
                deletionPending ||
                deletionCheckPending ||
                !sectionReady ||
                !deletionConfirmed,
            }}
            disabled={
              deletionPending ||
              deletionCheckPending ||
              !sectionReady ||
              !deletionConfirmed
            }
            onPress={() => void requestAccountDeletion()}
            style={[
              styles.pdpaDangerButton,
              confirmingDeletion && !deletionConfirmed
                ? styles.pdpaDangerButtonDisabled
                : null,
            ]}
          >
            <Text style={styles.pdpaDangerButtonText}>
              {tc(
                confirmingDeletion
                  ? "Permanently delete my account"
                  : deletionCheckPending
                    ? "Checking subscription status…"
                    : "Request account deletion",
              )}
            </Text>
          </Pressable>
          <Text style={styles.pdpaFootnote}>
            {tc(
              "Some records may be anonymized instead of deleted where the law requires retention.",
            )}
          </Text>
        </View>
      </View>
    </View>
  );
}

function createAccountSettingsScreenStyles(colors: ThemeColors) {
  return StyleSheet.create({
    surface: {
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderRadius: 24,
      borderWidth: 1,
      boxShadow: shadows.cardCss,
      overflow: "hidden",
      width: "100%",
    },
    accountSettingsSurfaceSpacing: {
      marginTop: 8,
    },
    topBar: {
      alignItems: "center",
      backgroundColor: colors.card,
      borderBottomColor: colors.border,
      borderBottomWidth: 1,
      flexDirection: "row",
      gap: spacing.sm,
      minHeight: 48,
      paddingHorizontal: 12,
      paddingVertical: 10,
    },
    topBarTitle: {
      color: colors.accent,
      fontFamily: typography.family,
      fontSize: 20,
      fontWeight: "600",
    },
    /**
     * Reading width only. Spacing is the frame's — 24 between cards, 16 around the edge
     * (founder call 2026-08-14, pinned by `subpage-content-rhythm`). This page used to
     * carry its own 40/12/16/34 here, which is how six sub-pages ended up with five
     * different rhythms.
     */
    content: {
      maxWidth: 696,
      width: "100%",
    },
    section: {
      gap: spacing.md,
    },
    /**
     * The framed variant of `section`, matching ProfileInfoPanel's `linkSectionCard`.
     *
     * A SEPARATE style rather than card properties on `section` itself: that one is
     * shared with Change Password, Subscription and Community, so framing it there
     * would frame all four at once. Sections opt in as the founder asks for them.
     */
    sectionCard: {
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderRadius: 24,
      borderWidth: 1,
      gap: spacing.md,
      padding: spacing.lg,
    },
    sectionTitle: sectionHeaderStyle(colors),
    subscriptionCard: {
      borderColor: colors.border,
      borderRadius: radii.md,
      borderWidth: 1,
      gap: 12,
      padding: spacing.md,
    },
    subscriptionDescription: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 15,
      lineHeight: 20,
    },
    subscriptionButton: {
      alignItems: "center",
      backgroundColor: colors.primary,
      borderRadius: radii.chip,
      justifyContent: "center",
      minHeight: 44,
      paddingHorizontal: spacing.md,
      paddingVertical: 8,
      width: "100%",
    },
    subscriptionButtonText: {
      color: colors.onPrimary,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: "600",
    },
    passwordField: {
      backgroundColor: colors.card,
      borderColor: colors.controlLine,
      borderRadius: 12,
      borderWidth: 1,
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: typography.label,
      minHeight: 44,
      paddingHorizontal: spacing.md,
      paddingVertical: 10,
      width: "100%",
    },
    passwordButton: {
      alignItems: "center",
      backgroundColor: colors.primary,
      borderRadius: radii.chip,
      justifyContent: "center",
      minHeight: 44,
      paddingHorizontal: spacing.md,
      paddingVertical: 8,
      width: "100%",
    },
    passwordButtonDisabled: {
      opacity: 0.58,
    },
    subscriptionDisabledNote: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 13,
      lineHeight: 18,
    },
    notificationStack: {
      gap: 8,
    },
    // Coming-soon switches are functionally disabled; dim them so they READ as
    // disabled instead of inviting taps (user report 2026-07-10).
    switchDisabled: {
      opacity: 0.5,
    },
    notificationRow: {
      alignItems: "center",
      borderColor: colors.border,
      borderRadius: radii.md,
      borderWidth: 1,
      flexDirection: "row",
      gap: spacing.sm,
      minHeight: 56,
      paddingHorizontal: spacing.md,
      paddingVertical: 8,
    },
    notificationCopy: {
      alignItems: "center",
      flex: 1,
      flexDirection: "row",
      flexWrap: "wrap",
      gap: 12,
      minWidth: 0,
    },
    notificationLabel: {
      color: colors.muted,
      flexShrink: 1,
      fontFamily: typography.family,
      fontSize: 17,
      minWidth: 0,
    },
    notificationNote: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 13,
      lineHeight: 18,
    },
    pushNotificationRow: {
      borderColor: colors.border,
      borderRadius: radii.md,
      borderWidth: 1,
      gap: spacing.sm,
      padding: spacing.md,
    },
    pushNotificationHeader: {
      alignItems: "center",
      flexDirection: "row",
      gap: spacing.sm,
    },
    pushNotificationCopy: {
      flex: 1,
      gap: 2,
    },
    pushNotificationButton: {
      alignItems: "center",
      alignSelf: "flex-start",
      backgroundColor: colors.primary,
      borderRadius: radii.chip,
      justifyContent: "center",
      minHeight: 44,
      paddingHorizontal: spacing.md,
      paddingVertical: 8,
    },
    pushNotificationButtonText: {
      color: colors.onPrimary,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: "600",
    },
    comingSoonPill: {
      backgroundColor: colors.border,
      borderRadius: radii.chip,
      paddingHorizontal: 10,
      paddingVertical: 2,
    },
    comingSoonText: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 13,
      fontWeight: "500",
    },
    communityGrid: {
      flexDirection: "row",
      flexWrap: "wrap",
      gap: 10,
    },
    communityCard: {
      aspectRatio: 224 / 117,
      borderColor: "rgba(0, 0, 0, 0.12)",
      borderRadius: radii.md,
      borderWidth: 1,
      // No flexGrow: web parity uses fixed grid columns, so a lone last card (e.g. the 13th,
      // Crunch Base) stays one column wide instead of stretching to fill the whole row.
      flexShrink: 1,
      overflow: "hidden",
      width: "47%",
    },
    communityCardDesktop: {
      width: "31%",
    },
    communityCardImage: {
      height: "100%",
      width: "100%",
    },
    pdpaSection: {
      borderTopColor: colors.border,
      borderTopWidth: 1,
      gap: spacing.md,
      paddingTop: spacing.lg,
    },
    pdpaCards: {
      gap: spacing.md,
    },
    pdpaCard: {
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderRadius: radii.md,
      borderWidth: 1,
      gap: 12,
      padding: spacing.md,
    },
    pdpaCardDanger: {
      backgroundColor: colors.warningSoft,
      borderColor: colors.border,
    },
    pdpaCardHeader: {
      alignItems: "center",
      flexDirection: "row",
      gap: spacing.sm,
    },
    pdpaCardTitle: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 17,
      fontWeight: "600",
    },
    pdpaCardBody: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 15,
      lineHeight: 20,
    },
    deletionBillingWarning: {
      backgroundColor: colors.card,
      borderColor: PDPA_DANGER,
      borderRadius: radii.md,
      borderWidth: 1,
      gap: spacing.sm,
      padding: spacing.md,
    },
    deletionBillingWarningText: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: typography.caption,
      fontWeight: "600",
      lineHeight: 19,
    },
    pdpaPrimaryButton: {
      alignItems: "center",
      backgroundColor: colors.primary,
      borderRadius: radii.chip,
      justifyContent: "center",
      minHeight: 44,
      paddingHorizontal: spacing.lg,
      paddingVertical: 10,
      width: "100%",
    },
    pdpaPrimaryButtonText: {
      color: colors.onPrimary,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: "600",
    },
    // #1429 — the typed-DELETE confirmation field.
    pdpaConfirmInput: {
      borderColor: colors.controlLine,
      borderRadius: radii.md,
      borderWidth: 1,
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: typography.label,
      marginBottom: spacing.sm,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm,
    },
    // Dimmed until the word matches, so the button reads as inert rather than
    // broken while the gate is closed.
    pdpaDangerButtonDisabled: { opacity: 0.5 },
    pdpaDangerButton: {
      alignItems: "center",
      backgroundColor: "transparent",
      borderColor: PDPA_DANGER,
      borderRadius: radii.chip,
      borderWidth: 1,
      justifyContent: "center",
      minHeight: 44,
      paddingHorizontal: spacing.lg,
      paddingVertical: 10,
      width: "100%",
    },
    pdpaDangerButtonText: {
      color: PDPA_DANGER,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: "600",
    },
    pdpaFootnote: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 13,
      lineHeight: 18,
      textAlign: "center",
    },
  });
}
