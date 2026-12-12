import {
  Bell as BellIcon,
  Download as DownloadIcon,
  Mail as MailIcon,
  Trash as TrashIcon,
} from "@mobile/theme/icons";
import { goGoPassDeletionWarning } from "@mobile/account/storeBillingCopy";
import { Text, TextInput } from "@mobile/theme/AppText";
import { Link } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { safeHttpUrl } from "@mobile/api/safeHttpUrl";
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
import { HapticsSection } from "@mobile/components/HapticsSection";
import { SignOutEverywhereSection } from "@mobile/components/SignOutEverywhereSection";
import { LanguageRegionSection } from "@mobile/components/LanguageRegionSection";
import { LineAppIcon } from "@mobile/components/LineAppIcon";
import { MotionPressable } from "@mobile/components/MotionPressable";
import { OsGrantChecklistSection } from "@mobile/components/OsGrantChecklistSection";
import { isDesignMixOn } from "@mobile/design/designMix";
import {
  SettingsGuideRoute,
  settingsGuideDataRightsWords,
} from "@mobile/screens/guide/settings/SettingsGuideRoute";
import { GuideSheetPresence } from "@mobile/design/guide/GuideSheet";
import { ProfileInfoPasswordSheet } from "@mobile/screens/guide/profileInfo/ProfileInfoPasswordSheet";
import { PROFILE_INFO_GUIDE_COPY } from "@mobile/screens/guide/profileInfo/profileInfoGuideCopy";
import { useProfileInfoPassword } from "@mobile/screens/guide/profileInfo/useProfileInfoPassword";
import { openAppSettings } from "@mobile/lib/openAppSettings";
import { getSharedMobileApiClient } from "@mobile/api/sharedClient";
import { resolveMobileSessionIdentity } from "@mobile/auth/session";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { useEmailPasswordReset } from "@mobile/account/useEmailPasswordReset";
import {
  CLOSURE_PAYOUT_COPY,
  closurePayoutNotice,
} from "@mobile/account/accountClosurePayout";
import {
  type AccountDataRights,
  useAccountDataRights,
} from "@mobile/account/useAccountDataRights";
import { getMobileEnv } from "@mobile/config/env";
import { useCopy, useCopyLine } from "@mobile/i18n/useCopy";
import { useLocale } from "@mobile/i18n/LocaleProvider";
import {
  toastErrorMessages,
  userErrorMessageFromUnknown,
} from "@mobile/i18n/toastMessages";
import { useToast } from "@mobile/hooks/useToast";
import { revenueCatCustomerCenterClient } from "@mobile/billing/revenuecatCustomerCenter";
import { useGoGoPassPurchase } from "@mobile/billing/useGoGoPassPurchase";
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

