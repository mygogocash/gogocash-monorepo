/**
 * The viewer's own clock as the browser reports it: the IANA zone name ("" when
 * the engine gives none) and the offset in `Date#getTimezoneOffset` terms
 * (minutes behind UTC, so Bangkok is -420). The kit's list cells print times on
 * this clock (`format.ts`), so the header's zone note reads it to say which
 * clock that is. Its own module, so a test can put the viewer in another zone
 * without changing the run's TZ (`testing/viewerZone.ts`).
 *
 * Admin pages render only after mount (`AuthGuard`), so this is always the
 * browser's clock, never the server's.
 */
export type ViewerClock = { zone: string; offsetMinutes: number };

export function readViewerClock(now: Date = new Date()): ViewerClock {
  return {
    // guard-ok: viewer-zone-date reads the viewer's zone name only, formats no date
    zone: Intl.DateTimeFormat().resolvedOptions().timeZone ?? "",
    offsetMinutes: now.getTimezoneOffset(),
  };
}
