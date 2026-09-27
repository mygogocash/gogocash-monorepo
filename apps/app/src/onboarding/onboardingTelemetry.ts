import type {
  EventPayloadMap,
  OnboardingExitAction,
} from "@gogocash/analytics-schema";

import type { OnboardingExperience } from "@mobile/onboarding/onboardingSeen";

/*
 * The four onboarding_* events (Welcome & Get started brief §9).
 *
 * Consent reality (D8): every event goes through the typed bus, which drops
 * it until the member answers the analytics consent prompt, and that prompt
 * comes after the first settled Home. So a first-launch Welcome normally
 * sends nothing. That is by design; server metrics are the source of truth.
 * Nothing here buffers or relabels events to get around it.
 *
 * The session decides WHAT to send and is pure (clock and emitter injected),
 * so onboardingTelemetry.test.ts covers it without a bus.
 */

type OnboardingEventName =
  | "onboarding_started"
  | "onboarding_step_viewed"
  | "onboarding_completed"
  | "onboarding_abandoned";

export type OnboardingEmit = <TName extends OnboardingEventName>(
  event: TName,
  payload: EventPayloadMap[TName],
) => void;

/** Backgrounded at least this long counts as abandoning the Welcome (brief §9). */
export const ONBOARDING_ABANDON_AFTER_MS = 30_000;

export type OnboardingAbandonReason = "backgrounded" | "left_screen";

export type OnboardingSession = {
  start(): void;
  stepViewed(index: number): void;
  complete(exitAction: OnboardingExitAction): void;
  backgrounded(): void;
  foregrounded(): void;
  /** The screen went away without an exit (a deep link replaced it). */
  left(): void;
};

export function createOnboardingSession(options: {
  variant: OnboardingExperience;
  /** `first_launch` from the gate; `replay` from Home's How cashback works. */
  entryPoint: "first_launch" | "replay";
  /** Slide ids in order: `step_name` values and the step count. */
  stepNames: readonly string[];
  emit: OnboardingEmit;
  now?: () => number;
}): OnboardingSession {
  const now = options.now ?? Date.now;
  let startedAt: number | null = null;
  let lastIndex = -1;
  let furthest = -1;
  let backgroundedAt: number | null = null;
  let completed = false;
  let abandoned = false;

  const durationS = () =>
    Math.max(0, Math.round((now() - (startedAt ?? now())) / 1000));
  const lastStepName = () =>
    options.stepNames[Math.max(0, lastIndex)] ?? "unknown";

  function abandon(reason: OnboardingAbandonReason): void {
    if (startedAt === null || completed || abandoned) return;
    abandoned = true;
    options.emit("onboarding_abandoned", {
      last_step_name: lastStepName(),
      duration_s: durationS(),
      abandon_reason: reason,
    });
  }

  return {
    start() {
      if (startedAt !== null) return;
      startedAt = now();
      options.emit("onboarding_started", {
        entry_point: options.entryPoint,
        variant: options.variant,
      });
    },
    stepViewed(index) {
      if (startedAt === null || completed) return;
      const name = options.stepNames[index];
      if (name === undefined || index === lastIndex) return;
      lastIndex = index;
      furthest = Math.max(furthest, index);
      options.emit("onboarding_step_viewed", {
        step_index: index,
        step_name: name,
        total_steps: options.stepNames.length,
      });
    },
    complete(exitAction) {
      if (startedAt === null || completed) return;
      completed = true;
      options.emit("onboarding_completed", {
        duration_s: durationS(),
        steps_skipped: Math.max(
          0,
          options.stepNames.length - (Math.max(0, furthest) + 1),
        ),
        exit_action: exitAction,
      });
    },
    backgrounded() {
      if (backgroundedAt === null) backgroundedAt = now();
    },
    foregrounded() {
      const since = backgroundedAt;
      backgroundedAt = null;
      if (since !== null && now() - since >= ONBOARDING_ABANDON_AFTER_MS) {
        abandon("backgrounded");
      }
    },
    left() {
      abandon("left_screen");
    },
  };
}