export function CustomerAccountSettingsScreen() {
  const styles = useThemedStyles(createAccountSettingsScreenStyles);
  const tc = useCopy();
  const { width } = useWindowDimensions();
  // Design mix (owner, 2026-10-17): phones get Account Settings look A and the
  // drawn delete steps; wide screens keep this page.
  const guide =
    width < mobileShellLayout.desktopBreakpoint &&
    isDesignMixOn("guideAccountSettings");
  // Slice 1.4: export and deletion have one owner here, above the width
  // switch. Crossing the desktop line swaps the page under it, so a typed
  // DELETE, an open confirm step and a request in flight stay. Each page
  // keeps its own confirmation words.
  const rights = useAccountDataRights(
    guide ? settingsGuideDataRightsWords(tc) : undefined,
  );
  // A crossing used to remount the section, which repeated a profile read that
  // had failed. The section has one owner now, so the crossing asks for that
  // retry itself; a read that worked is not repeated (#9044 review).
  const { retryDeletionStateRead } = rights;
  useEffect(() => {
    retryDeletionStateRead();
  }, [guide, retryDeletionStateRead]);
  // D3 (the founder, 12 Dec 2026): "Above the layout switch, keep typing." Both
  // pages open the same change-password pop-up, so it has one owner here too:
  // its actions, whether it is open, and the pop-up, drawn after the page.
  // Crossing the desktop line swaps the page, not the pop-up, so an open
  // pop-up, what is typed in it and a save on its way stay. The swap used to
  // look for the password owner again, so `guide` asks the hook to, after a
  // look that found nobody.
  const session = useMobileSessionSnapshot();
  const changePassword = useProfileInfoPassword(session, guide);
  const [passwordOpen, setPasswordOpen] = useState(false);
  const openPassword = () => setPasswordOpen(true);
  const page = guide ? (
    <SettingsGuideRoute changePassword={changePassword} onChangePassword={openPassword} rights={rights} />
  ) : (
    // Password + notification fields make this page keyboard-aware.
    <ProfileSubPageFrame
      contentStyle={styles.content}
      keyboardAware
      title={tc(webAccountSettingsPage.title)}
    >
      <LanguageRegionSection />
      <AppearanceSection />
      <NavigationBarSection />
      {/* Owner, 2026-10-22: how this phone feels, beside how it looks. Absent on web. */}
      <HapticsSection />
      {changePassword ? <ChangePasswordSection onOpen={openPassword} /> : null}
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
      <PdpaDataRightsSection rights={rights} />
      {/* Owner placement 2026-08-15. Last on purpose: the terms are what the settings
          above are governed by, so the card closes the page rather than interrupting a
          run of controls. */}
      <ShortcutCardGroup cards={["terms"]} />
    </ProfileSubPageFrame>
  );
  return (
    <>
      {page}
      <GuideSheetPresence>
        {passwordOpen && changePassword ? (
          <ProfileInfoPasswordSheet
            actions={changePassword}
            onClose={() => setPasswordOpen(false)}
          />
        ) : null}
      </GuideSheetPresence>
    </>
  );
}

// Self-service password change for members who signed in with email/password.
// Hidden for phone/social-only accounts (no credential to change) and in
// fixtures mode. It asks for the current password first at every width
// (slice 1.4 triage D4, 11 Dec 2026): the button opens the pop-up the phone's
// settings page opens, on the same hook, so step 1 signs in again with the
// current password and step 2 sets the new one. The one-step card that set a
// new password without the current one is gone. The screen runs that hook and
// draws the pop-up above its width switch (D3), so this button only opens it.
function ChangePasswordSection({ onOpen }: { onOpen(): void }) {
  const styles = useThemedStyles(createAccountSettingsScreenStyles);
  const tc = useCopy();

  return (
    <View style={styles.section}>
      <Text style={styles.sectionTitle}>{tc("Password")}</Text>
      <View style={styles.subscriptionCard}>
        <Text style={styles.subscriptionDescription}>
          {tc("Change the password you use to sign in with email.")}
        </Text>
        <Pressable
          accessibilityRole="button"
          onPress={onOpen}
          style={styles.passwordButton}
        >
          <Text style={styles.subscriptionButtonText}>
            {tc(PROFILE_INFO_GUIDE_COPY.passwordTitle)}
          </Text>
        </Pressable>
      </View>
    </View>
  );
}

