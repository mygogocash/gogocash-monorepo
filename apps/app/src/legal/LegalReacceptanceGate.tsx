import { Link, usePathname } from "expo-router";
import {
  type PropsWithChildren,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { AppState, Pressable, StyleSheet, View } from "react-native";

import { ApiError } from "@mobile/api/client";
import { getSharedMobileApiClient } from "@mobile/api/sharedClient";
import { useAuthGuardSession } from "@mobile/auth/useAuthGuardSession";
import { resolveMobileSessionIdentity } from "@mobile/auth/session";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { getMobileEnv } from "@mobile/config/env";
import { useCopy } from "@mobile/i18n/useCopy";
import { captureHandledException } from "@mobile/observability/client";
import { useConsentPromptBlocker } from "@mobile/pdpa/consentPromptBlockers";
import {
  classifyClientError,
  isExpectedClientException,
} from "@mobile/observability/exceptionIdentity";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { Text } from "@mobile/theme/AppText";
import { radii, spacing, typography } from "@mobile/theme/tokens";
import {
  acceptCurrentTerms,
  canAcceptTermsRevision,
  fetchTermsAcceptanceStatus,
  isLegalReacceptanceAllowedPath,
  recordCurrentTermsDecline,
  termsAcceptanceParseContext,
  type LegalAcceptanceApi,
  type TermsAcceptanceStatus,
} from "./legalAcceptance";
import {
  subscribeLegalAcceptancePrompt,
  subscribeLegalAcceptanceRecheck,
} from "./legalAcceptanceRecheck";
import { useRuntimeLegalDocument } from "./useRuntimeLegalDocument";

type GateState =
  | { kind: "loading" }
  | { kind: "error" }
  | { kind: "ready"; status: TermsAcceptanceStatus };

const NO_ACCEPTANCE_REQUIRED: TermsAcceptanceStatus = {
  accepted: null,
  current: null,
  grandfathered: false,
  required: false,
};

/**
 * Longest one Terms status fetch may take. While it is in flight the gate
 * holds the first-run consent alert and the push pre-prompt (the loading hold
 * below), so a network that never answers must not hold them forever. Past
 * this the request is cancelled and the fetch lands in the error state like
 * any transport failure: no notice, the hold released, a timeout (408) that
 * the exception filter treats as expected.
 */
const TERMS_STATUS_TIMEOUT_MS = 10_000;

export function LegalReacceptanceGate({ children }: PropsWithChildren) {
  const { isAuthed } = useAuthGuardSession();
  const backendAcceptanceEnabled =
    getMobileEnv().accountDataSource === "backend";
  const session = useMobileSessionSnapshot();
  const pathname = usePathname() ?? "/";
  const [state, setState] = useState<GateState>({ kind: "loading" });
  const [generation, setGeneration] = useState(0);
  const [accepting, setAccepting] = useState(false);
  const [acceptError, setAcceptError] = useState(false);
  const [declining, setDeclining] = useState(false);
  const [declineError, setDeclineError] = useState(false);
  const [dismissedRevision, setDismissedRevision] = useState<string | null>(
    null,
  );
  // #1398 — set only by the prompt channel, i.e. only by a member who tapped a
  // remedy button and is now waiting for the Terms to appear. It exists so the
  // gate can tell that member when it cannot deliver, instead of resolving to
  // `error` and rendering nothing but `children`.
  const [promptRequested, setPromptRequested] = useState(false);
  /*
   * #1440 — separate from `promptRequested`, which is deliberately spent the
   * moment the status resolves (see the effect below). This one has to outlive
   * that refetch, because it is what lets the notice render at all on a path
   * inside `isLegalReacceptanceAllowedPath`. It is cleared on a decision, so a
   * *later* revision cannot ride the old request into an automatic notice on
   * /profile — that would be the #1361 nag by another route.
   */
  const [promptCrossesAllowlist, setPromptCrossesAllowlist] = useState(false);
  const [api, setApi] = useState<LegalAcceptanceApi | null>(null);
  const termsDocument = useRuntimeLegalDocument("terms-of-service");
  const sessionUserId = session?._id ?? "";
  const requestIdentity = resolveMobileSessionIdentity(session);
  const sessionIdentity = `${sessionUserId}:${session?.access_token ?? ""}`;
  const activeSessionIdentityRef = useRef(sessionIdentity);
  const decisionGenerationRef = useRef(0);
  activeSessionIdentityRef.current = sessionIdentity;

  const retry = useCallback(() => setGeneration((value) => value + 1), []);

  useEffect(() => {
    decisionGenerationRef.current += 1;
    setAccepting(false);
    setDeclining(false);
    setAcceptError(false);
    setDeclineError(false);
    setDismissedRevision(null);
    setPromptRequested(false);
    setPromptCrossesAllowlist(false);
  }, [sessionIdentity]);

  // A member's pending "show me the Terms" request is answered the moment the
  // status resolves: either the notice below renders it, or acceptance is no
  // longer required and there is nothing to show. Either way the request is
  // spent, so a later unrelated fetch error must not resurrect the warning.
  useEffect(() => {
    if (state.kind === "ready") setPromptRequested(false);
  }, [state.kind]);

  useEffect(() => {
    if (!isAuthed || !backendAcceptanceEnabled) return;
    const interval = setInterval(retry, 60_000);
    const subscription = AppState.addEventListener("change", (nextState) => {
      if (nextState === "active") retry();
    });
    // #1359 — the 60s poll and the AppState hook are both guesses about when a
    // new Terms revision landed; the API knows for certain and says so with a
    // 428. Subscribing turns that answer into an immediate re-check, so the
    // notice appears on the refusal that prompted it rather than up to a minute
    // later. Matters most on Expo web, where the AppState transition above does
    // not fire the way it does on native and the poll is the only recovery.
    const unsubscribeRecheck = subscribeLegalAcceptanceRecheck(retry);
    // #1398 — the recheck above cannot reach a member who already tapped "Not
    // now": `required` is still true, so control falls to the dismissal
    // short-circuit below and the notice stays hidden. That is #1361 working as
    // designed, until the member hits the 428 mint wall, which offers no way
    // back. This channel is the only thing that clears the dismissal, and it
    // fires only when the member explicitly asks for the prompt.
    const unsubscribePrompt = subscribeLegalAcceptancePrompt(() => {
      setPromptRequested(true);
      setPromptCrossesAllowlist(true);
      setDismissedRevision(null);
      retry();
    });
    return () => {
      clearInterval(interval);
      subscription.remove();
      unsubscribeRecheck();
      unsubscribePrompt();
    };
  }, [backendAcceptanceEnabled, isAuthed, retry]);

  useEffect(() => {
    if (!isAuthed || !backendAcceptanceEnabled) {
      setApi(null);
      setState({ kind: "ready", status: NO_ACCEPTANCE_REQUIRED });
      return;
    }
    let active = true;
    setState({ kind: "loading" });
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Not cleared on cleanup: a stale request that hangs is still cancelled.
    const timedOut = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new ApiError("Terms status request timed out.", 408, "CLIENT_TIMEOUT"));
        controller.abort();
      }, TERMS_STATUS_TIMEOUT_MS);
    });
    void (async () => {
      const { client, status } = await Promise.race([
        (async () => {
          const client = await getSharedMobileApiClient(getMobileEnv().apiUrl);
          if (!client) throw new Error("Authenticated API client is unavailable.");
          const status = await fetchTermsAcceptanceStatus(
            client,
            requestIdentity ?? undefined,
            controller.signal,
          );
          return { client, status };
        })(),
        timedOut,
      ]).finally(() => clearTimeout(timer));
      if (active) {
        setAcceptError(false);
        setApi(client);
        setState({ kind: "ready", status });
      }
    })().catch((error) => {
      const failureClass = classifyClientError(error);
      /*
       * #1783 / Error Tracking hygiene — transport and expired-session failures
       * on THIS poll are not defects. Reporting them as exceptions auto-filed
       * issues titled "ApiError: Network request failed" / "Missing token".
       *
       * The gate re-arms on a 60s interval plus every AppState→active, so one
       * member offline or mid-logout produces a failure on every tick. It
       * already degrades correctly — navigation continues and the API still
       * enforces current Terms on classified operations.
       *
       * Nothing goes unmeasured: the shared client emits `api_request_failed`
       * for these. Keep 403/429/5xx/parse on the exception path.
       */
      if (!isExpectedClientException(error)) {
        captureHandledException(error, {
          feature: "legal-reacceptance",
          step: "acceptance-status",
          // This gate re-arms on a 60s interval plus AppState, so without a
          // stable name every cause — 401, client-unavailable, a parse
          // rejection, a 500 — collapsed into one minified-frame issue that
          // could never be resolved.
          $exception_fingerprint: `legal_reacceptance_status_failed:${failureClass}`,
          // #1373 — prod web has no sourcemaps, so the minified frame names
          // nothing. These booleans say which field of the payload was rejected
          // without carrying any acceptance value off the device.
          ...termsAcceptanceParseContext(error),
        });
      }
      if (!active) return;
      // Global navigation must not depend on legal-service availability. The
      // API still enforces current Terms on explicitly classified operations.
      setApi(null);
      setState({ kind: "error" });
    });
    return () => {
      active = false;
    };
  }, [backendAcceptanceEnabled, generation, isAuthed, sessionIdentity]);

  /*
   * The allowlist exists to keep the AUTOMATIC channel quiet on the screens
   * where a member manages their account (#1361, #1369) — it must not nag on
   * ordinary navigation through /wallet, /withdraw, /profile, /legal/*.
   *
   * #1440 — but a *member-initiated* prompt is not the automatic channel. On
   * those same paths a guarded operation can still 428 (profile avatar upload,
   * My Offers), and with the path guard ahead of the prompt check the remedy
   * button had nowhere to land: the prompt channel reported a subscriber count
   * of 1 and then rendered nothing, so the member was told to accept the Terms
   * by a screen that could not show them. Someone tapped a button that says
   * "Review Terms"; the answer is the prompt, not silence.
   *
   * Only `promptRequested` crosses the allowlist. The recheck channel still
   * no-ops there, so #1361's sticky dismissal is untouched.
   */
  const pathAllowsAutomaticGate = !isLegalReacceptanceAllowedPath(pathname);
  const gateApplies =
    isAuthed &&
    backendAcceptanceEnabled &&
    (pathAllowsAutomaticGate || promptCrossesAllowlist);

  /*
   * Either notice below is on screen. The native first-run consent alert waits
   * while it is, so a member is never handed the Terms and the analytics
   * question at the same time. Mirrors the render conditions that follow; it
   * has to be computed before them because hooks cannot sit behind a return.
   */
  const pendingRevision =
    state.kind === "ready" && state.status.required && state.status.current
      ? `${state.status.current.version}:${state.status.current.contentSha256}`
      : null;
  const termsNoticeShowing =
    gateApplies &&
    ((promptRequested && state.kind === "error") ||
      (pendingRevision !== null && dismissedRevision !== pendingRevision));
  /*
   * Any status fetch in flight while the gate applies holds the alert too. The
   * session's first fetch runs right after sign-in, while Home settles, and is
   * the one most likely to find a notice; every re-poll (the 60s interval,
   * AppState -> active, the recheck channel) drops `state` to `loading`, which
   * hides a showing notice until the answer brings it back. Releasing the hold
   * in either window would let the OS consent alert open with the notice
   * arriving on top of it. A re-poll is short, so the cost is a brief wait.
   */
  useConsentPromptBlocker(
    termsNoticeShowing || (gateApplies && state.kind === "loading"),
  );

  /*
   * #1398 — the member asked for the Terms prompt and the status refetch that
   * would produce it failed.
   *
   * Falling through to `children` here is the same dead end the mint wall's
   * remedy button exists to remove, one layer down: the wall is already gone by
   * the time this resolves, so the member would have tapped "Review Terms now"
   * and observed nothing at all — no notice, no wall, no explanation. The
   * silent `error` fallthrough is correct for the automatic paths (global
   * navigation must not depend on legal-service availability, #1359) and wrong
   * for this one, because here somebody is waiting on an answer.
   */
  if (gateApplies && promptRequested && state.kind === "error") {
    return (
      <>
        {children}
        <TermsPromptUnavailableNotice
          onDismiss={() => setPromptRequested(false)}
          onRetry={retry}
        />
      </>
    );
  }

  if (!gateApplies || state.kind !== "ready" || !state.status.required) {
    return <>{children}</>;
  }

  const current = state.status.current;
  if (!current) return <>{children}</>;
  const revisionKey = `${current.version}:${current.contentSha256}`;
  if (dismissedRevision === revisionKey) return <>{children}</>;

  const canAccept = canAcceptTermsRevision(
    state.status,
    termsDocument.document,
  );
  const recordingDecision = accepting || declining;
  return (
    <>
      {children}
      <TermsUpdateNotice
        acceptError={acceptError}
        accepting={accepting}
        canAccept={canAccept}
        declineError={declineError}
        declining={declining}
        onAccept={() => {
          if (!api || recordingDecision || !canAccept) return;
          if (!requestIdentity) return;
          const operationGeneration = decisionGenerationRef.current;
          const operationIdentity = sessionIdentity;
          const operationIsCurrent = () =>
            decisionGenerationRef.current === operationGeneration &&
            activeSessionIdentityRef.current === operationIdentity;
          setAcceptError(false);
          setDeclineError(false);
          setAccepting(true);
          void acceptCurrentTerms(api, {
            contentSha256: current.contentSha256,
            version: current.version,
          }, requestIdentity)
            .then((status) => {
              if (operationIsCurrent()) {
                setState({ kind: "ready", status });
                setPromptCrossesAllowlist(false);
              }
            })
            .catch((error) => {
              captureHandledException(error, {
                feature: "legal-reacceptance",
                step: "record-acceptance",
                ...termsAcceptanceParseContext(error),
              });
              if (operationIsCurrent()) setAcceptError(true);
            })
            .finally(() => {
              if (operationIsCurrent()) setAccepting(false);
            });
        }}
        onDismiss={() => {
          if (!api || recordingDecision) return;
          if (!requestIdentity) return;
          const operationGeneration = decisionGenerationRef.current;
          const operationIdentity = sessionIdentity;
          const operationIsCurrent = () =>
            decisionGenerationRef.current === operationGeneration &&
            activeSessionIdentityRef.current === operationIdentity;
          setAcceptError(false);
          setDeclineError(false);
          setDeclining(true);
          void recordCurrentTermsDecline(api, {
            contentSha256: current.contentSha256,
            version: current.version,
          }, requestIdentity)
            .then(() => {
              if (operationIsCurrent()) {
                setDismissedRevision(revisionKey);
                setPromptCrossesAllowlist(false);
              }
            })
            .catch((error) => {
              captureHandledException(error, {
                feature: "legal-reacceptance",
                step: "record-decline",
              });
              if (operationIsCurrent()) setDeclineError(true);
            })
            .finally(() => {
              if (operationIsCurrent()) setDeclining(false);
            });
        }}
        version={current.version}
      />
    </>
  );
}

