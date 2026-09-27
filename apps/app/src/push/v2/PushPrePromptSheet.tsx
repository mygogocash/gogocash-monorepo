import { useCallback, useEffect, useRef, useState } from "react";
import { usePathname } from "expo-router";
import {
  AppState,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  View,
  type AppStateStatus,
} from "react-native";

import { getAnalyticsLocale } from "@mobile/analytics/analyticsAmbient";
import { trackClientEvent } from "@mobile/analytics/bus";
import { getSharedMobileApiClient } from "@mobile/api/sharedClient";
import { readMobileSessionSnapshotCache } from "@mobile/auth/mobileSessionSnapshotCache";
import { resolveMobileSessionIdentity } from "@mobile/auth/session";
import { useAuthGuardSession } from "@mobile/auth/useAuthGuardSession";
import { getMobileEnv } from "@mobile/config/env";
import { trackSystemPermissionOutcome } from "@mobile/consent/systemPermissionTelemetry";
import { useCopy } from "@mobile/i18n/useCopy";
import { useSessionAppChromeStatus } from "@mobile/navigation/appChrome";
import { createNotificationsApi } from "@mobile/notifications/api";
import {
  isConsentPromptBlocked,
  useConsentPromptBlocked,
  useConsentPromptBlocker,
} from "@mobile/pdpa/consentPromptBlockers";
import {
  initConsentStoreAsync,
  readCookieConsentDismissed,
} from "@mobile/pdpa/cookieConsentStorage";
import { getNativeConsentAlertPhase } from "@mobile/pdpa/nativeConsentAlert";
import {
  EMPTY_FIRST_CLICK_OUT_PROMPT_RECORD,
  FIRST_CLICK_OUT_PROMPT_CONTEXT,
  FIRST_CLICK_OUT_PROMPT_STORAGE_KEY,
  PUSH_PRE_PROMPT_COPY,
  decidePushPrePromptOnReturn,
  parseFirstClickOutPromptRecord,
  recordAppColdStart,
  recordCashbackClickOut,
  recordPushPrePromptAnswer,
  serializeFirstClickOutPromptRecord,
  subscribeCashbackClickOuts,
  type FirstClickOutPromptRecord,
} from "@mobile/push/firstClickOutPrompt";
import type { PeekPushPermissionStatus } from "@mobile/push/peekPushPermission";
import { readServerPushPreferenceEnabled } from "@mobile/push/pushDeviceRegistry";
import { completePushOptIn } from "@mobile/push/pushOptIn";
import {
  peekCurrentPlatformPushPermissionStatus,
  requestCurrentPlatformPushRegistration,
  unregisterCurrentPlatformPushDevice,
} from "@mobile/push/pushRegistration";
import { Text } from "@mobile/theme/AppText";
import { Bell } from "@mobile/theme/icons";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { v2Shape, v2Space, v2Surfaces, v2Type } from "@mobile/theme/v2Tokens";

/*
 * Push pre-prompt (Welcome & Get started §5, D7). One v2 sheet, shown the
 * first time the member comes back from a cashback click-out: "Get told when
 * your cashback is confirmed", a sample notification in the words the API
 * really sends for cashback.confirmed, and two equal buttons. The OS dialog
 * opens only from "Turn on". The rules live in firstClickOutPrompt.ts.
 */

const BUTTON_HEIGHT = 48;
const PLATE = 40;

export type PushPrePromptSheetProps = {
  readonly visible: boolean;
  readonly onTurnOn: () => void;
  readonly onNotNow: () => void;
};

