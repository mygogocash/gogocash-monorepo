import { useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { Linking, Platform } from "react-native";

import { safeHttpUrl } from "@mobile/api/safeHttpUrl";
import { GuideSheetPresence } from "@mobile/design/guide/GuideSheet";
import { closurePayoutNotice } from "@mobile/account/accountClosurePayout";
import type { AccountDataRights, DataRightsWords } from "@mobile/account/useAccountDataRights";
import { useEmailPasswordReset } from "@mobile/account/useEmailPasswordReset";
import { useNotificationSettings } from "@mobile/account/useNotificationSettings";
import { maskEmailForDisplay } from "@mobile/auth/maskEmail";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { useBiometricUnlockSetting } from "@mobile/components/BiometricUnlockSection";
import { optionToOverride } from "@mobile/components/NavigationBarSection";
import { labelForGrant, statusLabel, useOsGrantChecklist } from "@mobile/components/OsGrantChecklistSection";
import { PushPermissionPrimer } from "@mobile/components/PushPermissionPrimer";
import { useSignOutEverywhere } from "@mobile/components/SignOutEverywhereSection";
import { revenueCatCustomerCenterClient } from "@mobile/billing/revenuecatCustomerCenter";
import { useGoGoPassPurchase } from "@mobile/billing/useGoGoPassPurchase";
import { osGrantRowAction } from "@mobile/consent/osGrantChecklist";
import { requestOsGrant } from "@mobile/consent/requestOsGrant";
import { SYSTEM_CONSENT_CHECKLIST_COPY } from "@mobile/consent/systemConsentChecklistCopy";
import { isGoGoPassEnabled, isPushNotificationsEnabled } from "@mobile/config/featureFlags";
import { webAccountSettingsPage } from "@mobile/design/webDesignParity";
import { useToast } from "@mobile/hooks/useToast";
import { useLocale } from "@mobile/i18n/LocaleProvider";
import { isSupportedLocale } from "@mobile/i18n/locales";
import { sessionMembershipMarket } from "@mobile/i18n/regionCatalogFilter";
import { resolveRegionPickerOption } from "@mobile/i18n/regionPickerOptions";
import { useCopy } from "@mobile/i18n/useCopy";
import { useRegionPickerOptions } from "@mobile/i18n/useRegionPickerOptions";
import { useNavDensityPreference } from "@mobile/navigation/NavDensityProvider";
import { CreditCard } from "@mobile/theme/icons";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { goBackOr } from "@mobile/navigation/goBackOr";
import { playHaptic } from "@mobile/lib/hapticMoment";
import { setHapticsEnabled, useHapticsEnabled } from "@mobile/lib/hapticsPreference";

import type { ProfileInfoPasswordActions } from "../profileInfo/ProfileInfoPasswordSheet";
import { DeleteAccountGuide, type DeleteAccountGuideProps } from "./DeleteAccountGuide";
import { SETTINGS_GUIDE_COPY as COPY } from "./settingsGuideCopy";
import { communityItems, deletionDateWords, emailRowState, languageValue, lineRowState, pressGrantRow, promosRowState, pushRowState } from "./settingsGuideModel";
import { SettingsGuide } from "./SettingsGuide";
import { RowSpinner, SettingsList, SettingsRow, ValueCaret } from "./SettingsGuideParts";
import { DownloadSheet } from "./SettingsGuideSheets";

/**
 * Today's Manage subscription button as its own settings card: only where the
 * store's customer center exists (native) and the membership is active. Mounted
 * only there, so web never starts the billing status read (#1665).
 */
function ManageSubscriptionCard() {
  const tc = useCopy();
  const toast = useToast();
  const billing = useGoGoPassPurchase();
  const managing = billing.phase === "managing";
  if (!billing.supportsManageSubscription || billing.status?.isActive !== true) {
    return null;
  }
  const manage = async () => {
    const managed = await billing.manageSubscription();
    if (!managed) toast.show(tc("Could not open subscription management. Please try again."));
  };
  return (
    <SettingsList>
      <SettingsRow
        disabled={managing}
        end={managing ? <RowSpinner /> : <ValueCaret />}
        icon={CreditCard}
        label={tc("Manage subscription")}
        last
        onPress={() => void manage()}
      />
    </SettingsList>
  );
}

/**
 * The drawn page's words for the export and deletion confirmations, in the
 * member's language. The screen passes them to its one useAccountDataRights
 * while this page shows.
 */
export function settingsGuideDataRightsWords(tc: ReturnType<typeof useCopy>): DataRightsWords {
  return {
    deletionScheduled: tc(COPY.deleteScheduled),
    exportSent: (email) => (email ? tc(COPY.exportSent, { email }) : tc(COPY.exportSentNoEmail)),
  };
}

/**
 * Account Settings look A and the delete steps on the real /language page:
 * today's language, country, display, notification, sign-out-everywhere,
 * export and deletion rules (the hooks today's page uses), today's destinations.
 * The export and deletion state comes from the screen (`rights`), which keeps
 * it when the width crosses the desktop line and today's page takes over. So
 * does the change-password pop-up (D3, the founder, 12 Dec 2026): the screen
 * runs its actions and draws it above the switch, and this page's row opens it.
 */
export function SettingsGuideRoute({
  changePassword,
  onChangePassword,
  rights,
}: {
  /** Change password is Personal Information's pop-up (owner, 2026-10-16), one design for both pages. Null: no change row; the reset link shows instead where it can. */
  changePassword: ProfileInfoPasswordActions | null;
  onChangePassword(): void;
  rights: AccountDataRights;
}) {
  const router = useRouter();
  const { locale, region, setLocale, setRegion } = useLocale();
  const { options: regionOptions } = useRegionPickerOptions();
  const session = useMobileSessionSnapshot();
  const membershipMarket = sessionMembershipMarket(session);
  const { preference, setPreference } = useTheme();
  const hapticsOn = useHapticsEnabled();
  const notifications = useNotificationSettings();
  const channelPending = notifications.pendingChannel !== null;
  const lineRow = lineRowState(notifications.preferences.line, notifications.loaded, channelPending);
  const signOut = useSignOutEverywhere();
  const [downloadOpen, setDownloadOpen] = useState(false);
  // Today's page parts the drawing left out (owner, 2026-10-18), on today's hooks.
  const resetPassword = useEmailPasswordReset();
  const biometric = useBiometricUnlockSetting();
  const grants = useOsGrantChecklist();
  const refreshGrants = grants.refresh;
  // The push opt-in changes the notifications grant; re-read so its row follows.
  useEffect(() => {
    if (notifications.pushStatus !== "loading") void refreshGrants();
  }, [notifications.pushStatus, refreshGrants]);
  const { override: navDensity, setOverride: setNavDensity } = useNavDensityPreference();
  const navCopy = webAccountSettingsPage.navigation;
  const navOptions = navCopy.options.map((option) => ({ label: option.label, value: option.id }));
  const navPicked = String(navDensity);

  const sessionEmail = typeof session?.email === "string" ? session.email.trim() : "";
  const maskedEmail = sessionEmail ? maskEmailForDisplay(sessionEmail) : null;
  const shownRegion = membershipMarket ?? region;
  const activeRegion = resolveRegionPickerOption(regionOptions, shownRegion);
  const push = pushRowState(notifications.pushStatus, Platform.OS === "web");

  const sendExport = async () => {
    await rights.submitExportRequest();
    setDownloadOpen(false);
  };

  // A deletion the member pays GoGoPass for, or one whose billing could not be checked while GoGoPass is
  // in this app, gets the box; everyone else sees the page as drawn without it.
  const showPass =
    rights.deletionBillingCheck === "active" || (rights.deletionBillingCheck === "unknown" && isGoGoPassEnabled());
  const manageLink = rights.deletionManageLink;
  const pass: DeleteAccountGuideProps["pass"] = showPass
    ? {
        elsewhere: !isGoGoPassEnabled() && manageLink.kind === "elsewhere",
        onManage: isGoGoPassEnabled()
          ? () => router.push("/membership" as never)
          : manageLink.kind === "link"
            ? () => {
                const safeUrl = safeHttpUrl(manageLink.url);
                if (safeUrl) void Linking.openURL(safeUrl).catch(() => undefined);
              }
            : null,
      }
    : null;

  // A deletion already set wins over a delete step opened on the wide page and
  // not sent: Keep account must stay in reach (#9044 review). Without one, the
  // step and its typed word carry across the desktop line as before.
  const page = rights.confirmingDeletion && !rights.deletionScheduledFor ? (
    <DeleteAccountGuide
      closure={closurePayoutNotice(rights.closurePayout)}
      downloadPending={rights.exportPending}
      onBack={rights.closeDeletion}
      onCancel={rights.closeDeletion}
      onDelete={() => void rights.requestAccountDeletion()}
      onDownload={() => setDownloadOpen(true)}
      onText={rights.setDeletionConfirmText}
      onWithdrawFirst={() => router.push("/withdraw" as never)}
      pass={pass}
      pending={rights.deletionPending}
      text={rights.deletionConfirmText}
    />
  ) : (
    <SettingsGuide
      biometric={biometric.available ? { on: biometric.enabled, onToggle: (next) => void biometric.onToggle(next), pending: biometric.pending } : null}
      community={communityItems()}
      country={{
        flag: activeRegion?.flag ?? "",
        locked: Boolean(membershipMarket),
        onPick: setRegion,
        options: regionOptions.map((option) => ({ flag: option.flag, label: option.label, value: option.code })),
        picked: region,
        value: activeRegion?.label ?? shownRegion,
      }}
      deletion={{
        checking: rights.deletionCheckPending,
        // Keep can end the step while a deletion's sign-out runs; a new step
        // would belong to that sign-out, so the row waits for it (#9050 review).
        disabled: rights.deletionPending,
        onDelete: () => void rights.requestAccountDeletion(),
      }}
      downloadPending={rights.exportPending}
      email={{
        ...emailRowState(notifications.preferences.email, notifications.loaded, channelPending),
        onToggle: (next) => void notifications.submitEmailToggle(next),
      }}
      hapticFeedback={Platform.OS === "web" ? null : { on: hapticsOn, onToggle: (next) => void setHapticsEnabled(next) }}
      language={{
        onPick: (code) => {
          if (isSupportedLocale(code)) setLocale(code);
        },
        picked: locale,
        value: languageValue(locale),
      }}
      line={lineRow ? { ...lineRow, onToggle: (next) => void notifications.submitLineToggle(next) } : null}
      look={{ onPick: setPreference, value: preference }}
      membership={
        isGoGoPassEnabled()
          ? {
              manage: revenueCatCustomerCenterClient.supportsCustomerCenter ? <ManageSubscriptionCard /> : null,
              onOpen: () => router.push("/membership" as never),
            }
          : null
      }
      navigation={{
        onPick: (value) => {
          const option = navCopy.options.find((candidate) => candidate.id === value);
          if (option) setNavDensity(optionToOverride(option.id));
        },
        options: navOptions,
        picked: navPicked,
        value: navOptions.find((option) => option.value === navPicked)?.label ?? navOptions[0].label,
      }}
      onBack={() => goBackOr(router, "/profile")}
      onChangePassword={onChangePassword}
      onDownload={() => setDownloadOpen(true)}
      onOpenCommunity={(href) => {
        const safeUrl = safeHttpUrl(href);
        if (safeUrl) void Linking.openURL(safeUrl).catch(() => undefined);
      }}
      onTerms={() => router.push("/terms-of-service" as never)}
      password={
        changePassword
          ? { kind: "change", actions: changePassword }
          : resetPassword.visible
            ? { kind: "reset", onSend: () => void resetPassword.send(), pending: resetPassword.pending }
            : null
      }
      permissions={{
        onPress: (id) => {
          const row = grants.rows.find((candidate) => candidate.id === id);
          if (!row) return;
          pressGrantRow(row, {
            ask: (grant) => {
              playHaptic("primaryPress");
              void requestOsGrant(grant).then(refreshGrants);
            },
            askPush: () => void notifications.submitPushEnable(),
            openSettings: (target) => void grants.openRowSettings(target),
          });
        },
        rows: grants.loaded
          ? grants.rows.map((row) => ({
              action: osGrantRowAction(row),
              hint: row.showTrackingHint ? SYSTEM_CONSENT_CHECKLIST_COPY.trackingHint : null,
              id: row.id,
              label: labelForGrant(row.id),
              // Said the way the phone switch above says it when push is not in this build.
              status: row.id === "notifications" && row.status === "unavailable" && !isPushNotificationsEnabled() ? COPY.pushNotInBuild : statusLabel(row.status),
            }))
          : [],
      }}
      promos={{
        ...promosRowState(notifications.preferences.marketingInApp, notifications.loaded, channelPending),
        onToggle: (next) => void notifications.submitPromosToggle(next),
      }}
      push={{
        ...push,
        onPress: () => {
          if (push.action === "enable") void notifications.submitPushEnable();
          else if (push.action === "disable") void notifications.submitPushDisable();
          else if (push.action === "openSettings") void notifications.openPushSettings();
        },
      }}
      scheduled={
        rights.deletionScheduledFor
          ? { date: deletionDateWords(rights.deletionScheduledFor, locale), disabled: rights.deletionSending, onKeep: () => void rights.cancelScheduledDeletion(), pending: rights.cancelPending }
          : null
      }
      signOut={{ onConfirm: signOut.signOutEverywhere, pending: signOut.pending }}
    />
  );

  return (
    <>
      {page}
      <GuideSheetPresence>{downloadOpen ? (
        <DownloadSheet email={maskedEmail} onCancel={() => setDownloadOpen(false)} onSend={() => void sendExport()} pending={rights.exportPending} />
      ) : null}</GuideSheetPresence>
      {/* The OS asks only after this in-app primer, and only from here (#2650). */}
      <GuideSheetPresence>{notifications.showPushPrimer ? (
        <PushPermissionPrimer onCancel={notifications.dismissPushPrimer} onContinue={notifications.confirmPushPrimer} />
      ) : null}</GuideSheetPresence>
    </>
  );
}
