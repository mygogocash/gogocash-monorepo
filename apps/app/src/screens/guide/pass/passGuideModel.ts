import type { useGoGoPassPurchase } from "@mobile/billing/useGoGoPassPurchase";

type Billing = Pick<ReturnType<typeof useGoGoPassPurchase>, "errorCode" | "phase" | "unavailableReason">;

/** The one line under the offer that says where the membership stands; English for tc(). */
export type PassNotice = { body: string; title: string | null; tone: "active" | "info" };

/**
 * GoGoPass in the design guide (owner, 2026-10-18): the same states today's
 * page tells apart, in the same words, as one notice. Active says whether the
 * benefits are ready; otherwise the reason checkout is unavailable, if any.
 */
export function passNotice(billing: Billing, active: boolean, benefitsReady: boolean): PassNotice | null {
  if (active) {
    return {
      body: benefitsReady
        ? "Your GoGoPass benefits are ready."
        : "Benefits are paused while we verify your membership. No new benefit will be spent until verification succeeds.",
      title: "GoGoPass is active",
      tone: "active",
    };
  }
  switch (billing.unavailableReason) {
    case null:
    case undefined:
      return null;
    case "operation_in_progress":
      return { body: "Finishing your current membership action…", title: null, tone: "info" };
    case "pilot_closed":
      return { body: "Pilot enrollment is currently full.", title: null, tone: "info" };
    case "launch_scheduled":
      return { body: "GoGoPass enrollment opens after the current quest window. Check back soon.", title: null, tone: "info" };
    case "status_loading":
      return { body: "Checking your GoGoPass status…", title: null, tone: "info" };
    default:
      return { body: "Online checkout isn't available right now. Please try again later.", title: null, tone: "info" };
  }
}

/** What went wrong with the last checkout step, in today's words; null when nothing did. */
export function passErrorLine(errorCode: Billing["errorCode"]): string | null {
  if (!errorCode) return null;
  if (errorCode === "purchase_cancelled") return "Purchase was cancelled. You can reopen checkout using the same reserved pilot seat.";
  if (errorCode === "entitlement_pending") {
    return "The store may have completed your purchase. Membership confirmation is still pending. Check membership status before trying again.";
  }
  if (errorCode === "purchase_failed") return "We couldn't confirm whether the store completed this purchase. Check membership status before trying again.";
  if (errorCode === "status_error") return "We couldn't check your GoGoPass status. Check again when your connection is available.";
  return "Could not start GoGoPass checkout. Please try again.";
}

/** "Check membership status" shows when today's page shows it: after an error, mid-action, or active with benefits paused. */
export function passShowsStatusCheck(billing: Billing, active: boolean, benefitsReady: boolean): boolean {
  return billing.phase === "error" || billing.unavailableReason === "operation_in_progress" || (active && !benefitsReady);
}
