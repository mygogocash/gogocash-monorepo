import type { InboundHold } from './hold';

/**
 * Monitor input for plan §12 "postbacks received = conversions upserted".
 * Counts captures the hold stored in the money-check window. When the hold
 * is off, returns 0 so the gap check stays one-sided and does not invent
 * received traffic.
 */
export async function holdPostbacksReceived(
  hold: InboundHold | null,
  window: { readonly since: Date; readonly until: Date },
): Promise<number> {
  if (!hold) return 0;
  return hold.countReceived(window.since, window.until);
}
