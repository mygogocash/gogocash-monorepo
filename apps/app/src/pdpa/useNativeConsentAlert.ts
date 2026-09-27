// Native first-run PDPA consent as the OS alert — the React half.
//
// OWNER DECISION 2026-09-27: on iOS and Android the analytics consent is the
// OS-native alert (RN core Alert.alert) with "Allow analytics" / "Essential
// only" / "Privacy Notice", shown after the first Home load. Web keeps the
// in-app banner byte-identical, and react-native-web's Alert.alert is a no-op
// anyway, so this hook does nothing on web.
//
// Rules (see nativeConsentAlert.ts for the pure pieces):
// - Present only on a focused Home whose first load has settled, once consent
//   storage is hydrated (policy-stale records cleared FIRST, then the dismissed
//   flag read) — re-read on EVERY focus before anything presents — and never
//   while the app-open popup or the Terms notice is up.
// - Allow / Essential only: record the audit row, then save, then mark the
//   prompt dismissed. A failed (or timed-out) save never dismisses: a second
//   alert says so — presented under the same focused, unblocked Home rule as
//   the prompt, since the member may have moved on while the POST was in
//   flight — "Try again" asks again, and "Not now" leaves the choice pending (analytics
//   stays off) and keeps the prompt away until the next session, so Home is
//   never locked while offline or while /pdpa/consent is failing.
// - Privacy Notice: records nothing, opens /privacy-notice, and asks again the
//   next time Home is focused.
// - Android dialog is non-cancelable; the defensive onDismiss leaves the
//   decision pending (asked again on the next focus).
// - A deep-link launch that never reaches Home is never asked, so analytics
//   stays off (fail closed) until it does.
// - Never reads or requests ATT: that system prompt stays in front of the
//   rewarded-ad Watch only.
// - Dark/light: `userInterfaceStyle` carries the app's theme preference, but
//   RN applies it on iOS only (react-native 0.88 Libraries/Alert/Alert.js
//   builds Android's DialogOptions without it). Android's AlertDialog follows
//   the SYSTEM night mode, so an in-app Dark preference on a light-system
//   Android device shows a light dialog. Known and accepted — not faked here.

import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { Alert, Platform } from "react-native";
import { useFocusEffect, useRouter } from "expo-router";

import { reportReferralStep } from "@mobile/auth/referralStep";
import { getMobileEnv } from "@mobile/config/env";
import { useCopy } from "@mobile/i18n/useCopy";
import { useTheme } from "@mobile/theme/ThemeProvider";

import { resolveConsentPolicyHref } from "./consentBannerCopy";
import {
  acceptAnalyticsConsent,
  type NativeConsentOS,
  rejectNonEssentialConsent,
} from "./consentDecision";
import {
  isConsentPromptBlocked,
  useConsentPromptBlocked,
} from "./consentPromptBlockers";
import {
  initConsentStoreAsync,
  readCookieConsentDismissed,
  writeCookieConsentDismissed,
} from "./cookieConsentStorage";
import {
  claimNativeConsentAlert,
  claimNativeConsentSaveFailedAlert,
  consumeNativeConsentShownReport,
  getNativeConsentAlertPhase,
  type NativeConsentAlertChoice,
  orderNativeConsentAlertButtons,
  resolveNativeConsentAlertCopy,
  setNativeConsentAlertPhase,
  shouldPresentNativeConsentAlert,
  subscribeNativeConsentAlertPhase,
} from "./nativeConsentAlert";

/** Storage hydration first, so a policy-stale record is cleared before the dismissed read. */
async function readDecidedAfterHydration(): Promise<boolean> {
  await initConsentStoreAsync();
  return readCookieConsentDismissed();
}

