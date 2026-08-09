/**
 * MyCashback requests for one user — read, approve, reject.
 *
 * Approving CREDITS A CUSTOMER WALLET. It is the sharpest write in this app and
 * the last one ported, deliberately.
 *
 * SCOPE, AND WHY IT IS NARROWER THAN THE WEB SCREEN
 *
 * The web detail (WithdrawDetail, 1928 lines) also does manual mark-paid and
 * user-profile editing. Neither is ported:
 *
 *   mark-paid  needs an on-chain txHash plus chain, currency, amount and
 *              recipient. A 66-character hex string transcribed on a phone is
 *              how the wrong hash gets recorded against a real payout, and the
 *              record is what someone later reconciles against the chain.
 *   profile    a different job that happens to share a page.
 *
 * What remains is the decision an operator actually opens this screen to make.
 */
import type { AdminApiClient } from "./client";

export type CashbackRequest = {
  /** Numeric conversion id — the route parameter, not a Mongo _id. */
  conversion_id: number;
  amount?: number;
  currency?: string;
  status?: string;
  offer_name?: string;
  created_at?: string;
};

type ListResponse = { data?: CashbackRequest[] };

/**
 * A POST used as a read. Not a mistake to be tidied here: the web admin calls
 * the same route the same way, and changing it is an API decision.
 */
export async function listCashbackRequests(
  client: AdminApiClient,
  userId: string,
): Promise<CashbackRequest[]> {
  const body = await client.request<ListResponse | CashbackRequest[]>(
    `/withdraw/check-my-cashback-admin/${encodeURIComponent(userId)}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    },
  );
  const rows = Array.isArray(body) ? body : body?.data;
  return Array.isArray(rows) ? rows : [];
}

export async function resolveCashbackRequest(
  client: AdminApiClient,
  conversionId: number,
  action: "approve" | "reject",
  reason?: string,
): Promise<void> {
  const trimmed = reason?.trim();
  await client.request(`/admin/wallets/cashback-request/${conversionId}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(trimmed ? { action, reason: trimmed } : { action }),
  });
}

/**
 * The confirmation. Approving credits money, so the amount and the recipient
 * are both in the effect line — an operator checks this string, not the row
 * they tapped.
 */
export function describeCashbackDecision(
  action: "approve" | "reject",
  request: CashbackRequest,
  userLabel: string,
): { effect: string; consequences: string[] } {
  const amount =
    typeof request.amount === "number"
      ? `${request.amount}${request.currency ? ` ${request.currency}` : ""}`
      : "an unstated amount";

  if (action === "approve") {
    return {
      effect: `Approve ${amount} cashback for ${userLabel}`,
      consequences: [
        // The credit is the point, and it is not reversible from this screen.
        "Credits their wallet immediately. They can withdraw it.",
      ],
    };
  }
  return {
    effect: `Reject the ${amount} cashback request for ${userLabel}`,
    consequences: ["They are not credited."],
  };
}