function ResetPasswordViaEmailSection() {
  const styles = useThemedStyles(createAccountSettingsScreenStyles);
  const tc = useCopy();
  const reset = useEmailPasswordReset();
  const pending = reset.pending;

  if (!reset.visible) {
    return null;
  }

  const submit = reset.send;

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
// policy, 2026-07-11): a confirm step with a typed DELETE POSTs
// /user/account-deletion — the backend schedules a 30-day anonymizing purge
// (cancellable within the window) — then the session signs out. The rules live
// in useAccountDataRights, which the screen owns so both widths share them.
function PdpaDataRightsSection({ rights }: { rights: AccountDataRights }) {
  const styles = useThemedStyles(createAccountSettingsScreenStyles);
  const { colors } = useTheme();
  const tc = useCopy();
  const { locale } = useLocale();
  const copyLine = useCopyLine();
  const {
    cancelPending,
    cancelScheduledDeletion,
    closeDeletion,
    closurePayout,
    confirmingDeletion,
    deletionBillingCheck,
    deletionCheckPending,
    deletionConfirmText,
    deletionConfirmed,
    deletionManageLink,
    deletionPending,
    deletionScheduledFor,
    deletionSending,
    exportPending,
    requestAccountDeletion,
    sectionReady,
    setDeletionConfirmText,
    submitExportRequest,
  } = rights;
  // This page links the verified management URL when the server sent one.
  const deletionManagementUrl =
    deletionManageLink.kind === "link" ? deletionManageLink.url : null;

  // #3113 decision 17: the balance box shows only inside the confirm step.
  const closureNotice = confirmingDeletion
    ? closurePayoutNotice(closurePayout)
    : null;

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
            {/* Waits for a deletion request's answer (#9048 review). */}
            <Pressable
              accessibilityRole="button"
              accessibilityState={{
                disabled: cancelPending || deletionSending,
              }}
              disabled={cancelPending || deletionSending}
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
                {/* iOS never names Google Play (App Review 2.3.10, #5116). */}
                {tc(goGoPassDeletionWarning(Platform.OS))}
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
              ) : deletionManagementUrl ? (
                <Pressable
                  accessibilityRole="link"
                  onPress={() => {
                    const safeUrl = safeHttpUrl(deletionManagementUrl);
                    if (safeUrl) {
                      void Linking.openURL(safeUrl).catch(() => undefined);
                    }
                  }}
                  style={styles.subscriptionButton}
                >
                  <Text style={styles.subscriptionButtonText}>
                    {tc("Manage subscription before deleting")}
                  </Text>
                </Pressable>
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
              ) : deletionManagementUrl ? (
                <Pressable
                  accessibilityRole="link"
                  onPress={() => {
                    const safeUrl = safeHttpUrl(deletionManagementUrl);
                    if (safeUrl) {
                      void Linking.openURL(safeUrl).catch(() => undefined);
                    }
                  }}
                  style={styles.subscriptionButton}
                >
                  <Text style={styles.subscriptionButtonText}>
                    {tc("Check GoGoPass before deleting")}
                  </Text>
                </Pressable>
              ) : null}
            </View>
          ) : null}
          {closureNotice ? (
            <View
              style={styles.deletionBillingWarning}
              testID="deletion-closure-payout"
            >
              {closureNotice.title ? (
                <Text style={styles.pdpaCardTitle}>
                  {copyLine(closureNotice.title)}
                </Text>
              ) : null}
              <Text style={styles.deletionBillingWarningText}>
                {copyLine(closureNotice.body)}
              </Text>
              {closureNotice.withdrawFirst ? (
                <Link asChild href="/withdraw">
                  <Pressable
                    accessibilityRole="link"
                    style={styles.subscriptionButton}
                  >
                    <Text style={styles.subscriptionButtonText}>
                      {tc(CLOSURE_PAYOUT_COPY.withdrawFirst)}
                    </Text>
                  </Pressable>
                </Link>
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
                cancelPending ||
                deletionCheckPending ||
                !sectionReady ||
                !deletionConfirmed,
            }}
            disabled={
              deletionPending ||
              cancelPending ||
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
          {confirmingDeletion ? (
            // Leaves the step without deleting, as the phone's Cancel does: a
            // step carried over from the phone has no other way out here
            // (#9044 review). Inert once the deletion is on its way.
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ disabled: deletionPending }}
              disabled={deletionPending}
              onPress={closeDeletion}
              style={[styles.pdpaDangerButton, styles.pdpaCancelButton]}
            >
              <Text
                style={[
                  styles.pdpaDangerButtonText,
                  styles.pdpaCancelButtonText,
                ]}
              >
                {tc("Cancel")}
              </Text>
            </Pressable>
          ) : null}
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
    // The confirm step's way out: drawn over the delete button's own styles
    // (its shape and size), in quiet ink.
    pdpaCancelButton: { borderColor: colors.controlLine },
    pdpaCancelButtonText: { color: colors.ink },
    pdpaFootnote: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 13,
      lineHeight: 18,
      textAlign: "center",
    },
  });
}
