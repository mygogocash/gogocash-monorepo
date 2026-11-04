import { useRouter } from "expo-router";

import { useUiFlag } from "@mobile/analytics/uiFlags";
import {
  HOW_IT_WORKS_FLAG_DEFAULT,
  HOW_IT_WORKS_FLAG_KEY,
  HOW_IT_WORKS_FLAG_VARIANTS,
  HOW_IT_WORKS_ROUTE,
} from "@mobile/howItWorks/howItWorksModel";

/**
 * Whether the ways into "How GoGoCash works" show (the `how-it-works-v1` UI
 * flag, default off). Reactive: a link that appears once flags load is
 * harmless, unlike the onboarding gate, which must not change its mind.
 */
export function useHowItWorksEnabled(): boolean {
  return useUiFlag(HOW_IT_WORKS_FLAG_KEY, HOW_IT_WORKS_FLAG_DEFAULT, HOW_IT_WORKS_FLAG_VARIANTS) === "on";
}

/**
 * The open handler for an entry point, or null while the flag is off, so a
 * caller renders its row or link only when there is somewhere to go.
 */
export function useHowItWorksEntry(): (() => void) | null {
  const enabled = useHowItWorksEnabled();
  const router = useRouter();
  return enabled ? () => router.push(HOW_IT_WORKS_ROUTE as never) : null;
}