export function useNativeConsentAlert({
  homeSettled,
}: {
  homeSettled: boolean;
}): void {
  const os = Platform.OS;
  const isNative = os === "ios" || os === "android";
  const tc = useCopy();
  const router = useRouter();
  const { resolved: colorScheme } = useTheme();
  const blocked = useConsentPromptBlocked();
  const phase = useSyncExternalStore(
    subscribeNativeConsentAlertPhase,
    getNativeConsentAlertPhase,
    getNativeConsentAlertPhase,
  );
  const [dismissed, setDismissed] = useState(false);
  const [focused, setFocused] = useState(false);
  // Bumped on every focus, so the dismissed flag is re-read after the member
  // comes back (a Privacy Center save while away also counts as a decision).
  const [focusCount, setFocusCount] = useState(0);
  // The focus whose re-read has finished. Nothing presents until it catches up
  // with `focusCount`: on a refocus the old `dismissed` is stale, and
  // presenting on it would re-ask a member who just chose in the Privacy Center.
  const [readForFocus, setReadForFocus] = useState(0);
  const hydrated = focusCount > 0 && readForFocus === focusCount;

  useFocusEffect(
    useCallback(() => {
      setFocused(true);
      setFocusCount((count) => count + 1);
      return () => setFocused(false);
    }, []),
  );

  useEffect(() => {
    if (!isNative || focusCount === 0) return;
    let active = true;
    void readDecidedAfterHydration().then((decided) => {
      if (!active) return;
      setDismissed(decided);
      setReadForFocus(focusCount);
      // Back from the Privacy Notice (or an Android dismiss): ask again — but
      // only after the re-read, so a choice made on the Privacy Center while
      // away is honoured instead of re-asked. The same re-read retires a
      // pending save-failure alert once a decision is on record.
      const current = getNativeConsentAlertPhase();
      if (current === "awaiting-return") {
        setNativeConsentAlertPhase(decided ? "resolved" : "idle");
      } else if (current === "save-failed" && decided) {
        setNativeConsentAlertPhase("resolved");
      }
    });
    return () => {
      active = false;
    };
  }, [focusCount, isNative]);

  useEffect(() => {
    if (
      !shouldPresentNativeConsentAlert({
        os,
        hydrated,
        dismissed,
        homeSettled,
        focused,
        phase,
        // The live set as well as this render's snapshot: an overlay inside
        // Home (the app-open popup, the guest sheet) that starts reporting in
        // the same commit runs its effect before this one, so the snapshot
        // still says "clear" while the overlay is already on screen.
        blocked: blocked || isConsentPromptBlocked(),
      })
    ) {
      return;
    }
    const nativeOS = os as NativeConsentOS;
    const copy = resolveNativeConsentAlertCopy(nativeOS);
    const userInterfaceStyle = colorScheme === "dark" ? "dark" : "light";

    // The save-failure follow-up waits for the same focused, unblocked Home as
    // the prompt: the prompt closed on the tap, so by the time the failed POST
    // answers the member may be on /login, or the app-open popup may be up.
    if (getNativeConsentAlertPhase() === "save-failed") {
      if (!claimNativeConsentSaveFailedAlert()) return;
      // The answer was not saved, so nothing changed locally: on a first run
      // analytics stays off (fail closed). "Not now" is the way out when the
      // network is down or /pdpa/consent is failing: without it, every retry
      // fails the same way and Home is locked behind a non-cancelable alert.
      const deferToNextSession = () => setNativeConsentAlertPhase("deferred");
      Alert.alert(
        tc(copy.title),
        tc(copy.saveFailed),
        // Android maps the LAST button to positive and iOS draws it on the
        // right, so Try again is the primary action on both.
        [
          { text: tc(copy.notNow), style: "default", onPress: deferToNextSession },
          {
            text: tc(copy.retry),
            style: "default",
            onPress: () => setNativeConsentAlertPhase("idle"),
          },
        ],
        {
          cancelable: false,
          userInterfaceStyle,
          // Android only fires this for a cancelable dialog. If a device
          // dismisses it anyway, treat it as "Not now": never loop the alert.
          onDismiss: deferToNextSession,
        },
      );
      return;
    }

    if (!claimNativeConsentAlert()) return;

    if (consumeNativeConsentShownReport()) {
      // The invited friend reached the consent prompt — every later funnel step
      // is measured against this one. Reports nothing without an invitation.
      reportReferralStep({ apiUrl: getMobileEnv().apiUrl, step: "consent_shown" });
    }

    const decide = (record: (os: NativeConsentOS) => Promise<boolean>) => {
      setNativeConsentAlertPhase("saving");
      void (async () => {
        let saved = false;
        try {
          saved = await record(nativeOS);
        } catch {
          saved = false;
        }
        if (!saved) {
          // Presented by this effect once Home is focused and unblocked.
          setNativeConsentAlertPhase("save-failed");
          return;
        }
        await writeCookieConsentDismissed();
        setDismissed(true);
        setNativeConsentAlertPhase("resolved");
      })();
    };

    const onChoice: Record<NativeConsentAlertChoice, () => void> = {
      allow: () => decide(acceptAnalyticsConsent),
      essential: () => decide(rejectNonEssentialConsent),
      privacyNotice: () => {
        // Reading the notice is not a decision: nothing is recorded, and the
        // prompt comes back when Home is focused again.
        setNativeConsentAlertPhase("awaiting-return");
        router.push(resolveConsentPolicyHref(nativeOS) as never);
      },
    };

    const buttons = orderNativeConsentAlertButtons(nativeOS, {
      allow: tc(copy.allow),
      essentialOnly: tc(copy.essentialOnly),
      privacyNotice: tc(copy.privacyNotice),
    }).map((button) => ({
      text: button.text,
      style: button.style,
      onPress: onChoice[button.choice],
    }));

    Alert.alert(tc(copy.title), tc(copy.message), buttons, {
      cancelable: false,
      userInterfaceStyle,
      // Android only fires this when the dialog is cancelable, which it is not.
      // If a device dismisses it anyway, nothing was decided: ask again later.
      onDismiss: () => setNativeConsentAlertPhase("awaiting-return"),
    });
  }, [
    blocked,
    colorScheme,
    dismissed,
    focused,
    homeSettled,
    hydrated,
    os,
    phase,
    router,
    tc,
  ]);
}
