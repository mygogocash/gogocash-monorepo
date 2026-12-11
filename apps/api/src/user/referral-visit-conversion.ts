import { Types, isValidObjectId } from 'mongoose';

import { bangkokDayKey } from '../ads/rewarded-ads-day';
import { MongoReferralAdapter } from './referral.mongo.adapter';
import type { ReferralPort } from './referral.port';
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
 *
 * It also recurs on every token refresh, and the link beacon fires for members
 * who are already signed in. So the filter refuses one more kind of row: a
 * visit first seen AFTER the account was created. That person was a member
 * when they tapped the link, not a visitor, and stamping their id on it would
 * let the nightly reconcile make an existing member somebody's referee — the
 * app itself never lets a signed-in member adopt a pending invite. Those rows
 * are left exactly as they are, expiry included, so they clear away like any
 * stranger's.
 */

export interface ReferralVisitConversionDeps {
  /**
   * #6467 Part 7: the visit conversion and signup day tally go through this
   * port. Without one, the helper uses the MongoDB adapter over the supplied
   * models, which sends the same commands.
   */
  referrals?: Pick<
    ReferralPort,
    'convertAnonymousVisitsOfView' | 'countFunnelStep'
  > | null;
  visitModel: {
    updateMany(
      filter: Record<string, unknown>,
      update: Record<string, unknown>,
    ): Promise<{ modifiedCount?: number } | null>;
  };
  /** Used only by the MongoDB fallback when no port is passed. */
  funnelModel: {
    updateOne(
      filter: Record<string, unknown>,
      update: Record<string, unknown>,
      options?: Record<string, unknown>,
    ): Promise<unknown>;
  };
  /**
   * Where the member's account creation time is read — the line every visit
   * is judged against.
   *
   * Optional only so the type does not force it on every caller. Without it
   * nothing converts: a member whose age cannot be read cannot be told apart
   * from one who joined years before the click, and guessing hands them the
   * invite.
   */
  userModel?: {
    findById(id: Types.ObjectId): {
      select(fields: string): { lean(): { exec(): Promise<unknown> } };
    };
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
  const referrals =
    deps.referrals ??
    MongoReferralAdapter.over({
      funnelModel: deps.funnelModel,
      visitModel: deps.visitModel,
    });
  try {
    const memberId = new Types.ObjectId(userId);
    const joinedAt = await accountCreatedAt(deps, memberId);
    if (!joinedAt) return;

    // At or before, not strictly before: the link was open as the account
    // was made. A row without a first-seen time never matches, which is the
    // safe side of not knowing.
    const converted = await referrals.convertAnonymousVisitsOfView({
      at: now,
      joinedAt,
      memberId,
      viewId,
    });

    /*
     * One account, one count — however many invitations this person happened to
     * open. The tally is the only thing that outlives the visit rows, so a
     * double count there is permanent, and somebody who clicked three friends'
     * links did not create three accounts.
     */
    if (!converted) return;

    await referrals.countFunnelStep({
      // Both dimensions come from the caller and both stay inside their own
      // vocabulary. Recording a signup under a consent answer it never gave,
      // or a device that does not exist, would make the last bar the one bar
      // that cannot be compared with the five above it.
      consent_granted: input.consentGranted === true,
      day: bangkokDayKey(now),
      device: input.device ?? 'unknown',
      step: 'signup_completed',
    });
  } catch {
    // Deliberately silent: see the contract above.
  }
}

async function accountCreatedAt(
  deps: ReferralVisitConversionDeps,
  memberId: Types.ObjectId,
): Promise<Date | null> {
  if (!deps.userModel) return null;
  const member = await deps.userModel
    .findById(memberId)
    .select('createdAt')
    .lean()
    .exec();
  const raw = (member as { createdAt?: unknown } | null)?.createdAt;
  const at =
    raw instanceof Date ? raw : typeof raw === 'string' ? new Date(raw) : null;
  return at && Number.isFinite(at.getTime()) ? at : null;
}
