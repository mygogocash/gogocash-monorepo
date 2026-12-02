/**
 * Stage 3 of the support AI: drafts inside the Customer Inbox.
 *
 * Staff ask for a draft on one chat (`POST`); the API reads the chat's
 * newest customer message and the messages before it, asks the model, and
 * stores what it wrote for that message. Asking again for the same message
 * returns the stored draft and spends nothing (`duplicate: true`). Nothing is
 * ever sent to the customer: staff copy the draft into the reply box, edit it
 * and press Send themselves.
 *
 * - `GET  /admin/customer-inbox/:threadId/ai-draft`: `viewer` floor or
 *   `inbox:view`. Answers whether drafts are on here and the chat's newest
 *   stored draft (null when none, or when it is older than 90 days). Each
 *   read that returns a draft writes one access-log row,
 *   `ADMIN_V2_SUPPORT_AI_DRAFT_READ_ACTION`, naming the chat's member.
 * - `POST /admin/customer-inbox/:threadId/ai-draft`: `support` floor or
 *   `inbox:manage`, 10 a minute per admin. 503
 *   `SUPPORT_AI_DRAFTS_DISABLED` while drafts are off (nothing is stored or
 *   spent); 409 `SUPPORT_AI_NO_CUSTOMER_MESSAGE` when the chat has no customer
 *   text to answer. Every answered request writes one Platform activity row
 *   with ids, the outcome and the cost only, never the words.
 *
 * Both are limited to the admin's markets: a chat outside them is 404, like a
 * missing one. Not readable through the admin MCP.
 */

export function adminV2SupportAiDraftPath(threadId: string): string {
  return `/admin/customer-inbox/${encodeURIComponent(threadId)}/ai-draft`;
}

export const ADMIN_V2_SUPPORT_AI_DRAFT_READ_ACTION =
  "support_inbox.ai_draft_viewed";
export const ADMIN_V2_SUPPORT_AI_DRAFT_REQUEST_ACTION =
  "support_inbox.ai_draft_requested";

export const ADMIN_V2_SUPPORT_AI_DRAFTS_DISABLED = "SUPPORT_AI_DRAFTS_DISABLED";
export const ADMIN_V2_SUPPORT_AI_NO_CUSTOMER_MESSAGE =
  "SUPPORT_AI_NO_CUSTOMER_MESSAGE";

/**
 * Why the AI handed the chat to staff instead of drafting.
 * - `disabled`: drafts were switched off, or the AI could not start.
 * - `budget_spent`: this month's spending cap is reached.
 * - `forced_signal`: the customer asked for a person, or wrote something
 *   staff must handle (a threat, a complaint to a regulator).
 * - `lookup_error`: the member's orders, claims or withdrawals could not be
 *   read.
 * - `refusal`, `too_many_rounds`, `invalid_output`, `api_error`: the model
 *   gave no usable answer.
 * - Any reason the model itself gave in its handoff (`account_change`,
 *   `payment_dispute` and so on) is passed through as written.
 */
export type AdminV2SupportAiHandoffReason = string;

export const ADMIN_V2_SUPPORT_AI_DECISIONS = [
  "reply",
  "clarify",
  "handoff",
  "no_reply",
] as const;
export type AdminV2SupportAiDecision =
  (typeof ADMIN_V2_SUPPORT_AI_DECISIONS)[number];

export type AdminV2SupportAiDraft = {
  /** The customer message this draft answers. */
  messageId: string;
  /** `handoff`: the AI wrote no reply; staff answer. */
  kind: "draft" | "handoff";
  /** Null on a `handoff`. */
  decision: AdminV2SupportAiDecision | null;
  /** The reply as chat bubbles, in order. Empty on a handoff. */
  bubbles: string[];
  /** The AI suggests ending with a sticker. */
  sticker: boolean;
  handoffReason: AdminV2SupportAiHandoffReason | null;
  handoffPriority: "normal" | "high" | null;
  /** A short note for staff, in Thai, when the AI hands over. */
  summaryForStaff: string | null;
  /** Fact keys staff should check before sending (fee, form link...). */
  recheck: string[];
  confidence: "high" | "medium" | "low" | null;
  /** Which lookups the AI ran (orders, claims, withdrawals, facts...). */
  lookupsUsed: string[];
  /** ISO time the draft was written. */
  createdAt: string;
};

export type AdminV2SupportAiDraftView = {
  /** Drafts are switched on and configured here. False: hide the panel. */
  enabled: boolean;
  draft: AdminV2SupportAiDraft | null;
};

export type AdminV2SupportAiDraftResult = {
  enabled: true;
  draft: AdminV2SupportAiDraft;
  /** The message already had a draft; it was returned and nothing was spent. */
  duplicate: boolean;
};

/** The reply-box text a draft fills in: its bubbles, one blank line apart. */
export function adminV2SupportAiDraftText(
  draft: AdminV2SupportAiDraft,
): string {
  return draft.bubbles.join("\n\n");
}
