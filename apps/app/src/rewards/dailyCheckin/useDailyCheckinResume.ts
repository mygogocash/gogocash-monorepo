import { useContext, useEffect, useRef } from "react";
import { AppState } from "react-native";
import { NavigationContext } from "expo-router/react-navigation";

import {
  DAILY_REWARDS_RESET_RETRY_LIMIT,
  DAILY_REWARDS_RESET_RETRY_MS,
  msUntilDailyRewardsReset,
} from "./dailyCheckinModel";

/**
 * Keeps the Daily Rewards card on the right Bangkok day. `onResume` runs:
 *
 * - when the screen regains focus (a retained tab coming back),
 * - when the app returns to the foreground (a suspended app runs no timers),
 * - just after `next_reset_at`, the server's next Bangkok midnight.
 *
 * The reset timer is scheduled per distinct `nextResetAt`. If the refetch
 * returns the same value (a device clock running ahead of the server, which
 * has not rolled the day yet), it retries every `DAILY_REWARDS_RESET_RETRY_MS`
 * up to `DAILY_REWARDS_RESET_RETRY_LIMIT` times; a new value cancels the rest
 * and schedules afresh, so it can never spin. The navigation
 * context is read directly (undefined outside a navigator means "no focus
 * events"), so the hook works in any tree.
 *
 * Local on purpose: when `codex/in-app-chat`'s `useRefetchOnLiveResume` lands,
 * this can delegate the focus and foreground half to it.
 */
export function useDailyCheckinResume(input: {
  readonly enabled: boolean;
  readonly nextResetAt: string | null;
  readonly onResume: () => void;
  readonly now?: () => number;
}): void {
  const { enabled, nextResetAt } = input;
  const onResumeRef = useRef(input.onResume);
  onResumeRef.current = input.onResume;
  const nowRef = useRef(input.now ?? Date.now);
  nowRef.current = input.now ?? Date.now;
  const navigation = useContext(NavigationContext);

  useEffect(() => {
    if (!enabled || !navigation) return;
    return navigation.addListener("focus", () => onResumeRef.current());
  }, [enabled, navigation]);

  useEffect(() => {
    if (!enabled) return;
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") onResumeRef.current();
    });
    return () => subscription.remove();
  }, [enabled]);

  useEffect(() => {
    if (!enabled || !nextResetAt) return;
    const delay = msUntilDailyRewardsReset(nextResetAt, nowRef.current());
    if (delay === null) return;
    let retries = 0;
    let timer: ReturnType<typeof setTimeout>;
    const fire = () => {
      onResumeRef.current();
      // Still mounted with the same `nextResetAt` means the day has not rolled
      // on the server yet: try again shortly, a bounded number of times.
      if (retries >= DAILY_REWARDS_RESET_RETRY_LIMIT) return;
      retries += 1;
      timer = setTimeout(fire, DAILY_REWARDS_RESET_RETRY_MS);
    };
    timer = setTimeout(fire, delay);
    return () => clearTimeout(timer);
  }, [enabled, nextResetAt]);
}
