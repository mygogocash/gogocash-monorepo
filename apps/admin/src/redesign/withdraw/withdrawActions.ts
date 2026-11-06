/**
 * The Withdraw page's money actions, on the same endpoints, fields and server
 * checks as the old page (ModalWithdraw, TransferReturnedAction,
 * ManualWithdrawMarkPaid). Nothing here decides whether a payout may move:
 * the API does, and every refusal reaches the admin in words.
 *
 * Who sees an action mirrors the API's guards, so a control is only offered
 * when its request can be accepted:
 * - `PATCH /admin/update-request-withdraw` is `@Roles('approver')` +
 *   `@RequirePermission('withdraw:manage')`, with the Accountant admitted by
 *   `@MoneyApproval('handler')` (#3113).
 * - `PATCH /withdraw/:id/mark-paid` is `@Roles('approver')` +
 *   `@RequirePermission('withdraw:approve')` + `@MoneyApproval()`.
 * With WITHDRAW_APPROVAL_ACCOUNTANT_ONLY=1 the API narrows approve, paid and
 * returned to `withdraw:approve` holders; the browser cannot see that flag,
 * so the API's 403 (which names the role to ask for) is shown as it comes.
 */
import { apiClient } from "@/lib/api";
import client from "@/lib/axios/client";
import { multipartPostConfig } from "@/lib/multipartFormHeaders";
import type { Permission } from "@/lib/rbac";
import { meetsApiRoleFloor } from "@/lib/rbac/roles";

import { isRefusal, refusalWords } from "../ui/refusal";
import type { ManualPayoutTuple } from "./withdrawModel";

type Can = (permission: Permission) => boolean;

/**
 * Approve, reject, ask the member to update details, and record a returned
 * transfer. `withdraw:approve` is included for the Accountant (admitted by
 * `@MoneyApproval('handler')` with the flag off) and for every holder once
 * WITHDRAW_APPROVAL_ACCOUNTANT_ONLY=1. A custom role holding it without
 * `withdraw:manage` is refused while the flag is off; the browser cannot see
 * the flag, so that admin sees the API's 403 rather than no button.
 */
export function canDecideWithdrawals(apiRole: unknown, can: Can): boolean {
  return (
    meetsApiRoleFloor(apiRole, "approver", () => can("withdraw:manage")) ||
    can("withdraw:approve")
  );
}

/** Confirm a manual crypto payout was paid. */
export function canMarkWithdrawPaid(apiRole: unknown, can: Can): boolean {
  return (
    meetsApiRoleFloor(apiRole, "approver", () => can("withdraw:approve")) ||
    can("withdraw:approve")
  );
}

/**
 * What an admin can ask the member to fix: the panel board's three boxes, one
 * payout field each (Panel.dc.html, stage 2E; owner, 25 Oct 2026: the drawing
 * wins). The admin checks the account in the bank app: a name the bank does
 * not show is Account name, no account found is Bank name or Account number.
 * The member re-checks what is ticked; the admin never types the number.
 */
export const FIX_REASONS = [
  {
    key: "account_number",
    label: "Account number",
    fields: ["account_number"],
  },
  { key: "account_name", label: "Account name", fields: ["account_name"] },
  { key: "bank_name", label: "Bank name", fields: ["bank_name"] },
] as const;

export type FixReasonKey = (typeof FIX_REASONS)[number]["key"];

/** The reasons an existing ask stands for, read from its stored fields. */
export function reasonsFromFields(
  fields: readonly string[] | undefined,
): FixReasonKey[] {
  const stored = new Set(fields ?? []);
  return FIX_REASONS.filter((reason) =>
    reason.fields.some((field) => stored.has(field)),
  ).map((reason) => reason.key);
}

/** The payout fields for the ticked reasons, in a fixed order. */
export function fieldsFromReasons(reasons: readonly FixReasonKey[]): string[] {
  return FIX_REASONS.filter((reason) => reasons.includes(reason.key)).flatMap(
    (reason) => [...reason.fields],
  );
}

export type WithdrawDecision =
  | { status: "approved"; slip: File | null }
  | { status: "rejected"; reason: string }
  | {
      status: "awaiting_payout_details";
      reasons: readonly FixReasonKey[];
      note: string;
    }
  | {
      status: "returned";
      reason: string;
      evidence: File;
      reasons: readonly FixReasonKey[];
      note: string;
    };

/** The multipart body, field for field as the old page sent it. */
export function decisionFormData(
  id: string,
  decision: WithdrawDecision,
): FormData {
  const form = new FormData();
  form.append("id", id);
  form.append("status", decision.status);
  if (decision.status === "approved") {
    // An evidence slip already on the request counts (the API accepts it), so
    // a new file is sent only when the admin attached one.
    if (decision.slip) form.append("file", decision.slip);
  } else if (decision.status === "rejected") {
    form.append("rejection_reason", decision.reason.trim());
  } else if (decision.status === "awaiting_payout_details") {
    form.append(
      "payout_correction_fields",
      fieldsFromReasons(decision.reasons).join(","),
    );
    const note = decision.note.trim();
    if (note) form.append("payout_correction_note", note);
  } else {
    form.append("return_reason", decision.reason.trim());
    form.append(
      "payout_correction_fields",
      fieldsFromReasons(decision.reasons).join(","),
    );
    const note = decision.note.trim();
    if (note) form.append("payout_correction_note", note);
    form.append("file", decision.evidence);
  }
  return form;
}

export async function submitWithdrawDecision(
  id: string,
  decision: WithdrawDecision,
): Promise<void> {
  await client.patch(
    "/admin/update-request-withdraw",
    decisionFormData(id, decision),
    multipartPostConfig(),
  );
}

export async function confirmManualPayoutPaid(
  id: string,
  txHash: string,
  tuple: ManualPayoutTuple,
): Promise<void> {
  await apiClient.markWithdrawPaid(id, {
    txHash: txHash.trim(),
    chain: tuple.chain,
    currency: tuple.currency,
    amount: tuple.amount,
    recipient: tuple.recipient,
  });
}

/**
 * The mark-paid error line, as the old card words it: a 403 carries the API's
 * permission copy (it names the role to ask for); anything else is a plain
 * retry line, never a raw status. The 403 is the kit's check, so it is read
 * in either shape the admin client rejects with, and a 403 with no words
 * reads the plain no-permission line, never one that says to try again
 * (#5363).
 */
export function markPaidErrorMessage(error: unknown): string {
  return isRefusal(error)
    ? refusalWords(error)
    : "Couldn't mark this withdrawal as paid. Please try again, or contact an administrator if it keeps failing.";
}
