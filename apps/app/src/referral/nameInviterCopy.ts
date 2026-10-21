/*
 * "Did a friend invite you?" copy (NameInviterCard). Catalogue keys
 * (English); the overlay files carry Thai and Vietnamese.
 * Existing strings are reused where they fit (the old sign-in field's label,
 * checking and not-found lines; the Welcome v2 "Have an invite code?" toggle).
 */
export const NAME_INVITER_COPY = {
  title: "Did a friend invite you?",
  body: "Enter their invite code so they get credit for inviting you.",
  rowToggle: "Have an invite code?",
  label: "Your friend's invite code",
  checking: "Checking…",
  found: "Invited by {name}",
  missed: "We don't know that code. Check it with your friend.",
  confirm: "Confirm",
  skip: "Skip",
  successNamed: "{name} will get a bonus when you shop.",
  success: "Your friend will get a bonus when you shop.",
  // While the referral bonus is off (#3101) the answer promises nothing: named,
  // it repeats `found`; unnamed, it says the code was saved (existing copy).
  successNoBonus: "Saved.",
  selfReferral: "That's your own code. Enter the code a friend sent you.",
  alreadyReferred: "Your account already has an inviter.",
  windowClosed: "The time to add an inviter has passed.",
  referralCycle:
    "That person joined through your invite, so they can't be your inviter.",
  unknown: "We couldn't use that code. Check it with your friend.",
  rateLimited: "Too many tries. Please try again later.",
  error: "Something went wrong. Please try again.",
} as const;
