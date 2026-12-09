import type { Types } from 'mongoose';

import { bangkokDayKey } from '../ads/rewarded-ads-day';
import { MongoReferralAdapter } from './referral.mongo.adapter';
import type { ReferralPort } from './referral.port';
import { REFERRAL_VISIT_TRAIL_CAP } from './referral-visit';

/**
 * How far an invited friend got AFTER they stopped being a visitor.
 *
 * The visitor funnel in `referral-visit.ts` ends at `signup_completed`, and for
 * a long time so did the story: we could say an invitation produced an account
 * and nothing about whether that account was ever worth anything to the inviter.
 * Nobody is paid at signup — the bonus is a share of the friend's cashback — so
 * a funnel that stops there stops one step before the only outcome that pays.
 *
 * These three steps close that gap:
 *
 *  - `phone_verified` — the sybil gate. An unverified friend never settles the
 *    base bonus at all (see referral-phone-verified-recovery), so an invitation
 *    parked here looks successful and earns nothing.
 *  - `first_activation` — the friend actually went shopping through us.
 *  - `first_conversion_approved` — the purchase was approved. THIS is where the
 *    inviter finally earns, and the true end of the invitation.
 *
 * WRITTEN BY THE SERVER, NEVER REPORTED BY A BROWSER. Each of these asserts
 * that a member did something that moves money; a caller able to claim one
 * could manufacture paid invitations. That is the same reason
 * `signup_completed` is absent from `CLIENT_REPORTABLE_REFERRAL_STEPS`, and
 * these sit one step closer to the money than it does.
 *
 * Keyed by the MEMBER, not the view id. A visitor is recognised by their
 * install; once converted, the person is identified by their account and the
 * install may well be gone — a friend who verifies a phone a week later is
 * often on a fresh session. `converted_user_id` is the join, which is exactly
 * what it was stamped on the row for.
 */

export const REFERRAL_MEMBER_STEPS = [
  'phone_verified',
  'first_activation',
  'first_conversion_approved',
] as const;

export type ReferralMemberStep = (typeof REFERRAL_MEMBER_STEPS)[number];

export function isReferralMemberStep(
  value: unknown,
): value is ReferralMemberStep {
  return (
    typeof value === 'string' &&
    (REFERRAL_MEMBER_STEPS as readonly string[]).includes(value)
  );
}

/** What the member-step writer needs of the referral store. */
export type ReferralMemberStepPort = Pick<
  ReferralPort,
  | 'findVisitsConvertedBy'
  | 'addConvertedVisitStep'
  | 'appendConsentedConvertedTrail'
  | 'countFunnelStep'
>;

export interface ReferralMemberStepDeps {
  /**
   * #6467 Parts 4, 6 and 7: the member's converted rows are read, and their
   * step and trail (Part 7) and the day tally (Part 6) written, through this
   * port. Without one, the helper goes through the MongoDB adapter over
   * `visitModel` and `funnelModel`, which sends the same commands.
   */
  referrals?: ReferralMemberStepPort | null;
  visitModel: {
    find(filter: Record<string, unknown>): {
      lean(): { exec(): Promise<Record<string, unknown>[]> };
    };
    updateMany(
      filter: Record<string, unknown>,
      update: Record<string, unknown>,
    ): Promise<unknown>;
  };
  funnelModel: {
    updateOne(
      filter: Record<string, unknown>,
      update: Record<string, unknown>,
      options?: Record<string, unknown>,
    ): Promise<unknown>;
  };
}

export interface ReferralMemberStepInput {
  userId: Types.ObjectId;
  step: ReferralMemberStep;
  now?: Date;
}

/**
 * Never throws. A member is verifying a phone or completing a purchase; none of
 * that may fail because a funnel row did. Same contract as every other write in
 * this system.
 */
export async function recordReferralMemberStep(
  deps: ReferralMemberStepDeps,
  input: ReferralMemberStepInput,
): Promise<void> {
  if (!isReferralMemberStep(input.step)) return;

  const now = input.now ?? new Date();

  const referrals =
    deps.referrals ??
    MongoReferralAdapter.over({
      funnelModel: deps.funnelModel,
      visitModel: deps.visitModel,
    });

  try {
    const rows = await referrals.findVisitsConvertedBy(input.userId);
    if (!Array.isArray(rows) || !rows.length) return;

    /*
     * One person, one count. Somebody who opened three friends' links carries
     * three rows and is still one friend who verified one phone; incrementing
     * per row would triple every number taken after signup. The tally is the
     * only thing that outlives the rows, so that error would be permanent.
     */
    const alreadyReached = rows.some((row) => {
      const reached = (row as { steps_reached?: unknown }).steps_reached;
      return Array.isArray(reached) && reached.includes(input.step);
    });

    await referrals.addConvertedVisitStep(input.userId, input.step, now);

    /*
     * The timed trail is the one field that needs the friend's agreement, and
     * agreement is recorded per row. Pushing it in a second, narrower write is
     * what keeps that true — a single update cannot push conditionally.
     */
    await referrals.appendConsentedConvertedTrail(
      input.userId,
      { at: now, step: input.step },
      REFERRAL_VISIT_TRAIL_CAP,
    );

    if (alreadyReached) return;

    /*
     * Device and consent describe the landing, and a member with several rows
     * landed several times. The most recent one is the answer: it is the visit
     * that was still live when they became a member, so the bar this person
     * lands in is the bar their own last arrival belongs to.
     */
    const representative = [...rows].sort(
      (a, b) =>
        dateValue((b as { last_seen_at?: unknown }).last_seen_at) -
        dateValue((a as { last_seen_at?: unknown }).last_seen_at),
    )[0] as { consent_granted?: unknown; device?: unknown };

    await referrals.countFunnelStep({
      consent_granted: representative?.consent_granted === true,
      day: bangkokDayKey(now),
      device:
        typeof representative?.device === 'string'
          ? representative.device
          : 'unknown',
      step: input.step,
    });
  } catch {
    // Deliberately silent: see the contract above.
  }
}

function dateValue(value: unknown): number {
  const at = value instanceof Date ? value : new Date(String(value ?? ''));
  const ms = at.getTime();
  return Number.isFinite(ms) ? ms : 0;
}
