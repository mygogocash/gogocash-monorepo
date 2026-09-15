import { resolveAnalyticsActor } from '../analytics/actor-key';

/**
 * The view id: who is walking through an invite, before they are anybody.
 *
 * The founder's ask was a temporary id for a visiting friend that deletes
 * itself after ninety days, and their choice was to reuse the id the app
 * already has rather than mint a second one. Those two things pull against
 * each other, because the id the app already has is the PDPA consent id — a
 * per-install record of what someone agreed to, which must outlive any ninety
 * days or we would forget a "no".
 *
 * The view id is how both hold at once. It is a one-way HMAC of the consent id,
 * never the consent id itself, so:
 *
 *   - the phone sends nothing new and stores nothing new;
 *   - the referral rows never contain the identifier the rest of the system
 *     knows this install by, so deleting them really does delete the visitor;
 *   - the same phone still resolves to the same view id on a later click, which
 *     is what makes a trail a trail;
 *   - erasure already works. `actor-key.ts` recomputes the same HMAC from a raw
 *     id and deletes what matches, so an erase request reaches these rows
 *     without this module doing anything.
 *
 * It deliberately borrows `resolveAnalyticsActor` rather than hashing its own:
 * one secret, one rotation story, one deletion path. The documented cost of
 * that secret rotating is inherited too — historical view ids orphan, so a
 * returning visitor starts a fresh trail. That is the right trade for a funnel
 * and would be the wrong one for money, which is why no money is keyed on this.
 *
 * Signed-in wins over the install header, and that is the conversion the
 * founder picked: when a friend finally creates an account the thread stops
 * being keyed on a stranger's phone and becomes keyed on the member.
 */
export function resolveReferralViewId(req: {
  headers?: Record<string, unknown>;
  user?: { sub?: unknown } | null;
}): string | null {
  return resolveAnalyticsActor(req)?.actorKey ?? null;
}

/**
 * Ninety days, counted from the LATEST click rather than the first.
 *
 * Founder decision 2026-09-15: a friend who opens the link again on day eighty
 * is still deciding, and their trail should not vanish underneath them at day
 * ninety. Silence is what expires, not the invitation's age.
 */
export const REFERRAL_VIEW_RETENTION_DAYS = 90;

/**
 * Opt-in, by the same rule and for the same reason as `REFERRAL_BONUS_ENABLED`.
 *
 * This subsystem writes rows about people who have no account and have agreed
 * to nothing. The privacy notice has not caught up yet — founder's call to
 * build ahead of it on 2026-09-15 — so the machine ships complete and switched
 * off, and starts only when someone deliberately turns it on. A deploy must
 * never be the thing that begins recording strangers.
 */
export function isReferralViewTrackingEnabled(
  raw: string | undefined = process.env.REFERRAL_VIEW_TRACKING_ENABLED,
): boolean {
  return raw?.trim().toLowerCase() === 'true';
}
