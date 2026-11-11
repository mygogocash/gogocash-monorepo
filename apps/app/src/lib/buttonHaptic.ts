import type { HapticMoment } from "@mobile/lib/hapticMoment";

/*
 * What a kit button plays when its caller says nothing (owner, 2026-11-10,
 * #6058 task 6).
 *
 * A PRIMARY button is the tap that starts the work the member asked for, so it
 * plays `primaryPress`. A secondary or text button is silent: most of them
 * navigate, open or dismiss, and a phone that buzzes on every touch feels
 * cheap. The table (`motion.haptic`) still decides the kind, and whether the
 * answer is nothing at all.
 *
 * The default is for a button whose tap plays no haptic of its own. Where the
 * handler already plays one on the tap (a `commit`, a `refused`, a
 * `primaryPress` of its own), or the tap only navigates or dismisses, the
 * call site says so: `haptic={undefined}` for "nothing here", or a moment the
 * policy keeps silent (`haptic="navigate"`). One tap, one haptic.
 *
 * This lives apart from `lib/hapticMoment` on purpose: it only reads a prop,
 * and a test that fakes `playHaptic` by replacing that module must not lose it.
 */
type ButtonRole = "primary" | "secondary";

/** The haptic prop every kit button takes. */
export type ButtonHapticProps = {
  /**
   * The moment a tap plays. Left out, a primary button plays `primaryPress`
   * and any other button plays nothing. Written out as `haptic={undefined}`,
   * it is an answer too: this button plays nothing.
   */
  readonly haptic?: HapticMoment;
};

const FALLBACK: Readonly<Record<ButtonRole, HapticMoment | undefined>> = {
  primary: "primaryPress",
  secondary: undefined,
};

/**
 * The moment a button's tap plays, or `undefined` for none.
 *
 * `"haptic" in props`, not a destructuring default: a default fills in for an
 * explicit `undefined` as well, and the caller who wrote `haptic={undefined}`
 * asked for silence.
 */
export function buttonHaptic(props: ButtonHapticProps, role: ButtonRole): HapticMoment | undefined {
  return "haptic" in props ? props.haptic : FALLBACK[role];
}
