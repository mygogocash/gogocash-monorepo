import { useMemo } from "react";

import { resolveProfileEmail } from "@mobile/account/profileIdentity";
import {
  resolveMobileSessionIdentity,
  type MobileSession,
} from "@mobile/auth/session";
import { getSharedSessionStore } from "@mobile/auth/sharedSessionStore";
import { getMobileEnv } from "@mobile/config/env";
import { useToast } from "@mobile/hooks/useToast";
import { useCopy } from "@mobile/i18n/useCopy";
import { playHaptic } from "@mobile/lib/hapticMoment";

import { createEmailChangeFlow } from "./emailChangeFlow";
import type { ProfileInfoEmailChangeActions } from "./ProfileInfoEmailChangeSheet";
import { PROFILE_INFO_GUIDE_COPY as COPY } from "./profileInfoGuideCopy";

// Firebase loads on use, as the change-password row does (useProfileInfoPassword).
const loadEmailPasswordAuth = () => import("@mobile/auth/emailPasswordAuth");

const lower = (value: unknown) =>
  typeof value === "string" ? value.trim().toLowerCase() : "";

/**
 * #3664 change email on Personal Information. Null hides เปลี่ยน: test data,
 * no email on this device, or no signed-in session. Each opening of the sheet
 * starts a new flow for the account signed in now.
 */
export function useProfileInfoEmailChange(
  session: MobileSession | null,
): ProfileInfoEmailChangeActions | null {
  const tc = useCopy();
  const toast = useToast();
  const currentEmail = lower(resolveProfileEmail(session));
  // The server asks for the new address's password login when the account
  // signs in with email and password (id_password, or a password sign-up).
  const canUsePassword =
    session?.has_email_password === true ||
    lower(session?.provider) === "password";
  const identity = resolveMobileSessionIdentity(session);
  const ownerToken = identity?.accessToken ?? "";
  const ownerId = identity?.accountId ?? null;

  return useMemo<ProfileInfoEmailChangeActions | null>(() => {
    const env = getMobileEnv();
    if (env.accountDataSource !== "backend" || !currentEmail || !ownerToken)
      return null;
    return {
      canUsePassword,
      currentEmail,
      onChanged() {
        toast.show(tc(COPY.emailChanged));
        playHaptic("saveLanded");
      },
      onRefreshed() {
        toast.show(tc(COPY.emailChangeRefreshed));
      },
      start: () =>
        createEmailChangeFlow({
          accountDataSource: env.accountDataSource,
          apiUrl: env.apiUrl,
          currentEmail,
          getStore: () => getSharedSessionStore(),
          owner: { accessToken: ownerToken, accountId: ownerId },
          registerWithEmail: async (email, password) =>
            (await loadEmailPasswordAuth()).registerWithEmail(email, password),
          signInWithEmail: async (email, password) =>
            (await loadEmailPasswordAuth()).signInWithEmail(email, password),
        }),
    };
  }, [canUsePassword, currentEmail, ownerId, ownerToken, tc, toast]);
}
