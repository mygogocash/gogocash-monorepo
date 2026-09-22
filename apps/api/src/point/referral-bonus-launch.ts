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

export interface BonusPeriod {
  startsAt: Date | null;
  endsAt: Date | null;
  /**
   * The campaign's own limits, which are the ACTIVE settings while it runs.
   *
   * The everyday numbers on the programme are the foundation; a period is a
   * short window with its own. Absent means the campaign says nothing about
   * that number, so the everyday one keeps applying inside the window too —
   * a campaign changes what it was actually given, never more.
   *
   * `maxConversions` reads a ZERO as "no limit", the same way the everyday
   * ceiling reads a zero as "no ceiling". The everyday conversions field
   * refuses a zero outright, so there is no spelling that means both things.
   *
   * `maxCap` may be tighter OR looser than the everyday one. The owner settled
   * that on 2026-09-21: a campaign is free to bound its own cost.
   */
  maxConversions?: number | null;
  maxCap?: number | null;
}

/**
 * Whether a purchase earns under a special bonus period rather than the
 * ordinary rules.
 *
 * TWO CONDITIONS, both required. The friend has to have JOINED inside the
 * period, and their purchase has to have been APPROVED inside it. The period
 * exists to get new friends invited, so it prices the cohort it recruited; a
 * member already on the books before it opened earns their inviter exactly
 * what they always did. Pricing them too would quietly re-value every
 * friendship already made and drive no new invitations at all.
 *
 * Both ends are inclusive. An operator types a date meaning the whole of it,
 * and a purchase approved on the closing instant belongs to the campaign that
 * was still open when it landed.
 *
 * EVERY UNCERTAINTY FALLS OUTSIDE. No period, half a period, or an unknown
 * joining date all return false, which means the ordinary per-friend limit
 * keeps applying — the answer that cannot overpay.
 */
export function isInsideBonusPeriod(input: {
  friendJoinedAt: Date | null;
  approvedAt: Date | null;
  period: BonusPeriod;
}): boolean {
  const { startsAt, endsAt } = input.period;
  if (!startsAt || !endsAt) return false;
  if (!input.friendJoinedAt || !input.approvedAt) return false;

  const from = startsAt.getTime();
  const to = endsAt.getTime();
  if (to < from) return false;

  return (
    within(input.friendJoinedAt, from, to) && within(input.approvedAt, from, to)
  );
}

function within(value: Date, from: number, to: number): boolean {
  const at = value.getTime();
  return at >= from && at <= to;
}
