/**
 * One-shot "this sign-in just created the account" latch for You're in
 * (Welcome & Get started D6).
 *
 * `/welcome` greets a brand-new member, so it must only ever open straight
 * after the sign-in that created the account. A returning member can reach the
 * URL other ways (a shared link, a deep link, a callbackUrl), and would then be
 * greeted as new. CustomerAuthScreen sets the latch when the server said
 * `is_new_user` and the default post-login path is `/welcome`; the route spends
 * it on mount and sends anyone without it to Home.
 *
 * Memory only, never persisted: a cold start, a reload or a later visit has no
 * latch and goes to Home. No imports, so the v2 seam rule holds.
 */

export const YOURE_IN_PATH = "/welcome";

let due = false;

/**
 * Called with the path a completed sign-in is about to open. Latches only for
 * a new account going to You're in; any other landing clears a stale latch.
 */
export function noteSignInLanding(path: string, isNewUser: boolean): void {
  due = isNewUser && path === YOURE_IN_PATH;
}

export function markYoureInDue(): void {
  due = true;
}

export function peekYoureInDue(): boolean {
  return due;
}

export function spendYoureInDue(): void {
  due = false;
}

export function resetYoureInLatchForTests(): void {
  due = false;
}
