/** The two processing-time keys, as the fee form and the API name them. */
type ProcessingDaysFields = {
  withdraw_processing_days_min?: number;
  withdraw_processing_days_max?: number;
};

/**
 * The refusals the API gives for the withdrawal processing-time pair
 * (apps/api/src/admin/fee-rate-update.ts), worded the same, so the form refuses
 * a save the server would reject. Returns null when the pair is acceptable.
 */
export function withdrawProcessingDaysError(
  from: number | undefined,
  to: number | undefined,
): string | null {
  if (from === undefined && to === undefined) return null;
  if (from === undefined || to === undefined) {
    return "withdrawal processing days need both from and to";
  }
  if (!Number.isInteger(from) || !Number.isInteger(to)) {
    return "withdrawal processing days must be whole numbers";
  }
  if (from < 1 || from > 30) {
    return "withdrawal processing days from must be between 1 and 30";
  }
  if (to < 2 || to > 30) {
    return "withdrawal processing days to must be between 2 and 30";
  }
  if (from > to) {
    return "withdrawal processing days from cannot be more than to";
  }
  return null;
}

/**
 * True only when the loaded fee carries both processing-time fields. An API
 * that predates them returns neither, and the form must then leave them out.
 */
export function hasProcessingDays(fee: object): boolean {
  return (
    "withdraw_processing_days_min" in fee &&
    typeof fee.withdraw_processing_days_min === "number" &&
    "withdraw_processing_days_max" in fee &&
    typeof fee.withdraw_processing_days_max === "number"
  );
}

/**
 * The body for a fee save. An API that predates the fields answers unknown keys
 * with a 400, so both keys are left out unless the loaded fee had them. The
 * payload it is given is not changed.
 */
export function feeSaveBody<T extends ProcessingDaysFields>(
  payload: T,
  processingDaysKnown: boolean,
): T {
  if (processingDaysKnown) return payload;
  const body = { ...payload };
  delete body.withdraw_processing_days_min;
  delete body.withdraw_processing_days_max;
  return body;
}
