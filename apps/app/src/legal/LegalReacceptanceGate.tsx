import { Link, usePathname } from "expo-router";
import {
  type PropsWithChildren,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { AppState, Pressable, StyleSheet, Text, View } from "react-native";

import { getSharedMobileApiClient } from "@mobile/api/sharedClient";
import { useAuthGuardSession } from "@mobile/auth/useAuthGuardSession";
import { resolveMobileSessionIdentity } from "@mobile/auth/session";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { getMobileEnv } from "@mobile/config/env";
import { useCopy } from "@mobile/i18n/useCopy";
import { captureHandledException } from "@mobile/observability/client";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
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
  }, [sessionIdentity]);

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
    void (async () => {
      const client = await getSharedMobileApiClient(getMobileEnv().apiUrl);
      if (!client) throw new Error("Authenticated API client is unavailable.");
      const status = await fetchTermsAcceptanceStatus(
        client,
        requestIdentity ?? undefined,
      );
      if (active) {
        setAcceptError(false);
        setApi(client);
        setState({ kind: "ready", status });
      }
    })().catch((error) => {
      captureHandledException(error, {
        feature: "legal-reacceptance",
        step: "acceptance-status",
        // #1373 — prod web has no sourcemaps, so the minified frame names
        // nothing. These booleans say which field of the payload was rejected
        // without carrying any acceptance value off the device.
        ...termsAcceptanceParseContext(error),
      });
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

  if (
    !isAuthed ||
    !backendAcceptanceEnabled ||
    isLegalReacceptanceAllowedPath(pathname) ||
    state.kind !== "ready" ||
    !state.status.required
  ) {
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
              if (operationIsCurrent()) setState({ kind: "ready", status });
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
              if (operationIsCurrent()) setDismissedRevision(revisionKey);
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
      fontSize: 14,
      lineHeight: 21,
      marginTop: spacing.sm,
    },
    button: {
      alignItems: "center",
      backgroundColor: colors.primary,
      borderRadius: radii.md,
      paddingHorizontal: spacing.lg,
      paddingVertical: spacing.sm,
    },
    buttonDisabled: { opacity: 0.55 },
    buttonText: {
      color: colors.white,
      fontFamily: typography.family,
      fontSize: 14,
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
      borderRadius: radii.md,
      borderWidth: 1,
      paddingHorizontal: spacing.lg,
      paddingVertical: spacing.sm,
    },
    dismissButtonText: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 14,
      fontWeight: "600",
    },
    link: {
      color: colors.link,
      fontFamily: typography.family,
      fontSize: 14,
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
      fontSize: 20,
      fontWeight: "700",
    },
    warning: {
      color: colors.danger,
      fontFamily: typography.family,
      fontSize: 13,
      lineHeight: 19,
      marginTop: spacing.md,
    },
  });
}
