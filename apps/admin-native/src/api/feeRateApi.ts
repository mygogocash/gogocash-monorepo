/**
 * Withdrawal fee rates — read and update.
 *
 * This is the most leveraged write in the admin panel. Every other money screen
 * moves value for ONE user; this one changes what every future withdrawal
 * costs, for everyone, until someone changes it back. A wrong digit here is not
 * one bad payout, it is a systematic overcharge nobody notices until support
 * tickets arrive.
 *
 * FULL PARITY with the web form (FeeForm): the global policy numbers, the cap
 * mode, and the per-region overrides are all editable here. The PATCH DTO is
 * all-optional, so scalars still go one field at a time; `withdraw_regions` is
 * the one whole-array replace, and its confirmation states the deletion count
 * for exactly that reason.
 */
import type { AdminApiClient } from "./client";

export type GlobalMaxCapMode = "percent" | "fixed";

/** Shared per-country fee rule: cashback cap plus withdrawal override. */
export type FeeRegion = {
  id: string;
  /** ISO 3166-1 alpha-2 */
  countryCode: string;
  /** ISO 4217 */
  currency: string;
  feeWithdraw: number;
  minimumWithdraw: number;
  max_cap_mode?: GlobalMaxCapMode;
  max_cap_percent?: number;
  max_cap_amount?: number;
  max_cap_currency?: string;
};

export type FeeRate = {
  _id: string;
  minimum_withdraw_thb?: number;
  minimum_withdraw_usd?: number;
  fee_withdraw_thb?: number;
  fee_withdraw_usd?: number;
  system?: number;
  referral_bonus_percent?: number;
  global_withdraw_fee?: number;
  global_minimum_withdraw?: number;
  global_withdraw_currency?: string;
  global_max_cap_mode?: GlobalMaxCapMode;
  global_max_cap_percent?: number;
  global_max_cap_amount?: number;
  global_max_cap_currency?: string;
  withdraw_regions?: FeeRegion[];
};

/** The original four legacy withdrawal numbers. */
export const FEE_FIELDS_PORTED = [
  "minimum_withdraw_thb",
  "minimum_withdraw_usd",
  "fee_withdraw_thb",
  "fee_withdraw_usd",
] as const;

/**
 * Global policy numbers, ported for full parity. Percent-bounded fields are
 * validated to 0-100 before the request, mirroring buildFeeRateUpdate on the
 * API.
 */
export const GLOBAL_FEE_FIELDS = [
  "system",
  "referral_bonus_percent",
  "global_withdraw_fee",
  "global_minimum_withdraw",
  "global_max_cap_percent",
  "global_max_cap_amount",
] as const;

export type FeeField =
  | (typeof FEE_FIELDS_PORTED)[number]
  | (typeof GLOBAL_FEE_FIELDS)[number];

const PERCENT_BOUNDED = new Set<FeeField>([
  "system",
  "referral_bonus_percent",
  "global_max_cap_percent",
]);

export class InvalidFeeError extends Error {}

/**
 * Rejected before the request. A fee is not the place to let the server decide
 * whether NaN means zero.
 */
export function assertFeeValue(value: number, field?: FeeField): void {
  if (!Number.isFinite(value)) {
    throw new InvalidFeeError("Enter a number.");
  }
  if (value < 0) {
    // A negative fee pays the customer to withdraw.
    throw new InvalidFeeError("A fee cannot be negative.");
  }
  if (field && PERCENT_BOUNDED.has(field) && value > 100) {
    throw new InvalidFeeError("A percentage cannot exceed 100.");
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
  assertFeeValue(value, field);
  await client.request(`/admin/update-fee-rate/${encodeURIComponent(id)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ [field]: value }),
  });
}

/** PATCH the cap mode alone — a policy switch, not a number. */
export async function updateGlobalCapMode(
  client: AdminApiClient,
  id: string,
  mode: GlobalMaxCapMode,
): Promise<void> {
  await client.request(`/admin/update-fee-rate/${encodeURIComponent(id)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ global_max_cap_mode: mode }),
  });
}

/**
 * Mirror of the API's normalizeRegion, run BEFORE the request so an operator
 * gets the refusal while the form is still on screen. Returns the normalized
 * array the PATCH will carry.
 */
