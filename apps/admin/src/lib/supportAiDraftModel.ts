import type { AdminV2SupportAiDraft } from "@gogocash/contracts";

/**
 * Pure helpers for the Customer Inbox's AI draft (support AI stage 3),
 * shared by both inbox pages and the mock API.
 */

/** Fact keys the AI asks staff to check, in plain words. */
const RECHECK_LABELS: Record<string, string> = {
  "withdraw-min": "Minimum withdrawal",
  "withdraw-fee": "Withdrawal fee",
  "withdraw-time": "Withdrawal time",
  "missing-order-form": "Missing-order form link",
  "quest-prize": "Quest prize",
  "store-rates": "Store cashback rates",
  "approval-time": "Cashback approval time",
  "claim-window": "Claim window",
  "referral-bonus": "Referral bonus",
};

export function recheckLabel(key: string): string {
  return RECHECK_LABELS[key] ?? key;
}

/** Why the AI handed the chat to staff, in plain words. */
const HANDOFF_LABELS: Record<string, string> = {
  disabled: "AI drafts are switched off.",
  budget_spent: "This month's AI budget is used up.",
  forced_signal:
    "The customer asked for a person, or wrote something staff must handle.",
  lookup_error: "The member's records couldn't be read.",
  refusal: "The AI wouldn't answer this one.",
  too_many_rounds: "The AI couldn't finish an answer.",
  invalid_output: "The AI's answer couldn't be used.",
  api_error: "The AI couldn't be reached.",
};

export function handoffLabel(reason: string | null): string {
  if (!reason) return "The AI suggests a person answers.";
  return (
    HANDOFF_LABELS[reason] ?? `The AI suggests a person answers (${reason}).`
  );
}

/**
 * The newest typed customer message in a loaded chat, or null. The draft
 * names the message it answers; another id means the customer wrote again.
 */
export function latestCustomerMessageId(
  messages: readonly {
    id: string;
    direction: string;
    body: string;
    kind?: string | null;
  }[],
): string | null {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i];
    if (
      m.direction === "inbound" &&
      (m.kind ?? "text") === "text" &&
      m.body.trim()
    ) {
      return m.id;
    }
  }
  return null;
}

/** A draft the reply box can take: it has words to send. */
export function draftIsUsable(draft: AdminV2SupportAiDraft): boolean {
  return draft.kind === "draft" && draft.bubbles.some((b) => b.trim() !== "");
}
