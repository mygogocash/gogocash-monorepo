export type WithdrawFeePreview = {
  available_balance: number;
  min_withdraw: number;
  base_fee: number;
  discount: number;
  final_fee: number;
  you_will_receive: number;
  remaining_cashback: number;
  currency: string;
  coupon?: { code: string; name: string; id?: string };
};

const THB_MINOR_UNIT_SCALE = 100;
const TOKEN_MINOR_UNIT_SCALE = 1_000_000;

function withdrawCurrencyScale(currency: string): number {
  return currency.toUpperCase() === "THB"
    ? THB_MINOR_UNIT_SCALE
    : TOKEN_MINOR_UNIT_SCALE;
}

export function toThbMinorUnits(value: number): number {
  return Math.round(value * THB_MINOR_UNIT_SCALE);
}

export function toWithdrawMinorUnits(value: number, currency: string): number {
  return Math.round(value * withdrawCurrencyScale(currency));
}

export function hasWithdrawCurrencyPrecision(
  value: number,
  currency: string,
): boolean {
  if (!Number.isFinite(value)) {
    return false;
  }
  const normalized =
    toWithdrawMinorUnits(value, currency) / withdrawCurrencyScale(currency);
  const tolerance =
    Number.EPSILON * Math.max(1, Math.abs(value), Math.abs(normalized)) * 4;
  return Math.abs(value - normalized) <= tolerance;
}

export function isWithdrawAmountAboveAvailableBalance(
  amount: number,
  availableBalance: number,
  currency: string,
): boolean {
  if (!Number.isFinite(amount) || !Number.isFinite(availableBalance)) {
    return true;
  }
  return (
    toWithdrawMinorUnits(amount, currency) >
    toWithdrawMinorUnits(availableBalance, currency)
  );
}

export function isThbAmountAboveAvailableBalance(
  amount: number,
  availableBalance: number,
): boolean {
  return isWithdrawAmountAboveAvailableBalance(amount, availableBalance, "THB");
}

function fromThbMinorUnits(value: number): number {
  return value / THB_MINOR_UNIT_SCALE;
}

export function localWithdrawFeePreview(input: {
  amount: number;
  availableBalance: number;
  baseFee: number;
  minWithdraw: number;
  discount?: number;
}): WithdrawFeePreview | { ok: false; reason: string } {
  const amountMinor = toThbMinorUnits(input.amount);
  const availableBalanceMinor = toThbMinorUnits(input.availableBalance);
  const minWithdrawMinor = toThbMinorUnits(input.minWithdraw);
  const baseFeeMinor = Math.max(0, toThbMinorUnits(input.baseFee));

  if (
    !Number.isFinite(input.amount) ||
    !Number.isFinite(input.availableBalance) ||
    !hasWithdrawCurrencyPrecision(input.amount, "THB") ||
    amountMinor <= 0
  ) {
    return { ok: false, reason: "invalid_amount" };
  }
  if (amountMinor < minWithdrawMinor) {
    return { ok: false, reason: "below_minimum" };
  }
  if (amountMinor > availableBalanceMinor) {
    return { ok: false, reason: "insufficient_balance" };
  }
  const discountMinor = Math.min(
    Math.max(0, toThbMinorUnits(input.discount ?? 0)),
    baseFeeMinor,
  );
  const finalFeeMinor = Math.max(0, baseFeeMinor - discountMinor);
  return {
    available_balance: fromThbMinorUnits(availableBalanceMinor),
    min_withdraw: fromThbMinorUnits(minWithdrawMinor),
    base_fee: fromThbMinorUnits(baseFeeMinor),
    discount: fromThbMinorUnits(discountMinor),
    final_fee: fromThbMinorUnits(finalFeeMinor),
    you_will_receive: fromThbMinorUnits(
      Math.max(0, amountMinor - finalFeeMinor),
    ),
    remaining_cashback: fromThbMinorUnits(
      Math.max(0, availableBalanceMinor - amountMinor),
    ),
    currency: "THB",
  };
}
