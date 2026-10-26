import {
  applyPlatformFee,
  DEFAULT_PLATFORM_FEE_PERCENT,
  reversePlatformFee,
} from "./commissionFee";

// Per-product-type commission entry: the admin types a raw partner number and
// the saved value is the net after the platform fee (raw × (1 − fee/100)),
// mirroring the main Cashback Management "Raw number → After fee (saved)"
// control. The raw is held only for editing; the net string is what persists
// in `commission_info`. The fee % comes from Fee Structure; 30 is the default.

/** Net (after the platform fee) as a string for a raw partner number; "" when blank, non-finite, or negative. */
export function netCommissionFromRaw(
  raw: string,
  feePercent: number = DEFAULT_PLATFORM_FEE_PERCENT,
): string {
  const n = Number(raw);
  return raw.trim() === "" || !Number.isFinite(n) || n < 0
    ? ""
    : String(applyPlatformFee(n, feePercent));
}

/** Raw partner number (string) derived from a saved net string; "" when blank, non-finite, or negative. */
export function rawCommissionFromNet(
  net: string,
  feePercent: number = DEFAULT_PLATFORM_FEE_PERCENT,
): string {
  const n = Number(net);
  return net.trim() === "" || !Number.isFinite(n) || n < 0
    ? ""
    : String(reversePlatformFee(n, feePercent));
}

/**
 * Copy for a fixed-amount (`pay_in: "cash"`) row (#3129). Unlike "Cashback %",
 * nothing converts this field: the customer app shows the saved amount to
 * members exactly as typed, with no fee cut. So the field asks for the
 * member's amount, and says so. Re-lands #3195, lost in the 16 Oct reset.
 */
export function cashMemberAmountLabel(
  feePercent: number = DEFAULT_PLATFORM_FEE_PERCENT,
): string {
  return `Member amount (after ${feePercent}% fee)`;
}

/** One line under the cash field, with a worked example cut (never rounded) to 2 decimals. */
export function cashMemberAmountHint(
  feePercent: number = DEFAULT_PLATFORM_FEE_PERCENT,
): string {
  const exampleCents = Math.floor((910 * (100 - feePercent)) / 100);
  const example = (exampleCents / 100).toFixed(2);
  return `Members see this amount exactly as typed. Enter what the member receives after the ${feePercent}% fee, cut to 2 decimals (partner USD 9.10 → USD ${example}).`;
}

/** Payload row shape the create-brand endpoint accepts. */
export type FinalizedProductTypeRow = {
  name: string;
  commission_info: string;
  deeplink: string;
  description: string;
};

/**
 * Build the create-brand payload rows at SUBMIT time. Auto rows recompute
 * their net from the raw % with the fee that is current now — the
 * commission_info string frozen at typing time may predate the Fee Structure
 * fetch resolving (i.e. it was baked with the 30% fallback).
 */
export function finalizeProductTypeRows(
  rows: Array<{
    name: string;
    commission_info: string;
    deeplink?: string | null;
    entry_mode?: "manual" | "auto";
    commission_raw?: string;
    description?: string | null;
  }>,
  feePercent: number,
): FinalizedProductTypeRow[] {
  return rows
    .map((row) => {
      const isAuto = row.entry_mode === "auto";
      const raw = (row.commission_raw ?? "").trim();
      const net = isAuto && raw ? netCommissionFromRaw(raw, feePercent) : "";
      return {
        name: row.name.trim(),
        commission_info:
          isAuto && raw
            ? net === ""
              ? ""
              : `${net}%`
            : row.commission_info.trim(),
        deeplink: (row.deeplink ?? "").trim(),
        description: (row.description ?? "").trim(),
      };
    })
    .filter(
      (row) =>
        row.name.length > 0 ||
        row.commission_info.length > 0 ||
        row.deeplink.length > 0,
    );
}
