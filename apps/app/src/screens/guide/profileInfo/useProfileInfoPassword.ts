import { useEffect, useRef, useState } from "react";

import { NO_CURRENT_USER_CODE } from "@mobile/auth/emailAuthErrorKind";
import {
  mobileSessionMatchesIdentity,
  resolveMobileSessionFirebaseIds,
  resolveMobileSessionIdentity,
  type MobileSession,
} from "@mobile/auth/session";
import { getSharedSessionStore } from "@mobile/auth/sharedSessionStore";
import { getMobileEnv } from "@mobile/config/env";
import { useToast } from "@mobile/hooks/useToast";
import { authEmailNoticeMessages } from "@mobile/i18n/toastMessages";
import { useCopy } from "@mobile/i18n/useCopy";

import type { CurrentPasswordResult, ProfileInfoPasswordActions } from "./ProfileInfoPasswordSheet";

type FirebaseOwner = { email: string | null; uid: string };

// Today's direct dynamic import, as Account Settings' change-password card does.
// v2's shared loadFirebaseAuth chunk is part of its lazy-Firebase work (#2943),
// which production has not taken.
const loadEmailPasswordAuth = () => import("@mobile/auth/emailPasswordAuth");

const lower = (value: unknown) => (typeof value === "string" ? value.trim().toLowerCase() : "");

function accountChanged(): Error {
  return Object.assign(new Error("The signed-in account changed."), { code: NO_CURRENT_USER_CODE });
}

/**
 * Change password, option 1. The row shows only when this account has an email
 * password AND the signed-in Firebase user is this same account (same check as
 * Account Settings' change-password card); otherwise null hides it. Same account
 * = the session's `firebaseId` or, #3664, its `passwordLoginId`. Step 1
 * signs in again with the current password, step 2 sets the new one. Also the
 * design-mix Account Settings row, where the session can still be loading (null
 * keeps it hidden).
 */
export function useProfileInfoPassword(session: MobileSession | null): ProfileInfoPasswordActions | null {
  const tc = useCopy();
  const toast = useToast();
  const [owner, setOwner] = useState<FirebaseOwner | null>(null);
  const formOwner = useRef(resolveMobileSessionIdentity(session));
  if (!formOwner.current) formOwner.current = resolveMobileSessionIdentity(session);
  const email = lower(session?.email);

  useEffect(() => {
    // Test data has no real Firebase session — nothing to change.
    if (getMobileEnv().accountDataSource !== "backend") return undefined;
    if (!session) {
      setOwner(null);
      return undefined;
    }
    let cancelled = false;
    void (async () => {
      try {
        const firebaseOwner = await (await loadEmailPasswordAuth()).getEmailPasswordCredentialOwner();
        const sessionLogins = resolveMobileSessionFirebaseIds(session);
        const agree =
          Boolean(firebaseOwner && formOwner.current && mobileSessionMatchesIdentity(session, formOwner.current)) &&
          Boolean(firebaseOwner && sessionLogins.includes(firebaseOwner.uid)) &&
          Boolean(email && lower(firebaseOwner?.email) === email);
        if (!cancelled) setOwner(agree ? firebaseOwner : null);
      } catch {
        // A probe failure leaves the row hidden rather than offering a change that cannot work.
        if (!cancelled) setOwner(null);
      }
    })();
    return () => {
      cancelled = true;
    };
    // The account's own fields, as Account Settings: a fresh snapshot object alone is no reason to ask again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [email, session?._id, session?.access_token]);

  if (!owner) return null;

  const stillSameAccount = async () => {
    const store = await getSharedSessionStore();
    const backendOwner = formOwner.current;
    if (!store || !backendOwner || !mobileSessionMatchesIdentity(await store.getSession(), backendOwner)) throw accountChanged();
  };

  const showError = async (error: unknown) => {
    // Never show raw Firebase words — today's approved copy per kind.
    const { emailAuthErrorCopy, toEmailAuthErrorKind } = await import("@mobile/auth/emailAuthErrorKind");
    toast.show(tc(emailAuthErrorCopy[toEmailAuthErrorKind(error)]));
  };

  return {
    async change(password: string) {
      try {
        await stillSameAccount();
        await (await loadEmailPasswordAuth()).changeEmailPassword(password, owner.uid);
        await stillSameAccount();
        toast.show(tc(authEmailNoticeMessages.passwordChanged));
        return true;
      } catch (error) {
        await showError(error);
        return false;
      }
    },
    async confirmCurrent(password: string): Promise<CurrentPasswordResult> {
      try {
        await stillSameAccount();
        await (await loadEmailPasswordAuth()).confirmEmailPassword(password, owner.uid);
        return "ok";
      } catch (error) {
        const { toEmailAuthErrorKind } = await import("@mobile/auth/emailAuthErrorKind");
        if (toEmailAuthErrorKind(error) === "invalid-credentials") return "wrong";
        await showError(error);
        return "error";
      }
    },
    onForgot() {
      void (async () => {
        try {
          await (await loadEmailPasswordAuth()).sendEmailPasswordReset(email);
        } catch (error) {
          // Only a rate limit is worth telling; anything else keeps the neutral notice (as Account Settings).
          const { toEmailAuthErrorKind } = await import("@mobile/auth/emailAuthErrorKind");
          if (toEmailAuthErrorKind(error) === "rate-limit") {
            await showError(error);
            return;
          }
        }
        // Neutral words on purpose: the same notice whether or not the address has an account.
        toast.show(tc(authEmailNoticeMessages.resetEmailSent));
      })();
    },
  };
}
