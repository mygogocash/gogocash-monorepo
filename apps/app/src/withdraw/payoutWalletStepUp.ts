import type { RequestStepUpProof } from "@mobile/auth/addSignInProof";

/**
 * #4661 slice 2: the manual MiniPay payout wallet rule (#4901, server side).
 *
 * A MiniPay sign-up is paid only to its MiniPay sign-in wallet. While
 * ADD_SIGN_IN_STEP_UP_ENABLED is off the server refuses any other wallet
 * (403 PAYOUT_WALLET_NOT_SIGN_IN_WALLET). While it is on, another wallet needs
 * a single-use `payout_wallet` proof (400 PAYOUT_WALLET_PROOF_REQUIRED without
 * a usable one), and the payout waits 72 hours before an admin may mark it
 * paid (409 PAYOUT_WALLET_COOLDOWN, answered only on the admin route). The app
 * cannot read the switch: it answers the code the server sends.
 *
 * The proof goes to the one request that asked for it and nowhere else: it
 * is never stored, logged, put in a URL or sent to analytics.
 */

export type PayoutWalletCode =
  | "PAYOUT_WALLET_COOLDOWN"
  | "PAYOUT_WALLET_NOT_SIGN_IN_WALLET"
  | "PAYOUT_WALLET_PROOF_REQUIRED";

/** Member words per code, in English; screens pass them through tc(). */
export const PAYOUT_WALLET_COPY: Readonly<Record<PayoutWalletCode, string>> = {
  // No end time reaches a member (MEMBER_WITHDRAW_FIELDS), so the words name
  // the server's fixed 72 hours (PAYOUT_WALLET_COOLDOWN_MS).
  PAYOUT_WALLET_COOLDOWN:
    "For your safety, we wait 72 hours before paying a withdrawal to a different wallet.",
  PAYOUT_WALLET_NOT_SIGN_IN_WALLET:
    "You can only withdraw to the MiniPay wallet you sign in with.",
  // Reused: the add routes' "confirm first" line, already in Thai and Vietnamese.
  PAYOUT_WALLET_PROOF_REQUIRED:
    "For your security, confirm it's you first, then try again.",
};

/** The member words for one of the three codes, else null (the caller keeps its fallback). */
export function payoutWalletErrorCopy(error: unknown): string | null {
  if (!(error instanceof Error)) return null;
  const code = (error as { code?: string }).code;
  if (
    code === "PAYOUT_WALLET_COOLDOWN" ||
    code === "PAYOUT_WALLET_NOT_SIGN_IN_WALLET" ||
    code === "PAYOUT_WALLET_PROOF_REQUIRED"
  ) {
    return PAYOUT_WALLET_COPY[code];
  }
  return null;
}

/** The server asks for "Confirm it's you" before this payout. */
function asksForPayoutWalletProof(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const { code, status } = error as { code?: string; status?: number };
  return status === 400 && code === "PAYOUT_WALLET_PROOF_REQUIRED";
}

/**
 * Sends one manual MiniPay withdrawal. When the server asks for "Confirm it's
 * you" first, opens the sheet with purpose `payout_wallet` and sends the same
 * request once more, with the proof. Exactly one retry: whatever it answers is
 * final, so a refused proof reaches the caller as an error and the member's
 * next tap asks again. Closing the sheet sends nothing more and passes the
 * server's answer on. Every other answer, the 403 included, passes through
 * untouched, with no sheet.
 *
 * `proven` is true only when the request went through with a proof: that
 * payout waits out the server's cool-down.
 */
export async function sendWithPayoutWalletProof<T>(
  send: (reauthProof?: string) => Promise<T>,
  requestProof: RequestStepUpProof,
): Promise<{ proven: boolean; result: T }> {
  try {
    return { proven: false, result: await send() };
  } catch (error) {
    if (!asksForPayoutWalletProof(error)) throw error;
    const proof = await requestProof({
      again: false,
      purpose: "payout_wallet",
      support: false,
    });
    if (!proof) throw error;
    return { proven: true, result: await send(proof) };
  }
}