export function normalizeRegions(regions: readonly FeeRegion[]): FeeRegion[] {
  const seen = new Set<string>();
  return regions.map((region) => {
    const countryCode = region.countryCode.trim().toUpperCase();
    if (!/^[A-Z]{2}$/.test(countryCode)) {
      throw new InvalidFeeError("Country code must use two letters.");
    }
    const currency = region.currency.trim().toUpperCase();
    if (!/^[A-Z]{3,8}$/.test(currency)) {
      throw new InvalidFeeError(
        `Currency for ${countryCode} must be a 3-8 letter code.`,
      );
    }
    const percent = region.max_cap_percent ?? 0;
    if (!Number.isFinite(percent) || percent < 0 || percent > 100) {
      throw new InvalidFeeError(
        `Max cap percent for ${countryCode} must be between 0 and 100.`,
      );
    }
    const amount = region.max_cap_amount ?? 0;
    if (!Number.isFinite(amount) || amount < 0) {
      throw new InvalidFeeError(
        `Max cap amount for ${countryCode} must be zero or greater.`,
      );
    }
    if (
      !Number.isFinite(region.feeWithdraw) ||
      region.feeWithdraw < 0 ||
      !Number.isFinite(region.minimumWithdraw) ||
      region.minimumWithdraw < 0
    ) {
      throw new InvalidFeeError(
        `Withdrawal values for ${countryCode} must be zero or greater.`,
      );
    }
    const market = `${countryCode}|${currency}`;
    if (seen.has(market)) {
      throw new InvalidFeeError(`Duplicate fee region ${market}.`);
    }
    seen.add(market);
    return {
      id: region.id.trim(),
      countryCode,
      currency,
      feeWithdraw: region.feeWithdraw,
      minimumWithdraw: region.minimumWithdraw,
      max_cap_mode: region.max_cap_mode === "fixed" ? "fixed" : "percent",
      max_cap_percent: percent,
      max_cap_amount: amount,
      max_cap_currency: (region.max_cap_currency ?? currency)
        .trim()
        .toUpperCase(),
    };
  });
}

/**
 * The one whole-array replace on this screen: the server swaps
 * `withdraw_regions` for exactly what this sends (and back-fills the legacy
 * THB/USD fields from it). Callers confirm with describeRegionsChange, which
 * states the deletion count.
 */
export async function updateWithdrawRegions(
  client: AdminApiClient,
  id: string,
  regions: readonly FeeRegion[],
): Promise<void> {
  const normalized = normalizeRegions(regions);
  await client.request(`/admin/update-fee-rate/${encodeURIComponent(id)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ withdraw_regions: normalized }),
  });
}

const LABELS: Record<FeeField, string> = {
  minimum_withdraw_thb: "Minimum withdrawal (THB)",
  minimum_withdraw_usd: "Minimum withdrawal (USD)",
  fee_withdraw_thb: "Withdrawal fee (THB)",
  fee_withdraw_usd: "Withdrawal fee (USD)",
  system: "Platform commission (%)",
  referral_bonus_percent: "Referral bonus (%)",
  global_withdraw_fee: "Global withdrawal fee",
  global_minimum_withdraw: "Global minimum withdrawal",
  global_max_cap_percent: "Global max cap (%)",
  global_max_cap_amount: "Global max cap (amount)",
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

export function describeCapModeChange(
  before: GlobalMaxCapMode | undefined,
  after: GlobalMaxCapMode,
): { effect: string; consequences: string[] } {
  return {
    effect: `Switch global max cap mode from ${before ?? "unset"} to ${after}`,
    consequences: [
      after === "fixed"
        ? "Cashback caps become a fixed amount in the cap currency for every market without a regional override."
        : "Cashback caps become a percentage of the sale for every market without a regional override.",
    ],
  };
}

/**
 * The regions confirmation. A replace-set save states its deletion count —
 * the same rule as /banner/modal-popups — because the array the server keeps
 * is exactly the array this sends, and a row missing from a stale draft is a
 * market silently reverting to global defaults.
 */
export function describeRegionsChange(
  before: readonly FeeRegion[],
  after: readonly FeeRegion[],
): { effect: string; consequences: string[] } {
  const market = (r: FeeRegion) =>
    `${r.countryCode.trim().toUpperCase()}/${r.currency.trim().toUpperCase()}`;
  const beforeMarkets = new Set(before.map(market));
  const afterMarkets = new Set(after.map(market));
  const removed = [...beforeMarkets].filter((m) => !afterMarkets.has(m));
  const added = [...afterMarkets].filter((m) => !beforeMarkets.has(m));

  const consequences = [
    `Replaces the whole list: ${before.length} region(s) become ${after.length}.`,
  ];
  if (removed.length > 0) {
    consequences.push(
      `REMOVES ${removed.length} region(s): ${removed.join(", ")} — those markets revert to global defaults.`,
    );
  }
  if (added.length > 0) {
    consequences.push(`Adds ${added.length} region(s): ${added.join(", ")}.`);
  }
  consequences.push(
    "THB/USD legacy fields are re-derived from matching regions by the server.",
  );

  return {
    effect: `Save ${after.length} regional fee override(s) (${removed.length} removed, ${added.length} added)`,
    consequences,
  };
}
