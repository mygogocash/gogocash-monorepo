import { haptics, type HapticKind } from "@mobile/lib/haptics";
import { motion } from "@mobile/theme/motion";

/*
 * The policy, read out loud.
 *
 * `lib/haptics` plays the five kinds of the haptic language, and many screens
 * call it directly. What none of them read is `motion.haptic`, which says
 * WHICH kind a moment gets — so every author picked one by feel and the
 * "none" moments could not be expressed at all.
 *
 * A call site here names the MOMENT. The table decides the kind, including
 * deciding that the answer is nothing. That is the only arrangement in which
 * silence is enforceable: `playHaptic("navigate")` is a call that provably
 * fires no motor, and a later author who changes the table changes every
 * call site with it.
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
): void {
  const kind = POLICY[moment];
  if (kind === "none") return;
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
