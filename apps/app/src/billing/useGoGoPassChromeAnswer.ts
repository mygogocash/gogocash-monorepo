import { useEffect, useState } from "react";

import type { HiddenLiveFeatureState } from "@gogocash/contracts";

import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { getMobileEnv } from "@mobile/config/env";
import { useRegion } from "@mobile/i18n/LocaleProvider";
import { fetchAppChrome } from "@mobile/navigation/appChrome";
import { resolveBottomNavMarket } from "@mobile/navigation/bottomNavMarketItems";

/**
 * The market's own `feature.gogopass` answer, for the gates that may sell
 * GoGoPass to a non-member (brief sections 9 and 10: the app-chrome gate is the
 * runtime hide, the country gate and the rollout cohort gate).
 *
 * `useSessionAppChromeStatus` settles on the compiled default when GET
 * /app-chrome fails on a cold start, and the compiled default for GoGoPass is
 * "live". That is right for a nav bar and wrong for a sales gate, so this
 * hook asks `fetchAppChrome` directly: it resolves with the network answer,
 * else the last good answer from earlier in this session, else `undefined`.
 * Only a real answer is reported; `gogopass: null` means the market never
 * answered, which every caller treats as not available.
 *
 * The market is resolved exactly as `useSessionAppChromeStatus` resolves it.
 * `enabled: false` makes no request and reports no answer.
 */
export type GoGoPassChromeAnswer = {
  /** feature.gogopass from the network or the last good answer; null when there is none. */
  readonly gogopass: HiddenLiveFeatureState | null;
  /** The request for this market has resolved (with or without an answer). */
  readonly settled: boolean;
};

const NO_ANSWER: GoGoPassChromeAnswer = { gogopass: null, settled: false };

export function useGoGoPassChromeAnswer(enabled = true): GoGoPassChromeAnswer {
  const session = useMobileSessionSnapshot();
  const { region } = useRegion();
  const market = resolveBottomNavMarket(
    typeof session?.market === "string" ? session.market : undefined,
    region,
  );
  const [answer, setAnswer] = useState<{
    readonly gogopass: HiddenLiveFeatureState | null;
    readonly market: string;
  } | null>(null);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    void fetchAppChrome(getMobileEnv().apiUrl, fetch, market)
      .catch(() => undefined)
      .then((chrome) => {
        if (!cancelled) setAnswer({ gogopass: chrome?.features.gogopass ?? null, market });
      });
    return () => {
      cancelled = true;
    };
  }, [enabled, market]);

  if (!enabled || !answer || answer.market !== market) return NO_ANSWER;
  return { gogopass: answer.gogopass, settled: true };
}