export function PushPrePromptSheet({
  visible,
  onTurnOn,
  onNotNow,
}: PushPrePromptSheetProps) {
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const tc = useCopy();
  if (!visible) return null;
  const title = tc(PUSH_PRE_PROMPT_COPY.title);
  return (
    <Modal
      animationType="fade"
      onRequestClose={onNotNow}
      statusBarTranslucent
      transparent
      visible
    >
      <View style={styles.root}>
        {/* The scrim and Android back mean the same as Not now. */}
        <Pressable
          accessibilityLabel={tc("Close")}
          accessibilityRole="button"
          onPress={onNotNow}
          style={[styles.scrim, { backgroundColor: surfaces.scrim }]}
          testID="push-pre-prompt-scrim"
        />
        <View
          {...({ role: "dialog" } as const)}
          accessibilityLabel={title}
          accessibilityViewIsModal
          style={[
            styles.sheet,
            {
              backgroundColor: colors.card,
              borderColor: surfaces.borderSubtle,
              borderWidth: colors.isDark ? 1 : 0,
            },
          ]}
          testID="push-pre-prompt-sheet"
        >
          <View
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            style={[styles.grabber, { backgroundColor: colors.border }]}
          />
          <Text
            accessibilityRole="header"
            style={[styles.title, { color: surfaces.inkStrong }]}
          >
            {title}
          </Text>
          <Text style={[styles.body, { color: colors.muted }]}>
            {tc(PUSH_PRE_PROMPT_COPY.body)}
          </Text>
          <View
            accessible
            accessibilityLabel={`${tc("Example notification")}: ${tc(PUSH_PRE_PROMPT_COPY.previewTitle)}. ${tc(PUSH_PRE_PROMPT_COPY.previewBody)}`}
            style={[
              styles.preview,
              { backgroundColor: colors.fieldMuted, borderColor: surfaces.borderSubtle },
            ]}
            testID="push-pre-prompt-preview"
          >
            <View style={[styles.plate, { backgroundColor: colors.primarySoft }]}>
              <Bell color={colors.accent} size={20} weight="fill" />
            </View>
            <View style={styles.previewText}>
              <Text style={[styles.previewApp, { color: colors.muted }]}>
                {tc("GoGoCash")}
              </Text>
              <Text style={[styles.previewTitle, { color: colors.ink }]}>
                {tc(PUSH_PRE_PROMPT_COPY.previewTitle)}
              </Text>
              <Text style={[styles.previewBody, { color: colors.muted }]}>
                {tc(PUSH_PRE_PROMPT_COPY.previewBody)}
              </Text>
            </View>
          </View>
          {/* Equal weight (brief §5): the SAME size, shape, fill, border and
              type on both, so neither answer reads as the default. */}
          <View style={styles.actions}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={tc(PUSH_PRE_PROMPT_COPY.notNow)}
              onPress={onNotNow}
              style={[styles.button, { borderColor: colors.border }]}
              testID="push-pre-prompt-not-now"
            >
              <Text style={[styles.buttonLabel, { color: colors.ink }]}>
                {tc(PUSH_PRE_PROMPT_COPY.notNow)}
              </Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={tc(PUSH_PRE_PROMPT_COPY.turnOn)}
              onPress={onTurnOn}
              style={[styles.button, { borderColor: colors.border }]}
              testID="push-pre-prompt-turn-on"
            >
              <Text style={[styles.buttonLabel, { color: colors.ink }]}>
                {tc(PUSH_PRE_PROMPT_COPY.turnOn)}
              </Text>
            </Pressable>
          </View>
          <Text style={[styles.footnote, { color: colors.muted }]}>
            {tc(PUSH_PRE_PROMPT_COPY.footnote)}
          </Text>
        </View>
      </View>
    </Modal>
  );
}

// --- Host --------------------------------------------------------------------

/** The subset of Storage/AsyncStorage the record needs, sync or async. */
export type FirstClickOutPromptStore = {
  getItem(key: string): Promise<string | null> | string | null;
  setItem(key: string, value: string): Promise<unknown> | unknown;
};

let storeOverride: FirstClickOutPromptStore | null = null;
let recordCache: FirstClickOutPromptRecord | null = null;
let recordLoad: Promise<void> | null = null;

async function resolveStore(): Promise<FirstClickOutPromptStore | null> {
  if (storeOverride) return storeOverride;
  try {
    return (await import("@react-native-async-storage/async-storage")).default;
  } catch {
    return null;
  }
}

/**
 * Read once per JS session. That first read IS the cold start, so a click-out
 * an earlier session left behind is spent here, before anything can ask.
 */
