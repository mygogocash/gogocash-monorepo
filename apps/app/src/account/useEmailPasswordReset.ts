import { useEffect, useState } from "react";

import { resolveMobileSessionFirebaseId } from "@mobile/auth/session";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { getMobileEnv } from "@mobile/config/env";
import { useToast } from "@mobile/hooks/useToast";
import { authEmailNoticeMessages } from "@mobile/i18n/toastMessages";
import { useCopy } from "@mobile/i18n/useCopy";

/*
 * Account Settings' password-reset rule, shared by today's page and the
 * design-mix page (moved here unchanged from CustomerAccountSettingsScreen):
 * for an email-password account on a LINE or password sign-in whose password
 * this phone cannot change in place, offer a reset link to the account's own
 * email. The send never reveals whether the address has a password (only a
 * rate limit is reported).
 */

export type EmailPasswordReset = {
  /** True when this account should be offered a reset link instead. */
  visible: boolean;
  pending: boolean;
  /** Sends the link to the account's own email and toasts the outcome. */
  send(): Promise<void>;
};

export function useEmailPasswordReset(): EmailPasswordReset {
  const tc = useCopy();
  const toast = useToast();
  const [visible, setVisible] = useState(false);
  const [pending, setPending] = useState(false);
  const sessionSnapshot = useMobileSessionSnapshot();
  const backendEmail = typeof sessionSnapshot?.email === "string" ? sessionSnapshot.email.trim().toLowerCase() : "";
  const sessionProvider =
    typeof sessionSnapshot?.provider === "string" ? sessionSnapshot.provider.trim().toLowerCase() : "";
  const resetAppliesToProvider =
    sessionSnapshot?.has_email_password === true && (sessionProvider === "line" || sessionProvider === "password");

  useEffect(() => {
    if (getMobileEnv().accountDataSource !== "backend" || !backendEmail || !resetAppliesToProvider) {
      setVisible(false);
      return undefined;
    }
    let cancelled = false;
    void (async () => {
      try {
        const { getEmailPasswordCredentialOwner } = await import("@mobile/auth/emailPasswordAuth");
        const firebaseOwner = await getEmailPasswordCredentialOwner();
        const backendFirebaseId = resolveMobileSessionFirebaseId(sessionSnapshot);
        const canChangeInPlace =
          Boolean(firebaseOwner) &&
          Boolean(backendFirebaseId && firebaseOwner && backendFirebaseId === firebaseOwner.uid) &&
          Boolean(backendEmail && firebaseOwner?.email?.trim().toLowerCase() === backendEmail);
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

  const send = async () => {
    if (pending) {
      return;
    }
    setPending(true);
    try {
      const { sendEmailPasswordReset } = await import("@mobile/auth/emailPasswordAuth");
      try {
        await sendEmailPasswordReset(backendEmail);
      } catch (error) {
        const { toEmailAuthErrorKind } = await import("@mobile/auth/emailAuthErrorKind");
        if (toEmailAuthErrorKind(error) === "rate-limit") {
          throw error;
        }
      }
      toast.show(tc(authEmailNoticeMessages.resetEmailSent));
    } catch (error) {
      const { emailAuthErrorCopy, toEmailAuthErrorKind } = await import("@mobile/auth/emailAuthErrorKind");
      toast.show(tc(emailAuthErrorCopy[toEmailAuthErrorKind(error)]));
    } finally {
      setPending(false);
    }
  };

  return { pending, send, visible: visible && Boolean(backendEmail) };
}
