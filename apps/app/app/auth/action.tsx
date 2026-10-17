import { Redirect } from "expo-router";

import { isDesignMixOn } from "@mobile/design/designMix";
import { ResetLinkRoute } from "@mobile/screens/guide/resetLink/ResetLinkRoute";

/**
 * Where a Firebase email action lands once its action URL points here (a
 * Firebase setting, the team's to change). Local design mix only for now: the
 * reset-link page, design A. Every other build keeps going Home.
 */
export default function AuthActionRoute() {
  return isDesignMixOn("guideResetLink") ? (
    <ResetLinkRoute />
  ) : (
    <Redirect href="/" />
  );
}