function loadRecord(): Promise<void> {
  recordLoad ??= (async () => {
    let raw: string | null = null;
    try {
      raw = (await (await resolveStore())?.getItem(FIRST_CLICK_OUT_PROMPT_STORAGE_KEY)) ?? null;
    } catch {
      raw = null;
    }
    if (recordCache !== null) return;
    const stored = parseFirstClickOutPromptRecord(raw);
    const fresh = recordAppColdStart(stored);
    if (fresh === stored) {
      recordCache = stored;
    } else {
      commitRecord(fresh);
    }
  })();
  return recordLoad;
}

/** Applied to the in-memory record at once; the device write is best-effort. */
function commitRecord(next: FirstClickOutPromptRecord): void {
  recordCache = next;
  void (async () => {
    try {
      await (await resolveStore())?.setItem(
        FIRST_CLICK_OUT_PROMPT_STORAGE_KEY,
        serializeFirstClickOutPromptRecord(next),
      );
    } catch {
      // Non-fatal: the worst case is one extra or one missed ask.
    }
  })();
}

export function resetFirstClickOutPushPromptForTests(
  store: FirstClickOutPromptStore | null,
): void {
  storeOverride = store;
  recordCache = null;
  recordLoad = null;
}

async function peekPermission(): Promise<PeekPushPermissionStatus> {
  try {
    return await peekCurrentPlatformPushPermissionStatus();
  } catch {
    return "unsupported";
  }
}

/** Same read as the consent alert: hydrate (clearing a stale policy) first. */
async function readConsentDecided(): Promise<boolean> {
  try {
    await initConsentStoreAsync();
    return await readCookieConsentDismissed();
  } catch {
    return false;
  }
}

async function updatePushPreference(enabled: boolean): Promise<boolean> {
  const env = getMobileEnv();
  const identity = resolveMobileSessionIdentity(readMobileSessionSnapshotCache());
  if (env.accountDataSource === "backend" && !identity) {
    throw new Error("The signed-in account changed.");
  }
  const client = await getSharedMobileApiClient(env.apiUrl);
  if (!client) throw new Error("No session client");
  const confirmed = await createNotificationsApi(
    client,
    identity ?? undefined,
  ).updatePreferences({ push: enabled });
  return confirmed.push.enabled;
}

function pushProps(isReprompt: boolean) {
  return { prompt_context: FIRST_CLICK_OUT_PROMPT_CONTEXT, is_reprompt: isReprompt };
}

/**
 * Mounted once beside ClickoutLiveActivityLifecycle: the other thing that
 * happens when a member comes back from a click-out. Renders nothing until the
 * policy says to ask, and asks only on Home with no consent, Terms or sign-in
 * prompt showing (`useConsentPromptBlocked`). A prompt on screen defers the
 * ask until it closes; it never spends the return. Native only; web never
 * mounts the host (no chrome read, no listeners).
 */
export function FirstClickOutPushPrompt() {
  const isNative = Platform.OS === "ios" || Platform.OS === "android";
  return isNative ? <FirstClickOutPushPromptHost /> : null;
}

/** Home is the tab index; `usePathname` drops the (tabs) group. */
const HOME_PATHNAME = "/";

