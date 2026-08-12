import { useEffect } from "react";

import type { MobileSession } from "@mobile/auth/session";
import { getMobileEnv } from "@mobile/config/env";
import { repairConsentAccountLinkOnce } from "@mobile/pdpa/consentAccountLinkRepair";

export function ConsentAccountLinkBridge({
  session,
}: {
  session: MobileSession | null;
}): null {
  const env = getMobileEnv();

  useEffect(() => {
    if (env.accountDataSource !== "backend" || !session?.access_token) {
      return;
    }
    void repairConsentAccountLinkOnce({ apiUrl: env.apiUrl, session });
  }, [env.accountDataSource, env.apiUrl, session]);

  return null;
}
