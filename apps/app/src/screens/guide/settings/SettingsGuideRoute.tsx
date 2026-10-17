import { useRouter } from "expo-router";
import { useState } from "react";
import { Linking, Platform } from "react-native";

import { useAccountDataRights } from "@mobile/account/useAccountDataRights";
import { useNotificationSettings } from "@mobile/account/useNotificationSettings";
import { maskEmailForDisplay } from "@mobile/auth/maskEmail";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { PushPermissionPrimer } from "@mobile/components/PushPermissionPrimer";
import { useSignOutEverywhere } from "@mobile/components/SignOutEverywhereSection";
import { isGoGoPassEnabled } from "@mobile/config/featureFlags";
import { useLocale } from "@mobile/i18n/LocaleProvider";
import { isSupportedLocale } from "@mobile/i18n/locales";
import { sessionMembershipMarket } from "@mobile/i18n/regionCatalogFilter";
import { resolveRegionPickerOption } from "@mobile/i18n/regionPickerOptions";
import { useCopy } from "@mobile/i18n/useCopy";
import { useRegionPickerOptions } from "@mobile/i18n/useRegionPickerOptions";
import { useTheme } from "@mobile/theme/ThemeProvider";

import { DeleteAccountGuide, type DeleteAccountGuideProps } from "./DeleteAccountGuide";
import { SETTINGS_GUIDE_COPY as COPY } from "./settingsGuideCopy";
import { communityItems, deletionDateWords, emailRowState, languageValue, pushRowState } from "./settingsGuideModel";
import { SettingsGuide } from "./SettingsGuide";
import { DownloadSheet } from "./SettingsGuideSheets";

/**
 * Account Settings look A and the delete steps on the real /language page:
 * today's language, country, display, notification, sign-out-everywhere,
 * export and deletion rules (the hooks today's page uses), today's destinations.
 */
export function SettingsGuideRoute() {
  const router = useRouter();
  const tc = useCopy();
  const { locale, region, setLocale, setRegion } = useLocale();
  const { options: regionOptions } = useRegionPickerOptions();
  const session = useMobileSessionSnapshot();
  const membershipMarket = sessionMembershipMarket(session);
  const { preference, setPreference } = useTheme();
  const notifications = useNotificationSettings();
  const rights = useAccountDataRights({
    deletionScheduled: tc(COPY.deleteScheduled),
    exportSent: (email) => (email ? tc(COPY.exportSent, { email }) : tc(COPY.exportSentNoEmail)),
  });
  const signOut = useSignOutEverywhere();
  const [downloadOpen, setDownloadOpen] = useState(false);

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
            ? () => void Linking.openURL(manageLink.url)
            : null,
      }
    : null;

  const page = rights.confirmingDeletion ? (
    <DeleteAccountGuide
      onBack={rights.closeDeletion}
      onCancel={rights.closeDeletion}
      onDelete={() => void rights.requestAccountDeletion()}
      onDownload={() => setDownloadOpen(true)}
      onText={rights.setDeletionConfirmText}
      pass={pass}
      pending={rights.deletionPending}
      text={rights.deletionConfirmText}
    />
  ) : (
    <SettingsGuide
      community={communityItems()}
      country={{
        flag: activeRegion?.flag ?? "",
        locked: Boolean(membershipMarket),
        onPick: setRegion,
        options: regionOptions.map((option) => ({ flag: option.flag, label: option.label, value: option.code })),
        picked: region,
        value: activeRegion?.label ?? shownRegion,
      }}
      deletion={{ checking: rights.deletionCheckPending, onDelete: () => void rights.requestAccountDeletion() }}
      email={{
        ...emailRowState(notifications.preferences.email, notifications.loaded, notifications.pendingChannel !== null),
        onToggle: (next) => void notifications.submitEmailToggle(next),
      }}
      language={{
        onPick: (code) => {
          if (isSupportedLocale(code)) setLocale(code);
        },
        picked: locale,
        value: languageValue(locale),
      }}
      look={{ onPick: setPreference, value: preference }}
      onBack={() => {
        if (router.canGoBack()) router.back();
        else router.replace("/profile" as never);
      }}
      onDownload={() => setDownloadOpen(true)}
      onOpenCommunity={(href) => void Linking.openURL(href)}
      onTerms={() => router.push("/terms-of-service" as never)}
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
          ? { date: deletionDateWords(rights.deletionScheduledFor, locale), onKeep: () => void rights.cancelScheduledDeletion(), pending: rights.cancelPending }
          : null
      }
      signOut={{ onConfirm: signOut.signOutEverywhere, pending: signOut.pending }}
    />
  );

  return (
    <>
      {page}
      {downloadOpen ? (
        <DownloadSheet email={maskedEmail} onCancel={() => setDownloadOpen(false)} onSend={() => void sendExport()} pending={rights.exportPending} />
      ) : null}
      {/* The OS asks only after this in-app primer, and only from here (#2650). */}
      {notifications.showPushPrimer ? (
        <PushPermissionPrimer onCancel={notifications.dismissPushPrimer} onContinue={notifications.confirmPushPrimer} />
      ) : null}
    </>
  );
}
