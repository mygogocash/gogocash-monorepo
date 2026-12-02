import { MongoReferralAdapter } from './referral.mongo.adapter';
import type { ReferralPort } from './referral.port';
import { resolveReferralViewId } from './referral-view-id';

/*
 * What a visitor can ask us to forget, and what they cannot.
 *
 * A row stops being anonymous the moment its visitor creates an account: it
 * then names a member and carries the referral that pays their inviter. Both
 * functions here therefore work only on rows with no `converted_user_id`.
 * Anything else would let an unauthenticated call from one browser erase a
 * member's referral, and account deletion — which asks who you are first — is
 * the route for that.
 *
 * Neither function touches the day tally. Those rows count devices and stopping
 * points and hold no view id, so there is nothing in them to give back.
 */

export interface ReferralViewForgetDeps {
  /**
   * #6467 Part 4: the summary reads a view's anonymous rows through this
   * port. Without one, it reads through the MongoDB adapter over
   * `visitModel`, which sends the same command.
   */
  referrals?: Pick<ReferralPort, 'findAnonymousVisitsOfView'> | null;
  visitModel: {
    deleteMany(filter: Record<string, unknown>): Promise<unknown>;
    find(filter: Record<string, unknown>): {
      lean(): Promise<{ expires_at?: Date | null }[]>;
    };
  };
}

export interface ReferralViewSummary {
  /** When the last row disappears on its own; null when we hold nothing. */
  deletesOn: Date | null;
  held: number;
}

/**
 * The view id this caller may speak for, or an empty string.
 *
 * Identity comes off the consent header exactly as it does on the recording
 * side. A body-supplied id would let any caller name somebody else's rows —
 * which, on a delete, is the whole attack.
 */
function viewIdFor(consentId?: string | null): string {
  if (typeof consentId !== 'string' || !consentId.trim()) return '';
  return (
    resolveReferralViewId({ headers: { 'x-pdpa-consent-id': consentId } }) ?? ''
  );
}

function anonymousRowsOf(viewId: string): Record<string, unknown> {
  return { converted_user_id: { $exists: false }, view_id: viewId };
}

/**
 * Never throws.
 *
 * A privacy screen that errors is worse than one that says "nothing here": the
 * person came to check what we hold, and a failure looks like a refusal.
 */
export async function summariseReferralView(
  deps: ReferralViewForgetDeps,
  input: { consentId?: string | null },
): Promise<ReferralViewSummary> {
  const empty: ReferralViewSummary = { deletesOn: null, held: 0 };
  const viewId = viewIdFor(input.consentId);
  if (!viewId) return empty;

  const referrals =
    deps.referrals ?? new MongoReferralAdapter(deps.visitModel as never);

  try {
    const rows = await referrals.findAnonymousVisitsOfView(viewId);
    if (!Array.isArray(rows) || rows.length === 0) return empty;

    /*
     * The latest expiry, not the earliest: the screen promises the record is
     * gone by the date it shows, and an earlier row disappearing first does not
     * make that true.
     */
    let deletesOn: Date | null = null;
    for (const row of rows) {
      const expires = row?.expires_at;
      if (!(expires instanceof Date)) continue;
      if (deletesOn === null || expires > deletesOn) deletesOn = expires;
    }

    return { deletesOn, held: rows.length };
  } catch {
    return empty;
  }
}

/**
 * Never throws, for the same reason as the summary beside it.
 *
 * Reports how many rows went so the screen can tell the visitor something
 * happened; it is not a permission check, since the filter already limits the
 * delete to rows this device's own view id owns.
 */
export async function forgetReferralView(
  deps: ReferralViewForgetDeps,
  input: { consentId?: string | null },
): Promise<{ deleted: number }> {
  const viewId = viewIdFor(input.consentId);
  if (!viewId) return { deleted: 0 };

  try {
    const result = (await deps.visitModel.deleteMany(
      anonymousRowsOf(viewId),
    )) as { deletedCount?: number } | null;
    return { deleted: Number(result?.deletedCount ?? 0) };
  } catch {
    return { deleted: 0 };
  }
}
