import { Redirect, useLocalSearchParams } from "expo-router";
import { useEffect, useState } from "react";

import { captureReferralFromUrl } from "@mobile/auth/pendingReferral";
import { inviteSmartLink } from "@mobile/navigation/smartLinkRoutes";

/**
 * Invite smart link opened in the app (universal link). The code is in the
 * path, which the launch capture does not read, so it is captured here as the
 * `?ref=` link the web flow lands on, then the friend goes home. On the web
 * nginx serves `/i/` from the API's link preview page instead.
 */
export default function InviteSmartLinkRoute() {
  const params = useLocalSearchParams<Record<string, string | string[]>>();
  const { captureUrl, href, homeHref } = inviteSmartLink(params);
  const [target, setTarget] = useState<string | null>(null);

  useEffect(() => {
    setTarget(captureUrl && captureReferralFromUrl(captureUrl) ? href : homeHref);
  }, [captureUrl, href, homeHref]);

  return target ? <Redirect href={target as never} /> : null;
}