function FirstClickOutPushPromptHost() {
  const { chrome, settled: chromeSettled } = useSessionAppChromeStatus();
  const welcomeV2Live = chrome.features.welcome_v2 === "live";
  const { isAuthed, ready: authReady } = useAuthGuardSession();
  const homeFocused = usePathname() === HOME_PATHNAME;
  // Read after the check's awaits: the member may have left Home meanwhile.
  const homeFocusedRef = useRef(homeFocused);
  homeFocusedRef.current = homeFocused;
  // Any overlay reporting to the consent blockers, including the Terms gate's
  // status re-poll that starts on the same AppState return (and this sheet).
  const blocked = useConsentPromptBlocked();
  const [visible, setVisible] = useState(false);
  // Bumped when a return arms (or a check re-arms) an ask, so the Home check
  // below re-runs.
  const [armTick, setArmTick] = useState(0);
  const isRepromptRef = useRef(false);
  const liveRef = useRef(welcomeV2Live);
  liveRef.current = welcomeV2Live;
  const signedInRef = useRef(isAuthed);
  signedInRef.current = isAuthed;
  const awayRef = useRef(false);
  const evaluatingRef = useRef(false);
  // The click-out the current visit may still ask about: set by a real
  // background -> active return, cleared when Home asks (or declines) or when
  // the visit ends. Memory only, so it never outlives the JS session.
  const armedClickOutRef = useRef<number | null>(null);
  const answeringRef = useRef(false);
  // While the sheet is up, the consent alert (and anything else reading the
  // blockers) waits: never two prompts on top of each other.
  useConsentPromptBlocker(visible);

  const evaluate = useCallback(async () => {
    if (evaluatingRef.current) return;
    evaluatingRef.current = true;
    try {
      await loadRecord();
      const pending = (recordCache ?? EMPTY_FIRST_CLICK_OUT_PROMPT_RECORD).pendingClickOutAt;
      if (pending === null) return;
      const [osPermission, consentDecided] = await Promise.all([
        peekPermission(),
        readConsentDecided(),
      ]);
      // An overlay arrived while the reads above were in flight (the Terms
      // re-poll can start just after Home is checked), or the member left Home
      // (tapped into a shop) meanwhile. Neither is the member's answer, and the
      // sheet asks on Home only: keep the click-out for when the overlay closes
      // or Home is focused again, unless the visit ended meanwhile, which
      // spends it as the background handler would have.
      if (isConsentPromptBlocked() || !homeFocusedRef.current) {
        if (!awayRef.current) {
          armedClickOutRef.current = pending;
          setArmTick((tick) => tick + 1);
        } else if (recordCache?.pendingClickOutAt === pending) {
          commitRecord({ ...recordCache, pendingClickOutAt: null });
        }
        return;
      }
      const decision = decidePushPrePromptOnReturn({
        platform: Platform.OS,
        welcomeV2Live: liveRef.current,
        signedIn: signedInRef.current,
        osPermission,
        consentDecided,
        consentAlertShownThisSession: getNativeConsentAlertPhase() !== "idle",
        overlayOnScreen: isConsentPromptBlocked(),
        now: Date.now(),
        record: recordCache ?? EMPTY_FIRST_CLICK_OUT_PROMPT_RECORD,
      });
      commitRecord(decision.record);
      if (decision.offer) {
        isRepromptRef.current = decision.isReprompt;
        setVisible(true);
      }
    } finally {
      evaluatingRef.current = false;
    }
  }, []);

  // Remember click-outs, only while the market has Welcome 2.0 on.
  useEffect(
    () =>
      subscribeCashbackClickOuts((at) => {
        if (!liveRef.current) return;
        void loadRecord().then(() => {
          commitRecord(
            recordCashbackClickOut(recordCache ?? EMPTY_FIRST_CLICK_OUT_PROMPT_RECORD, at),
          );
        });
      }),
    [],
  );

  // The cold start: read the record now, which spends a click-out an earlier
  // session left behind (see loadRecord). A launch is never a return.
  useEffect(() => {
    void loadRecord();
  }, []);

  // A return: the app went to the background (the store's app or site) and
  // came back, in this JS session.
  useEffect(() => {
    const subscription = AppState.addEventListener(
      "change",
      (next: AppStateStatus) => {
        if (next === "background") {
          awayRef.current = true;
          // The visit that followed a return is over without reaching Home:
          // that return is spent. A click-out made during the visit (the member
          // is off to another store) is newer, so it is kept for its own return.
          const armed = armedClickOutRef.current;
          armedClickOutRef.current = null;
          if (armed !== null && recordCache?.pendingClickOutAt === armed) {
            commitRecord({ ...recordCache, pendingClickOutAt: null });
          }
          return;
        }
        if (next === "active" && awayRef.current) {
          awayRef.current = false;
          void loadRecord().then(() => {
            const pending = recordCache?.pendingClickOutAt ?? null;
            if (pending === null) return;
            armedClickOutRef.current = pending;
            setArmTick((tick) => tick + 1);
          });
        }
      },
    );
    return () => subscription.remove();
  }, []);

  // Ask on Home only: at the return when it lands there, else the first time
  // the member reaches Home during that visit. Waits for the market's chrome,
  // the session and any overlay on screen (the Terms notice or its re-poll) so
  // an unknown answer never spends the click-out; the armed click-out stays
  // until the overlay closes or the visit ends.
  useEffect(() => {
    if (armedClickOutRef.current === null) return;
    if (!homeFocused || !chromeSettled || !authReady || blocked) return;
    armedClickOutRef.current = null;
    void evaluate();
  }, [armTick, authReady, blocked, chromeSettled, evaluate, homeFocused]);

  const onNotNow = useCallback(() => {
    commitRecord(
      recordPushPrePromptAnswer(recordCache ?? EMPTY_FIRST_CLICK_OUT_PROMPT_RECORD, "not_now"),
    );
    setVisible(false);
  }, []);

  const onTurnOn = useCallback(() => {
    if (answeringRef.current) return;
    answeringRef.current = true;
    const isReprompt = isRepromptRef.current;
    commitRecord(
      recordPushPrePromptAnswer(recordCache ?? EMPTY_FIRST_CLICK_OUT_PROMPT_RECORD, "turn_on"),
    );
    // Close first so the OS dialog never stacks on the sheet.
    setVisible(false);
    trackClientEvent("push_permission_requested", pushProps(isReprompt));
    void (async () => {
      try {
        const status = await completePushOptIn({
          register: () => requestCurrentPlatformPushRegistration(getAnalyticsLocale()),
          updatePreference: () => updatePushPreference(true),
          readPreference: () => readServerPushPreferenceEnabled(),
          unregister: unregisterCurrentPlatformPushDevice,
          ensurePreferenceDisabled: () => updatePushPreference(false),
        });
        if (status === "enabled") {
          trackClientEvent("push_permission_granted", pushProps(isReprompt));
          trackSystemPermissionOutcome({
            permission: "notifications",
            outcome: "grant",
            promptContext: FIRST_CLICK_OUT_PROMPT_CONTEXT,
            isReprompt,
          });
        } else if (status === "denied") {
          trackClientEvent("push_permission_denied", pushProps(isReprompt));
          trackSystemPermissionOutcome({
            permission: "notifications",
            outcome: "deny",
            promptContext: FIRST_CLICK_OUT_PROMPT_CONTEXT,
            isReprompt,
          });
        }
      } finally {
        answeringRef.current = false;
      }
    })();
  }, []);

  return <PushPrePromptSheet onNotNow={onNotNow} onTurnOn={onTurnOn} visible={visible} />;
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    justifyContent: "flex-end",
  },
  scrim: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
  },
  sheet: {
    alignSelf: "center",
    width: "100%",
    maxWidth: 640,
    gap: v2Space.sm,
    paddingTop: v2Space.xs,
    paddingHorizontal: v2Space.gutter,
    paddingBottom: v2Space.xl,
    borderTopLeftRadius: v2Shape.sheet,
    borderTopRightRadius: v2Shape.sheet,
  },
  grabber: {
    alignSelf: "center",
    width: 36,
    height: 4,
    borderRadius: v2Shape.pill,
    marginBottom: v2Space.xs,
  },
  title: {
    ...v2Type.section,
  },
  body: {
    ...v2Type.body,
  },
  preview: {
    flexDirection: "row",
    alignItems: "center",
    gap: v2Space.sm,
    padding: v2Space.sm,
    borderRadius: v2Shape.card,
    borderWidth: 1,
    marginVertical: v2Space.xs,
  },
  plate: {
    width: PLATE,
    height: PLATE,
    borderRadius: v2Shape.logo,
    alignItems: "center",
    justifyContent: "center",
  },
  previewText: {
    flex: 1,
    gap: 2,
  },
  previewApp: {
    ...v2Type.caption,
  },
  previewTitle: {
    ...v2Type.label,
    fontSize: 15,
    lineHeight: 22,
  },
  previewBody: {
    ...v2Type.caption,
  },
  actions: {
    flexDirection: "row",
    gap: v2Space.sm,
  },
  button: {
    flex: 1,
    minHeight: BUTTON_HEIGHT,
    borderRadius: v2Shape.pill,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: v2Space.md,
  },
  buttonLabel: {
    ...v2Type.title,
    textAlign: "center",
  },
  footnote: {
    ...v2Type.caption,
    textAlign: "center",
  },
});
