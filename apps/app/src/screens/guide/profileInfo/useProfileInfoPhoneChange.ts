import { useMemo } from "react";
import { Platform } from "react-native";

import { resolveProfilePhone } from "@mobile/account/profileIdentity";
import { isProfilePhoneLinkSupported } from "@mobile/auth/phoneLink";
import {
  resolveMobileSessionIdentity,
  type MobileSession,
} from "@mobile/auth/session";
import { getSharedSessionStore } from "@mobile/auth/sharedSessionStore";
import { getMobileEnv } from "@mobile/config/env";
import { useToast } from "@mobile/hooks/useToast";
import { useCopy } from "@mobile/i18n/useCopy";
import { playHaptic } from "@mobile/lib/hapticMoment";

import { createPhoneChangeFlow } from "./phoneChangeFlow";
import type { ProfileInfoPhoneChangeActions } from "./ProfileInfoPhoneChangeSheet";
import { PROFILE_INFO_GUIDE_COPY as COPY } from "./profileInfoGuideCopy";

// Firebase phone sign-in loads on use, as the Verify Phone page does.
const loadFirebasePhoneAuth = () => import("@mobile/auth/firebasePhoneAuth");

/**
 * #3665 change phone number on Personal Information. Null hides เปลี่ยน: test
 * data, no number on this device, no signed-in session, or a platform that
 * cannot send the code. Each opening of the sheet starts a new flow for the
 * account signed in now.
 */
export function useProfileInfoPhoneChange(
  session: MobileSession | null,
): ProfileInfoPhoneChangeActions | null {
  const tc = useCopy();
  const toast = useToast();
  const currentPhone = resolveProfilePhone(session).trim();
  const identity = resolveMobileSessionIdentity(session);
  const ownerToken = identity?.accessToken ?? "";
  const ownerId = identity?.accountId ?? null;

  return useMemo<ProfileInfoPhoneChangeActions | null>(() => {
    const env = getMobileEnv();
    if (
      env.accountDataSource !== "backend" ||
      !currentPhone ||
      !ownerToken ||
      !isProfilePhoneLinkSupported(Platform.OS)
    )
      return null;
    return {
      currentPhone,
      onChanged() {
        toast.show(tc(COPY.phoneChanged));
        playHaptic("saveLanded");
      },
      onRefreshed() {
        toast.show(tc(COPY.phoneChangeRefreshed));
      },
      start: (sendSms) =>
        createPhoneChangeFlow({
          accountDataSource: env.accountDataSource,
          apiUrl: env.apiUrl,
          confirmSms: async (confirmation, code, options) =>
            (await loadFirebasePhoneAuth()).confirmPhoneOtp(
              confirmation,
              code,
              options,
            ),
          currentPhone,
          getStore: () => getSharedSessionStore(),
          owner: { accessToken: ownerToken, accountId: ownerId },
          sendSms,
        }),
    };
  }, [currentPhone, ownerId, ownerToken, tc, toast]);
}