/**
 * #1398 — the honest answer when a member-requested Terms prompt cannot be
 * produced. Deliberately NOT the acceptance notice: there is no resolved
 * revision to accept here, so offering an Accept button would build a second
 * dead end. It offers the re-check that failed, the document itself, and a way
 * out. Non-blocking like its sibling — it shares `noticeLayer`, whose
 * `pointerEvents: box-none` leaves the rest of the screen usable.
 */
function TermsPromptUnavailableNotice({
  onDismiss,
  onRetry,
}: {
  onDismiss(): void;
  onRetry(): void;
}) {
  const styles = useThemedStyles(createStyles);
  const tc = useCopy();
  return (
    <View style={styles.noticeLayer}>
      <View
        accessibilityRole="alert"
        style={styles.card}
        testID="legal-prompt-unavailable-notice"
      >
        <Text style={styles.title}>{tc("We could not open the Terms")}</Text>
        <Text style={styles.body}>
          {tc(
            "Something went wrong loading the Terms of Service. Try again, or open them from the Terms page.",
          )}
        </Text>
        <View style={styles.links}>
          <Link href="/terms-of-service" style={styles.link}>
            {tc("Read Terms of Service")}
          </Link>
        </View>
        <View style={styles.actions}>
          <Pressable
            accessibilityRole="button"
            onPress={onRetry}
            style={styles.button}
          >
            <Text style={styles.buttonText}>{tc("Try again")}</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            onPress={onDismiss}
            style={styles.dismissButton}
          >
            <Text style={styles.dismissButtonText}>{tc("Dismiss")}</Text>
          </Pressable>
        </View>
      </View>
    </View>
  );
}

