/**
 * The new password and its confirmation on Reset password and Accept invite.
 * Both pages keep their submit on and say on submit what is wrong, one field
 * at a time, instead of a grey button with no words (#5705 P2-18, review r1
 * L3).
 */
export const MIN_PASSWORD = 8;

export const PASSWORDS_DONT_MATCH = "Passwords don't match";
export const TYPE_PASSWORD_AGAIN = "Type the password again.";

/** `short` belongs to the password; the other two to the confirmation. */
export type PasswordPairProblem = "short" | "confirmEmpty" | "mismatch";

/** The first thing wrong with the pair, or null when it can be sent. */
export function passwordPairProblem(
  password: string,
  confirm: string,
): PasswordPairProblem | null {
  if (password.length < MIN_PASSWORD) return "short";
  if (confirm.length === 0) return "confirmEmpty";
  if (password !== confirm) return "mismatch";
  return null;
}
