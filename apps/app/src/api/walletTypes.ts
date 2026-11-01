// Backend DTO for POST /withdraw/check (FirebaseAuthGuard). Money path: only
// the totals the wallet summary renders are typed; the rest of the payout
// object (fees, conversions, MCB breakdown) passes through untyped. The
// endpoint exposes approved/net totals only — pending and withdrawn-history
// amounts have no source here (follow-up endpoint), so live mode renders
// those as zeros rather than leaking fixture numbers.
export type CheckWithdrawResponse = {
  netAmount: number;
  netAmountTHB: number;
  totalPayoutTHB: number;
  totalPayoutUSD: number;
  /** Flat THB withdraw fee from FeeRate (when present). */
  feeAmountTHB?: number;
  /**
   * FeeRate fields the withdraw screen resolves a quote from. The USD lane and
   * `withdraw_regions` are kept because the shared precedence contract needs
   * them to reach the same answer as the server for a non-TH member — dropping
   * them is what let the app quote a THB fee to a USD-ledger user (#1905).
   */
  fee?: {
    minimum_withdraw_thb?: number;
    fee_withdraw_thb?: number;
    minimum_withdraw_usd?: number;
    fee_withdraw_usd?: number;
    global_withdraw_fee?: number;
    global_minimum_withdraw?: number;
    global_withdraw_currency?: string;
    withdraw_regions?: {
      countryCode?: string;
      currency?: string;
      feeWithdraw?: number;
      minimumWithdraw?: number;
    }[];
    /** Business days the payout takes (1 to 30). Older servers omit it. */
    withdraw_processing_days_min?: number;
    /** Upper end of the business-day range (2 to 30, not below the min). */
    withdraw_processing_days_max?: number;
  };
  /**
   * #3107: the paid-only cut-over (a UTC ISO instant) the wallet and withdraw
   * screens announce. The server sends it only while the notice should show;
   * older servers, and a server with PAID_ONLY_WITHDRAW_FROM unset, omit it.
   */
  paidOnlyWithdrawFrom?: string;
  /**
   * #3107 D3-B: how much of a partner take-back the balance could not cover,
   * in THB, cut to 2 decimals by the server. Sent only when above 0; older
   * servers omit it.
   */
  amountStillOwedTHB?: number;
};

function readWalletAmount(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }

  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) {
      return null;
    }

    const parsed = Number(trimmed.replace(/,/g, ""));
    return Number.isFinite(parsed) ? parsed : null;
  }

  return null;
}

/** Keep only the region rules that carry a usable country code. */
function readWithdrawRegions(
  value: unknown,
): NonNullable<CheckWithdrawResponse["fee"]>["withdraw_regions"] {
  if (!Array.isArray(value)) return undefined;
  const rules = value.flatMap((entry) => {
    if (typeof entry !== "object" || entry === null) return [];
    const rule = entry as Record<string, unknown>;
    if (typeof rule.countryCode !== "string") return [];
    return [
      {
        countryCode: rule.countryCode,
        currency: typeof rule.currency === "string" ? rule.currency : undefined,
        feeWithdraw: readWalletAmount(rule.feeWithdraw) ?? undefined,
        minimumWithdraw: readWalletAmount(rule.minimumWithdraw) ?? undefined,
      },
    ];
  });
  return rules.length > 0 ? rules : undefined;
}

/** A processing-day count is a whole number from 1 to 30; anything else reads as absent. */
function readProcessingDays(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 30
    ? value
    : undefined;
}

/** The server's own instant shape (`Date.prototype.toISOString`), e.g. "2026-11-12T17:00:00.000Z". */
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/**
 * #3107: the paid-only cut-over, only in the exact shape the server sends and
 * only when it is a real instant. Anything else reads as absent, so the app
 * shows no notice rather than a wrong date.
 */
function readIsoInstant(value: unknown): string | undefined {
  return typeof value === "string" && ISO_INSTANT.test(value) && Number.isFinite(Date.parse(value))
    ? value
    : undefined;
}

/** Normalize POST /withdraw/check payloads before resource + UI guards run. */
export function normalizeCheckWithdrawResponse(payload: unknown): CheckWithdrawResponse | null {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
    return null;
  }

  const candidate = payload as Record<string, unknown>;
  const netAmountTHB = readWalletAmount(candidate.netAmountTHB);
  const totalPayoutTHB = readWalletAmount(candidate.totalPayoutTHB);

  if (netAmountTHB === null || totalPayoutTHB === null) {
    return null;
  }

  const feeAmountTHB = readWalletAmount(candidate.feeAmountTHB);
  const paidOnlyWithdrawFrom = readIsoInstant(candidate.paidOnlyWithdrawFrom);
  const amountStillOwedTHB = readWalletAmount(candidate.amountStillOwedTHB);
  const feeRaw =
    typeof candidate.fee === "object" && candidate.fee !== null
      ? (candidate.fee as Record<string, unknown>)
      : null;

  return {
    netAmount: readWalletAmount(candidate.netAmount) ?? netAmountTHB,
    netAmountTHB,
    totalPayoutTHB,
    totalPayoutUSD: readWalletAmount(candidate.totalPayoutUSD) ?? totalPayoutTHB,
    ...(feeAmountTHB !== null ? { feeAmountTHB } : {}),
    ...(feeRaw
      ? {
          fee: {
            minimum_withdraw_thb:
              readWalletAmount(feeRaw.minimum_withdraw_thb) ?? undefined,
            fee_withdraw_thb:
              readWalletAmount(feeRaw.fee_withdraw_thb) ?? undefined,
            global_withdraw_fee:
              readWalletAmount(feeRaw.global_withdraw_fee) ?? undefined,
            global_minimum_withdraw:
              readWalletAmount(feeRaw.global_minimum_withdraw) ?? undefined,
            minimum_withdraw_usd:
              readWalletAmount(feeRaw.minimum_withdraw_usd) ?? undefined,
            fee_withdraw_usd:
              readWalletAmount(feeRaw.fee_withdraw_usd) ?? undefined,
            global_withdraw_currency:
              typeof feeRaw.global_withdraw_currency === "string"
                ? feeRaw.global_withdraw_currency
                : undefined,
            withdraw_regions: readWithdrawRegions(feeRaw.withdraw_regions),
            withdraw_processing_days_min: readProcessingDays(feeRaw.withdraw_processing_days_min),
            withdraw_processing_days_max: readProcessingDays(feeRaw.withdraw_processing_days_max),
          },
        }
      : {}),
    ...(paidOnlyWithdrawFrom ? { paidOnlyWithdrawFrom } : {}),
    ...(amountStillOwedTHB !== null && amountStillOwedTHB > 0
      ? { amountStillOwedTHB }
      : {}),
  };
}

