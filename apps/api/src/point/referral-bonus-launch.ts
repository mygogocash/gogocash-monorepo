/**
 * Which date decides whether a purchase falls inside the referral programme.
 *
 * APPROVAL, not shopping. The order money moves in is: the brand pays
 * GoGoCash, GoGoCash pays the customer, and only then is there a share left to
 * pass to the inviter. Nothing is owed to anybody until the network approves,
 * so approval is the only honest line to draw a launch against — and it is
 * already the date the per-friend limit counts, which keeps one purchase from
 * sitting on one side of the launch line and the other side of the allowance.
 *
 * The fallback covers rows ingested before approval moments were recorded,
 * which carry only the day the friend shopped. Those are old by definition, so
 * the fallback reads them as pre-launch, which is the answer we want.
 */
export function conversionApprovedAt(
  conversion: Record<string, unknown>,
): Date | null {
  return (
    readStoredDate(conversion.lifecycle_occurred_at) ??
    readStoredDate(conversion.datetime_conversion)
  );
}

/**
 * A lean Mongo row carries whatever was stored — a Date, an ISO string, or a
 * number. An unreadable value falls through to the next source rather than
 * becoming an Invalid Date, which compares false against everything and would
 * quietly pay a pre-launch bonus.
 */
export function readStoredDate(value: unknown): Date | null {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value;
  }
  if (typeof value === 'string' || typeof value === 'number') {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }
  return null;
}

/**
 * Whether to draw the programme's start line, and at what moment.
 *
 * The owner's rule is that the switch-on date IS the start line, so this is
 * called wherever the service can first observe the switch — at boot, which on
 * Railway is the moment an operator changes the variable, and again on the
 * nightly run for a service that was already up.
 *
 * Two refusals, both load-bearing:
 *  - SWITCHED OFF draws nothing. Otherwise every service that boots while the
 *    programme is off would start a clock nobody launched.
 *  - AN EXISTING LINE IS NEVER MOVED. Pausing the programme and starting it
 *    again must not re-open the purchases it already declined to pay for, and
 *    must not push the line forward past purchases it already paid.
 */
export function planStartLineStamp(input: {
  enabled: boolean;
  storedStartedAt: Date | null;
  now: Date;
}): Date | null {
  if (!input.enabled) return null;
  if (input.storedStartedAt) return null;
  return input.now;
}
