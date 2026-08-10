/**
 * Recording a manual conversion — against the REAL endpoint.
 *
 * The web screen this mirrors used to POST to a Next.js mock and report
 * success while creating nothing (PR #1632). POST /admin/add-conversion now
 * exists, is superadmin-only, and routes through the sanctioned admin
 * ingest adapter.
 *
 * Three server behaviours this client must not paper over:
 *   - status is ALWAYS `pending`; there is no status parameter
 *   - identity is server-derived from the normalized order id; sending a
 *     conversion_id is not possible
 *   - an order already present is a 409, and concurrent admin submissions
 *     converge on the same durable provider identity
 */
import type { AdminApiClient } from "./client";

export type ManualConversionInput = {
  offerId: number;
  userId: string;
  saleAmount: number;
  payout: number;
  currency: string;
  orderId: string;
  remark?: string;
};

export type RecordedConversion = {
  provider_conversion_id: string;
  conversion_id: number;
  conversion_status: string;
  offer_name: string;
};

export class InvalidConversionError extends Error {}

export function assertConversionRecordable(input: {
  offerId: number;
  userId: string;
  saleAmount: number;
  payout: number;
  orderId: string;
}): void {
  if (!Number.isInteger(input.offerId) || input.offerId <= 0) {
    throw new InvalidConversionError("Enter a valid offer id.");
  }
  // 24-hex: the server takes a Mongo id, and a wrong one credits the wrong
  // member. Checked here so the shape error names itself.
  if (!/^[a-f0-9]{24}$/i.test(input.userId.trim())) {
    throw new InvalidConversionError("Member id must be a 24-character id.");
  }
  if (!Number.isFinite(input.saleAmount) || input.saleAmount < 0) {
    throw new InvalidConversionError("Enter a valid sale amount.");
  }
  if (!Number.isFinite(input.payout) || input.payout < 0) {
    throw new InvalidConversionError("Enter a valid payout.");
  }
  if (!input.orderId.trim()) {
    // Required, and load-bearing: it is the double-credit guard.
    throw new InvalidConversionError("Enter the merchant order id.");
  }
}

export async function recordManualConversion(
  client: AdminApiClient,
  input: ManualConversionInput,
): Promise<RecordedConversion> {
  assertConversionRecordable(input);
  return client.request<RecordedConversion>("/admin/add-conversion", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      offer_id: input.offerId,
      user: input.userId.trim(),
      sale_amount: input.saleAmount,
      payout: input.payout,
      currency: input.currency.trim().toUpperCase(),
      order_id: input.orderId.trim(),
      ...(input.remark?.trim() ? { remark: input.remark.trim() } : {}),
    }),
  });
}

/** The confirmation. Names the payout, the member and the order. */
export function describeManualConversion(input: {
  payout: number;
  currency: string;
  userId: string;
  orderId: string;
}): { effect: string; consequences: string[] } {
  return {
    effect: `Record a ${input.payout} ${input.currency.toUpperCase()} conversion for member ${input.userId.trim()} on order ${input.orderId.trim()}`,
    consequences: [
      // Says the safe thing plainly: this is not yet money.
      "Created as pending — it is not withdrawable. This screen has no approval action; adjudication is a separate workflow.",
      "If the affiliate network later reports this same order, the duplicate is refused.",
    ],
  };
}
