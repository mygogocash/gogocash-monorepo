/**
 * How fast our side works a claim: hours from the customer filing it to admin
 * pressing Submit to the partner. What the partner does after that is theirs.
 */

export interface SubmitTimeClaim {
  createdAt?: Date | string | null;
  partner_submitted_at?: Date | string | null;
}

const HOUR_MS = 60 * 60 * 1000;

function timeOf(value: Date | string | null | undefined): number | null {
  if (value == null) return null;
  const time = new Date(value).getTime();
  return Number.isNaN(time) ? null : time;
}

/** Average hours to Submit, to one decimal; null when there is nothing to average. */
export function averageHoursToSubmit(
  claims: readonly SubmitTimeClaim[],
): number | null {
  const hours = claims.flatMap((claim) => {
    const filed = timeOf(claim.createdAt);
    const submitted = timeOf(claim.partner_submitted_at);
    if (filed === null || submitted === null || submitted < filed) return [];
    return [(submitted - filed) / HOUR_MS];
  });
  if (hours.length === 0) return null;
  const average = hours.reduce((sum, h) => sum + h, 0) / hours.length;
  return Math.round(average * 10) / 10;
}