function TermsUpdateNotice({
  acceptError,
  accepting,
  canAccept,
  declineError,
  declining,
  onAccept,
  onDismiss,
  version,
}: {
  acceptError: boolean;
  accepting: boolean;
  canAccept: boolean;
  declineError: boolean;
  declining: boolean;
  onAccept(): void;
  onDismiss(): void;
  version: string;
}) {
  const styles = useThemedStyles(createStyles);
  const tc = useCopy();
  return (
    <View style={styles.noticeLayer}>
      <View
        accessibilityRole="alert"
        style={styles.card}
        testID="legal-reacceptance-notice"
      >
        <Text style={styles.title}>{tc("Terms of Service updated")}</Text>
        <Text style={styles.body}>
          {tc(
            "Terms version {version} is available for review. You can continue using GoGoCash and accept when ready.",
          ).replace("{version}", version)}
        </Text>
        <View style={styles.links}>
          <Link href="/terms-of-service" style={styles.link}>
            {tc("Read Terms of Service")}
          </Link>
          <Link href="/privacy-notice" style={styles.link}>
            {tc("Read Privacy Notice")}
          </Link>
        </View>
        {!canAccept ? (
          <Text accessibilityRole="alert" style={styles.warning}>
            {tc(
              "Acceptance is temporarily unavailable. You can continue and review the document later.",
            )}
          </Text>
        ) : null}
        {acceptError ? (
          <Text accessibilityRole="alert" style={styles.warning}>
            {tc(
              "We could not record your acceptance. You can keep using GoGoCash and try again later.",
            )}
          </Text>
        ) : null}
        {declineError ? (
          <Text accessibilityRole="alert" style={styles.warning}>
            {tc("We could not record your choice. Please try again.")}
          </Text>
        ) : null}
        <View style={styles.actions}>
          <Pressable
            accessibilityRole="button"
            disabled={accepting || declining || !canAccept}
            onPress={onAccept}
            style={[
              styles.button,
              accepting || declining || !canAccept
                ? styles.buttonDisabled
                : null,
            ]}
          >
            <Text style={styles.buttonText}>
              {accepting ? tc("Recording acceptance…") : tc("Accept now")}
            </Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            disabled={accepting || declining}
            onPress={onDismiss}
            style={[
              styles.dismissButton,
              accepting || declining ? styles.buttonDisabled : null,
            ]}
          >
            <Text style={styles.dismissButtonText}>
              {declining ? tc("Recording choice…") : tc("Not now")}
            </Text>
          </Pressable>
        </View>
      </View>
    </View>
  );
}

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    actions: {
      alignItems: "center",
      flexDirection: "row",
      flexWrap: "wrap",
      gap: spacing.sm,
      marginTop: spacing.lg,
    },
    body: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 15,
      lineHeight: 21,
      marginTop: spacing.sm,
    },
    button: {
      alignItems: "center",
      backgroundColor: colors.primary,
      borderRadius: radii.chip,
      paddingHorizontal: spacing.lg,
      paddingVertical: spacing.sm,
    },
    buttonDisabled: { opacity: 0.55 },
    buttonText: {
      color: colors.onPrimary,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: "700",
    },
    card: {
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderRadius: radii.lg,
      borderWidth: 1,
      maxWidth: 480,
      padding: spacing.lg,
      width: "100%",
    },
    dismissButton: {
      alignItems: "center",
      borderColor: colors.border,
      borderRadius: radii.chip,
      borderWidth: 1,
      paddingHorizontal: spacing.lg,
      paddingVertical: spacing.sm,
    },
    dismissButtonText: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: "600",
    },
    link: {
      color: colors.link,
      fontFamily: typography.family,
      fontSize: 15,
      textDecorationLine: "underline",
    },
    links: { gap: spacing.sm, marginTop: spacing.md },
    noticeLayer: {
      alignItems: "flex-end",
      bottom: spacing.lg,
      left: spacing.lg,
      pointerEvents: "box-none",
      position: "absolute",
      right: spacing.lg,
      zIndex: 80,
    },
    title: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 22,
      fontWeight: "700",
    },
    warning: {
      color: colors.danger,
      fontFamily: typography.family,
      fontSize: 15,
      lineHeight: 19,
      marginTop: spacing.md,
    },
  });
}
