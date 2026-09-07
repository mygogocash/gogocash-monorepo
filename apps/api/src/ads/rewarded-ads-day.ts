const BANGKOK_UTC_OFFSET_MS = 7 * 60 * 60 * 1000;

/** Calendar day in Asia/Bangkok. Thailand has no DST, so this is UTC+7. */
export function bangkokDayKey(now: Date): string {
  const shifted = new Date(now.getTime() + BANGKOK_UTC_OFFSET_MS);
  const year = shifted.getUTCFullYear();
  const month = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const day = String(shifted.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}
