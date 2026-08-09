/**
 * Withdrawal fee rates — read and update.
 *
 * This is the most leveraged write in the admin panel. Every other money screen
 * moves value for ONE user; this one changes what every future withdrawal
 * costs, for everyone, until someone changes it back. A wrong digit here is not
 * one bad payout, it is a systematic overcharge nobody notices until support
 * tickets arrive.
 *
 * The web form (FeeForm, 1168 lines) also edits per-region configuration and a
 * global cap mode. Those are NOT ported — see feeFieldsPorted below.
 */
import type { AdminApiClient } from "./client";

export type FeeRate = {
  _id: string;
  minimum_withdraw_thb?: number;
  minimum_withdraw_usd?: number;
  fee_withdraw_thb?: number;
  fee_withdraw_usd?: number;
};

/**
 * The four fields this screen may change, and the only four.
 *
 * Per-region overrides (`withdraw_regions`) and the platform cap
 * (`global_max_cap_mode` / `global_max_cap_percent`) are deliberately absent: a
 * cap mode is a policy switch whose effect is not visible from the four numbers
 * beside it, and a partial PATCH that dropped regions would silently reset
 * multi-country configuration. Editing those stays on the web admin.
 */
export const FEE_FIELDS_PORTED = [
  "minimum_withdraw_thb",
  "minimum_withdraw_usd",
  "fee_withdraw_thb",
  "fee_withdraw_usd",
] as const;

export type FeeField = (typeof FEE_FIELDS_PORTED)[number];

export class InvalidFeeError extends Error {}

/**
 * Rejected before the request. A fee is not the place to let the server decide
 * whether NaN means zero.
 */
export function assertFeeValue(value: number): void {
  if (!Number.isFinite(value)) {
    throw new InvalidFeeError("Enter a number.");
  }
  if (value < 0) {
    // A negative fee pays the customer to withdraw.
    throw new InvalidFeeError("A fee cannot be negative.");
  }
}

export async function fetchFeeRate(
  client: AdminApiClient,
): Promise<FeeRate | null> {
  const body = await client.request<FeeRate[] | FeeRate>("/admin/get-fee-rate");
  // The endpoint returns an ARRAY even though there is one live rate row.
  const rate = Array.isArray(body) ? body[0] : body;
  return rate && typeof rate._id === "string" ? rate : null;
}

/**
 * PATCH one field. The web form sends the whole settings object; sending only
 * the changed field keeps a stale read from overwriting something another
 * admin edited between this screen's load and its save.
 */
export async function updateFeeField(
  client: AdminApiClient,
  id: string,
  field: FeeField,
  value: number,
): Promise<void> {
  assertFeeValue(value);
  await client.request(`/admin/update-fee-rate/${encodeURIComponent(id)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ [field]: value }),
  });
}

const LABELS: Record<FeeField, string> = {
  minimum_withdraw_thb: "Minimum withdrawal (THB)",
  minimum_withdraw_usd: "Minimum withdrawal (USD)",
  fee_withdraw_thb: "Withdrawal fee (THB)",
  fee_withdraw_usd: "Withdrawal fee (USD)",
};

export function feeFieldLabel(field: FeeField): string {
  return LABELS[field];
}

/** The confirmation. States the OLD value too — this is a change, not an entry. */
export function describeFeeChange(
  field: FeeField,
  before: number | undefined,
  after: number,
): { effect: string; consequences: string[] } {
  const from = typeof before === "number" ? String(before) : "unset";
  return {
    effect: `Change ${LABELS[field]} from ${from} to ${after}`,
    consequences: [
      // Every other money screen affects one user. This one is the reason the
      // confirmation exists.
      "Applies to every future withdrawal, for all users.",
    ],
  };
}
