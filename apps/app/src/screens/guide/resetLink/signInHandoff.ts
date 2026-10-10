/**
 * One-shot hand-over from the reset-link page to the sign-in page: after a new
 * password, email sign-in opens with the address filled; from an old link, the
 * "Forgot password?" step opens with it and asks for a new link straight away.
 *
 * Memory only, never persisted or put in the URL (it carries an address). The
 * sign-in page peeks while it builds its first state and spends it once, so a
 * reload or a later visit opens the page as usual. No imports.
 */

export type SignInHandoff = { email: string; then: "signIn" | "newLink" };

let pending: SignInHandoff | null = null;

export function handOverToSignIn(handoff: SignInHandoff): void {
  pending = handoff;
}

export function peekSignInHandoff(): SignInHandoff | null {
  return pending;
}

export function spendSignInHandoff(): void {
  pending = null;
}