/** Narrow an unknown backend payload to the withdraw-check totals. */
export function isCheckWithdrawResponse(payload: unknown): payload is CheckWithdrawResponse {
  return normalizeCheckWithdrawResponse(payload) !== null;
}

/** Business-day range the withdraw guide shows; "3-5", the API default, when the fields are missing or invalid. */
export function withdrawProcessingDaysLabel(fee?: {
  withdraw_processing_days_min?: number;
  withdraw_processing_days_max?: number;
}): string {
  const min = fee?.withdraw_processing_days_min;
  const max = fee?.withdraw_processing_days_max;
  if (
    typeof min !== "number" ||
    typeof max !== "number" ||
    !Number.isInteger(min) ||
    !Number.isInteger(max) ||
    min < 1 ||
    min > max ||
    max > 30 ||
    max < 2
  ) {
    return "3-5";
  }
  return min === max ? `${min}` : `${min}-${max}`;
}

/**
 * Backend DTO for POST /withdraw/check-my-cashback (FirebaseAuthGuard).
 *
 * `availableTHB` is `totalMyCashbackTHB - totalWithdrawnTHB`, so it is NOT a
 * balance — it is what remains payable, and it can be zero or negative.
 * withdraw.service documents why negative is reachable: a contested pre-#810
 * withdrawal row is deducted in full from every linked user ("under-pays rather
 * than over-pays"). Callers must handle that, not assume a non-negative number.
 *
 * `myCashbackAccountUnlinked` appears ONLY when the subject is a MyCashback
 * account no user holds — deliberately absent otherwise, so it can never be read
 * as "the balance is zero".
 *
 * `myCashbackUserUnlinked` (#1480) is the companion for the other subject kind:
 * the subject IS a member, and that member holds no link. This is the one that
 * reaches THIS endpoint — `check-my-cashback` authenticates with Firebase and
 * passes `req.user.sub`, always a User `_id`, so the account-side flag above can
 * never appear here. Both mean "no link, nothing withdrawable"; they differ only
 * in which side of the link is missing.
 */
export type CheckMyCashbackResponse = {
  totalMyCashbackTHB: number;
  totalMyCashbackUSD: number;
  availableUSD: number;
  availableTHB: number;
  myCashbackAccountUnlinked?: true;
  myCashbackUserUnlinked?: true;
};

/** Normalize POST /withdraw/check-my-cashback before resource + UI guards run. */
export function normalizeCheckMyCashbackResponse(
  payload: unknown,
): CheckMyCashbackResponse | null {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
    return null;
  }

  const candidate = payload as Record<string, unknown>;
  const availableTHB = readWalletAmount(candidate.availableTHB);
  const totalMyCashbackTHB = readWalletAmount(candidate.totalMyCashbackTHB);

  // Both required: a payload missing either is not this endpoint's response (a
  // 200-wrapped error envelope, or schema drift), and must not become a balance.
  if (availableTHB === null || totalMyCashbackTHB === null) {
    return null;
  }

  return {
    totalMyCashbackTHB,
    totalMyCashbackUSD: readWalletAmount(candidate.totalMyCashbackUSD) ?? 0,
    availableUSD: readWalletAmount(candidate.availableUSD) ?? 0,
    availableTHB,
    ...(candidate.myCashbackAccountUnlinked === true
      ? { myCashbackAccountUnlinked: true as const }
      : {}),
    ...(candidate.myCashbackUserUnlinked === true
      ? { myCashbackUserUnlinked: true as const }
      : {}),
  };
}

/**
 * Does this payload say the member holds no MyCashback link?
 *
 * The two flags differ only in which side of the link is missing, and every
 * caller wants the same answer: no link, so nothing is withdrawable and no row
 * is worth showing. Checking one and forgetting the other is exactly how #1419
 * stopped working without anyone noticing — `myCashbackAccountUnlinked` cannot
 * appear on the customer route at all, so a guard keyed on it alone silently
 * never fires. Callers get one predicate rather than a boolean to copy.
 */
export function hasNoMyCashbackLink(payload: CheckMyCashbackResponse): boolean {
  return (
    payload.myCashbackAccountUnlinked === true ||
    payload.myCashbackUserUnlinked === true
  );
}

/** Narrow an unknown backend payload to the MyCashback withdraw totals. */
export function isCheckMyCashbackResponse(
  payload: unknown,
): payload is CheckMyCashbackResponse {
  return normalizeCheckMyCashbackResponse(payload) !== null;
}

export function isWalletResourceBlocking(
  status: "disabled" | "empty" | "error" | "loading" | "offline" | "ready",
): boolean {
  return status === "loading" || status === "error" || status === "offline" || status === "disabled";
}
