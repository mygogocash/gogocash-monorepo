import { haptics, type HapticKind } from "@mobile/lib/haptics";
import { admitValueChanged } from "@mobile/lib/hapticThrottle";
import { motion } from "@mobile/theme/motion";

export { VALUE_CHANGED_MIN_GAP_MS } from "@mobile/lib/hapticThrottle";

/*
 * The policy, read out loud.
 *
 * `lib/haptics` plays the six kinds of the haptic language. Screens used to
 * call it directly, and none of them read `motion.haptic`, which says WHICH
 * kind a moment gets — so every author picked one by feel and the "none"
 * moments could not be expressed at all.
 *
 * A call site here names the MOMENT. The table decides the kind, including
 * deciding that the answer is nothing. That is the only arrangement in which
 * silence is enforceable: `playHaptic("navigate")` is a call that provably
 * fires no motor, and a later author who changes the table changes every
 * call site with it. This is the only way in for app code:
 * haptics-import-guard.test.ts fails any module outside `src/lib/` that
 * imports `lib/haptics` itself.
 */
export type HapticMoment = keyof typeof motion.haptic;

/** What the table may name: a kind of the haptic language, or silence. */
export type HapticPolicyAnswer = HapticKind | "none";

/** Fails the typecheck if the table ever names something the wrapper cannot play. */
const POLICY: Readonly<Record<HapticMoment, HapticPolicyAnswer>> = motion.haptic;

/** The engine the table drives — `lib/haptics` minus its options argument. */
export type HapticEngine = {
  moment: (kind: HapticKind) => Promise<void>;
};

export function playHaptic(
  moment: HapticMoment,
  engine: HapticEngine = haptics,
  now: () => number = Date.now,
): void {
  const kind = POLICY[moment];
  if (kind === "none") return;
  if (kind === "valueChanged" && !admitValueChanged(engine, now())) return;
  /*
   * Fire-and-forget, and caught here as well as inside the wrapper: a press
   * must never wait on the haptics engine, and must never fail because of it
   * (not even when the engine itself throws before returning a promise).
   */
  try {
    engine.moment(kind).catch(() => {});
  } catch {
    // Cosmetic feedback only.
  }
}
