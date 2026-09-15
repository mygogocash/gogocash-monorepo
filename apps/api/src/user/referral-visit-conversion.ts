import { Types, isValidObjectId } from 'mongoose';

import { bangkokDayKey } from '../ads/rewarded-ads-day';
import type { ReferralVisitDevice } from './referral-device';
import { resolveReferralViewId } from './referral-view-id';

/**
 * The visitor became a member (B2).
 *
 * The owner's choice was "convert the temporary id to the user id" rather than
 * delete and start again, and this is where that happens. Deleting at signup
 * would have erased the evidence of every SUCCESSFUL invitation and left the
 * funnel holding only failures — exactly backwards.
 *
 * Two things change on the row, and both are the same fact:
 *
 *  - the real user id is stamped on, so one invitation stays one story from
 *    click to first purchase;
 *  - the expiry is removed. The self-destruct exists to clear away strangers,
 *    and this person stopped being one. Unsetting it here rather than on some
 *    later sweep is what makes that true even if the sweep never runs.
 *
 * The view id does NOT change shape — a view id names a visitor and only ever a
 * visitor. A member is already identified by their user id, and a third
 * identifier for the same human is one more thing to hold, leak and forget to
 * erase.
 *
 * Called from the one moment the server certainly holds a consent id and a user
 * id together. That moment recurs on every sign-in, which is why the filter
 * refuses rows already converted: without it an account created in March would
 * be re-stamped, and re-counted, on every login afterwards.
 */

export interface ReferralVisitConversionDeps {
  visitModel: {
    updateMany(
      filter: Record<string, unknown>,
      update: Record<string, unknown>,
    ): Promise<{ modifiedCount?: number } | null>;
  };
  funnelModel: {
    updateOne(
      filter: Record<string, unknown>,
      update: Record<string, unknown>,
      options?: Record<string, unknown>,
    ): Promise<unknown>;
  };
}

export interface ReferralVisitConversionInput {
  /** The raw install id from the request header; used, never stored. */
  consentId?: string | null;
  /** The member this install has just been proven to belong to. */
  userId?: string | null;
  /**
   * The device the signup happened on, from the same fixed list every other
   * row uses. Passed in rather than invented here: a tally row carrying a value
   * that is not a device would quietly break every split taken by device.
   */
  device?: ReferralVisitDevice;
  /** What this install agreed to, resolved by the caller from our own records. */
  consentGranted?: boolean;
  now?: Date;
}

/**
 * Never throws. Identity plumbing must not block or roll back a sign-in, by the
 * same rule the consent account-link beside it already follows.
 */
export async function convertReferralVisitToMember(
  deps: ReferralVisitConversionDeps,
  input: ReferralVisitConversionInput,
): Promise<void> {
  const userId = typeof input.userId === 'string' ? input.userId.trim() : '';
  if (!userId || !isValidObjectId(userId)) return;

  const viewId = resolveReferralViewId({
    headers: { 'x-pdpa-consent-id': input.consentId ?? '' },
  });
  if (!viewId) return;

  const now = input.now ?? new Date();
  try {
    const converted = await deps.visitModel.updateMany(
      { converted_user_id: { $exists: false }, view_id: viewId },
      {
        $addToSet: { steps_reached: 'signup_completed' },
        $set: {
          converted_at: now,
          converted_user_id: new Types.ObjectId(userId),
        },
        $unset: { expires_at: '' },
      },
    );

    /*
     * One account, one count — however many invitations this person happened to
     * open. The tally is the only thing that outlives the visit rows, so a
     * double count there is permanent, and somebody who clicked three friends'
     * links did not create three accounts.
     */
    if (!Number(converted?.modifiedCount ?? 0)) return;

    await deps.funnelModel.updateOne(
      {
        // Both dimensions come from the caller and both stay inside their own
        // vocabulary. Recording a signup under a consent answer it never gave,
        // or a device that does not exist, would make the last bar the one bar
        // that cannot be compared with the five above it.
        consent_granted: input.consentGranted === true,
        day: bangkokDayKey(now),
        device: input.device ?? 'unknown',
        step: 'signup_completed',
      },
      { $inc: { count: 1 } },
      { upsert: true },
    );
  } catch {
    // Deliberately silent: see the contract above.
  }
}
