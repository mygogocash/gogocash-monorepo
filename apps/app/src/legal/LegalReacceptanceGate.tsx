import { Link, usePathname } from "expo-router";
import {
  type PropsWithChildren,
  useCallback,
  useEffect,
  useState,
} from "react";
import { AppState, Pressable, StyleSheet, Text, View } from "react-native";

import { getSharedMobileApiClient } from "@mobile/api/sharedClient";
import { useAuthGuardSession } from "@mobile/auth/useAuthGuardSession";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { getMobileEnv } from "@mobile/config/env";
import { captureHandledException } from "@mobile/observability/client";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { radii, spacing, typography } from "@mobile/theme/tokens";
import {
  acceptCurrentTerms,
  canAcceptTermsRevision,
  fetchTermsAcceptanceStatus,
  isLegalReacceptanceAllowedPath,
  type LegalAcceptanceApi,
  type TermsAcceptanceStatus,
} from "./legalAcceptance";
import { subscribeLegalAcceptanceRecheck } from "./legalAcceptanceRecheck";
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
  const [dismissedRevision, setDismissedRevision] = useState<string | null>(
    null,
  );
  const [api, setApi] = useState<LegalAcceptanceApi | null>(null);
  const termsDocument = useRuntimeLegalDocument("terms-of-service");
  const sessionUserId = session?._id ?? "";
  const sessionIdentity = `${sessionUserId}:${session?.access_token ?? ""}`;

  const retry = useCallback(() => setGeneration((value) => value + 1), []);

  useEffect(() => {
    setAcceptError(false);
    setDismissedRevision(null);
  }, [sessionUserId]);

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
    return () => {
      clearInterval(interval);
      subscription.remove();
      unsubscribeRecheck();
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
      const status = await fetchTermsAcceptanceStatus(client);
      if (active) {
        setAcceptError(false);
        setApi(client);
        setState({ kind: "ready", status });
      }
    })().catch((error) => {
      captureHandledException(error, {
        feature: "legal-reacceptance",
        step: "acceptance-status",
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
  return (
    <>
      {children}
      <TermsUpdateNotice
        acceptError={acceptError}
        accepting={accepting}
        canAccept={canAccept}
        onAccept={() => {
          if (!api || accepting || !canAccept) return;
          setAcceptError(false);
          setAccepting(true);
          void acceptCurrentTerms(api, {
            contentSha256: current.contentSha256,
            version: current.version,
          })
            .then((status) => setState({ kind: "ready", status }))
            .catch((error) => {
              captureHandledException(error, {
                feature: "legal-reacceptance",
                step: "record-acceptance",
              });
              setAcceptError(true);
            })
            .finally(() => setAccepting(false));
        }}
        onDismiss={() => setDismissedRevision(revisionKey)}
        version={current.version}
      />
    </>
  );
}

function TermsUpdateNotice({
  acceptError,
  accepting,
  canAccept,
  onAccept,
  onDismiss,
  version,
}: {
  acceptError: boolean;
  accepting: boolean;
  canAccept: boolean;
  onAccept(): void;
  onDismiss(): void;
  version: string;
}) {
  const styles = useThemedStyles(createStyles);
  return (
    <View style={styles.noticeLayer}>
      <View
        accessibilityRole="alert"
        style={styles.card}
        testID="legal-reacceptance-notice"
      >
        <Text style={styles.title}>Terms of Service updated</Text>
        <Text style={styles.body}>
          {`Terms version ${version} is available for review. You can continue using GoGoCash and accept when ready.`}
        </Text>
        <View style={styles.links}>
          <Link href="/terms-of-service" style={styles.link}>
            Read Terms of Service
          </Link>
          <Link href="/privacy-notice" style={styles.link}>
            Read Privacy Notice
          </Link>
        </View>
        {!canAccept ? (
          <Text accessibilityRole="alert" style={styles.warning}>
            Acceptance is temporarily unavailable. You can continue and review
            the document later.
          </Text>
        ) : null}
        {acceptError ? (
          <Text accessibilityRole="alert" style={styles.warning}>
            We could not record your acceptance. You can keep using GoGoCash and
            try again later.
          </Text>
        ) : null}
        <View style={styles.actions}>
          <Pressable
            accessibilityRole="button"
            disabled={accepting || !canAccept}
            onPress={onAccept}
            style={[
              styles.button,
              accepting || !canAccept ? styles.buttonDisabled : null,
            ]}
          >
            <Text style={styles.buttonText}>
              {accepting ? "Recording acceptance…" : "Accept now"}
            </Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            onPress={onDismiss}
            style={styles.dismissButton}
          >
            <Text style={styles.dismissButtonText}>Not now</Text>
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
