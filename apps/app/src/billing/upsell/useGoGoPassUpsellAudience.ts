import { useMemo } from "react";
import { Platform } from "react-native";

import { detectLineMiniAppRuntime } from "@mobile/account/lineAppSignInCompleteness";
import { useGoGoPassChromeAnswer } from "@mobile/billing/useGoGoPassChromeAnswer";
import { isGoGoPassEnabled, isGoGoPassUpsellEnabled } from "@mobile/config/featureFlags";
import { toGoGoPassClientPlatform } from "@mobile/screens/v2/me/meV2Model";
import { useMeGoGoPassStatus } from "@mobile/screens/v2/me/useMeGoGoPassStatus";

import {
  resolveGoGoPassUpsellAudience,
  resolveGoGoPassUpsellBuildGate,
  resolveGoGoPassUpsellVisible,
  type GoGoPassUpsellAudience,
} from "./gogoPassUpsellModel";

/**
 * Whether any upsell code may mount at all: both build flags on
 * (`EXPO_PUBLIC_ENABLE_GOGOPASS_UPSELL` fails closed) and not inside the LINE
 * MINI App. Screens check this BEFORE rendering an upsell component, so a
 * build with the flag off runs no upsell hook, request or storage read.
 */
export function isGoGoPassUpsellBuildEnabled(): boolean {
  return resolveGoGoPassUpsellBuildGate({
    gogopassEnabled: isGoGoPassEnabled(),
    inLineMiniApp: detectLineMiniAppRuntime(),
    upsellEnabled: isGoGoPassUpsellEnabled(),
  });
}

/**
 * The server-side audience for the upsell moments. Mount only under
 * `isGoGoPassUpsellBuildEnabled()`: it reads the market's app-chrome answer
 * (which needs the app's LocaleProvider) and GET /customer-billing/gogopass,
 * sharing the Me card's cached status query. Like /membership, only the
 * market's real "live" answer counts, never the compiled default a failed
 * cold-start fetch settles on.
 */
export function useGoGoPassUpsellAudience(): GoGoPassUpsellAudience {
  const buildGate = isGoGoPassUpsellBuildEnabled();
  const chrome = useGoGoPassChromeAnswer(buildGate);
  const visible = resolveGoGoPassUpsellVisible({
    buildGate,
    chromeGoGoPass: chrome.settled ? (chrome.gogopass ?? undefined) : undefined,
  });
  const status = useMeGoGoPassStatus(visible);
  // Memoised on the status so consumers can key effects on the audience.
  return useMemo(
    () =>
      resolveGoGoPassUpsellAudience({
        data: status.data,
        now: Date.now(),
        platform: toGoGoPassClientPlatform(Platform.OS),
        state: status.state,
        visible,
      }),
    [status.data, status.state, visible],
  );
}
