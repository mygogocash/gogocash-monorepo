import { useEffect } from "react";

import { isUserProfileResponse } from "@mobile/api/profileTypes";
import { syncProfileSessionFields } from "@mobile/auth/syncProfileSessionFields";
import type { MobileSessionIdentity } from "@mobile/auth/session";

export function useSyncProfileSessionFields(
  profile: unknown,
  requestIdentity?: MobileSessionIdentity,
): void {
  useEffect(() => {
    if (!isUserProfileResponse(profile) || !requestIdentity) {
      return;
    }

    void syncProfileSessionFields(profile, requestIdentity);
  }, [profile, requestIdentity]);
}
