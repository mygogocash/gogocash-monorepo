import { Types, isValidObjectId } from 'mongoose';

import { normalizeReferralLinkValue } from './referral-link-open';
import { REFERRAL_VIEW_RETENTION_DAYS } from './referral-view-id';

/**
 * Write down that a member actually SENT their invite link.
 *
 * The funnel used to begin at the friend's click, which quietly assumed every
 * invitation reaches somebody. It does not. A member who shares ten links and
 * gets one open has a different problem from a member who shares one — the
 * first has a link nobody acts on, the second has a member who never invites —
 * and until this row existed the two were the same empty space on the chart.
 *
 * This is the INVITER's own action on their own screen, so it needs no consent
 * gate: they are a signed-in member, the code is theirs, and the row is written
 * to our own database rather than sent anywhere. That is a different footing
 * from anything recorded about a visiting friend, who is a stranger with no
 * account — see `referral-visit.ts`, which is gated precisely because of that.
 *
 * Deliberately NOT deduplicated. A member who copies their link five times has
 * tried to invite five times; collapsing that into one row would make the most
 * enthusiastic inviters look like the quietest ones.
 */

/**
 * Every way the Refer & Earn screen can send a link, as the screen itself
 * reports them. Validated server-side rather than trusted, because this arrives
 * on an authenticated endpoint that still must not accept free text into a
 * column anything later groups by.
 *
 * `line`, `messenger` and `more` are the branded share sheet's three buttons.
 * `more` is the sheet's own hand-off to the system share sheet, kept apart from
 * `share_sheet` so the funnel can tell the old direct button from the new one.
 * Append only: rows already stored keep the values they were written with.
 */
export const REFERRAL_SHARE_CHANNELS = [
  'copy',
  'code_copy',
  'facebook',
  'instagram',
  'linkedin',
  'x',
  'share_sheet',
  'qr_save',
  'line',
  'messenger',
  'more',
] as const;

export type ReferralShareChannel = (typeof REFERRAL_SHARE_CHANNELS)[number];

const MS_DAY = 86_400_000;

export function isReferralShareChannel(
  value: unknown,
): value is ReferralShareChannel {
  return (
    typeof value === 'string' &&
    (REFERRAL_SHARE_CHANNELS as readonly string[]).includes(value)
  );
}

export interface ReferralShareInput {
  /** The signed-in member doing the sharing, from the bearer — never the body. */
  referrerUserId: string;
  /** Their own invite code, normalised here the way every other row stores it. */
  referralCode: string;
  channel: ReferralShareChannel;
  now?: Date;
}

/**
 * Never throws.
 *
 * The member has just tapped Share and is waiting for the share sheet. A lost
 * row costs one line of funnel data; a thrown write costs them the invitation
 * they were trying to send.
 */
export async function recordReferralShare(
  model: { create(row: Record<string, unknown>): Promise<unknown> },
  input: ReferralShareInput,
): Promise<void> {
  if (!isReferralShareChannel(input.channel)) return;

  const referrerId =
    typeof input.referrerUserId === 'string' ? input.referrerUserId.trim() : '';
  if (!referrerId || !isValidObjectId(referrerId)) return;

  // One normaliser across the whole funnel: a share filed under a differently
  // shaped code could never be joined to the opens it produced.
  const code = normalizeReferralLinkValue(input.referralCode);
  if (!code) return;

  const now = input.now ?? new Date();
  try {
    await model.create({
      channel: input.channel,
      // The same ninety days the rest of the funnel keeps, so "sent" and
      // "opened" are always counted over the same window. A share that outlived
      // the opens it could be compared against would only ever mislead.
      expires_at: new Date(
        now.getTime() + REFERRAL_VIEW_RETENTION_DAYS * MS_DAY,
      ),
      referral_code: code,
      referrer_id: new Types.ObjectId(referrerId),
      shared_at: now,
    });
  } catch {
    // Deliberately silent: see the contract above.
  }
}
