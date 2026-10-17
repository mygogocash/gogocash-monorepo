/** The 2 required ticks on the sign-in sheet (privacy notice + terms, age 20+). */
export type SignInTicks = {
  readonly ageAttested: boolean;
  readonly privacyAccepted: boolean;
};

/** Sign-in may go ahead only once both boxes are ticked. */
export function isSignInAgreed({
  ageAttested,
  privacyAccepted,
}: SignInTicks): boolean {
  return ageAttested && privacyAccepted;
}

/**
 * Which boxes "Accept all" flips: with both ticked it clears both, otherwise
 * it ticks whichever is still empty.
 */
export function acceptAllFlips(ticks: SignInTicks): {
  age: boolean;
  privacy: boolean;
} {
  if (isSignInAgreed(ticks)) return { age: true, privacy: true };
  return { age: !ticks.ageAttested, privacy: !ticks.privacyAccepted };
}
