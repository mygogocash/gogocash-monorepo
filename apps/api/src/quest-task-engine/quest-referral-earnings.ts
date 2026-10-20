/**
 * #2586 — who earned what from one quest's friend-referral task, for the admin
 * quest screen.
 *
 * READ FROM THE PROGRESS ROWS, which are what the award path writes and what
 * the per-inviter cap counts. Each friend owns up to two rows — the joined
 * half and the purchased half — so a friend is one line here with two cells,
 * never two lines. Points are whole numbers end to end: each row records the
 * points it currently holds (`active_awarded_points`, the GoGoPass boost
 * included), and a total is a sum of integers.
 */

export type ReferralHalfState =
  /** The half's points are held now. */
  | 'paid'
  /** Paid once and taken back by a reversal. The friend keeps the cap slot. */
  | 'reversed'
  /** Refused because the inviter had used every slot in this quest. */
  | 'refused_cap'
  /** Refused because the quest has no usable cap; it pays no referral. */
  | 'refused_no_cap'
  /** A row exists but nothing was awarded (for example a pending purchase). */
  | 'pending'
  /** No row: the event has not happened, or was not eligible. */
  | 'none';

export type ReferralEarningsFriend = {
  friend_id: string;
  friend_name: string | null;
  joined: { state: ReferralHalfState; points: number };
  purchased: { state: ReferralHalfState; points: number };
};

export type ReferralEarningsInviter = {
  inviter_id: string;
  inviter_name: string | null;
  /** Friends holding a cap slot: any half that ever paid, reversed or not. */
  friends_counted: number;
  /** Points held now across this inviter's friends. */
  points_active: number;
  friends: ReferralEarningsFriend[];
};

export type ReferralEarningsRow = {
  beneficiary_user_id?: unknown;
  referee_user_id?: unknown;
  progress_scope_key?: unknown;
  active_award?: unknown;
  completed?: unknown;
  award_epoch?: unknown;
  cap_reason?: unknown;
  active_awarded_points?: unknown;
};

function idOf(value: unknown): string {
  if (value === null || value === undefined) return '';
  return String(value).trim();
}

/** The half a row settles. A row from before the split names none: joined. */
function stageOf(row: ReferralEarningsRow): 'joined' | 'purchased' {
  return idOf(row.progress_scope_key).endsWith(':stage:purchased')
    ? 'purchased'
    : 'joined';
}

/** Whole, non-negative points; anything else is corrupt and reads as 0. */
function pointsOf(value: unknown): number {
  const points = Number(value);
  return Number.isInteger(points) && points > 0 ? points : 0;
}

export function referralHalfState(row: ReferralEarningsRow): ReferralHalfState {
  if (row.active_award === true) return 'paid';
  if (Number(row.award_epoch) > 0) return 'reversed';
  if (row.cap_reason === 'max_referrals_per_user') return 'refused_cap';
  if (row.cap_reason === 'max_referrals_per_user_missing') {
    return 'refused_no_cap';
  }
  return 'pending';
}

function everPaid(state: ReferralHalfState): boolean {
  return state === 'paid' || state === 'reversed';
}

/**
 * One entry per inviter, most points first. `names` maps a user id to the
 * name the admin already shows elsewhere (`username`); a missing name is null
 * rather than guessed.
 */
export function summariseQuestReferralEarnings(
  rows: readonly ReferralEarningsRow[],
  names: ReadonlyMap<string, string>,
): ReferralEarningsInviter[] {
  const byInviter = new Map<string, Map<string, ReferralEarningsFriend>>();
  for (const row of rows) {
    const inviterId = idOf(row.beneficiary_user_id);
    const friendId = idOf(row.referee_user_id);
    if (!inviterId || !friendId) continue;
    let friends = byInviter.get(inviterId);
    if (!friends) {
      friends = new Map();
      byInviter.set(inviterId, friends);
    }
    let friend = friends.get(friendId);
    if (!friend) {
      friend = {
        friend_id: friendId,
        friend_name: names.get(friendId) ?? null,
        joined: { state: 'none', points: 0 },
        purchased: { state: 'none', points: 0 },
      };
      friends.set(friendId, friend);
    }
    const state = referralHalfState(row);
    friend[stageOf(row)] = {
      state,
      points: state === 'paid' ? pointsOf(row.active_awarded_points) : 0,
    };
  }

  const inviters: ReferralEarningsInviter[] = [];
  for (const [inviterId, friendMap] of byInviter) {
    const friends = [...friendMap.values()];
    inviters.push({
      inviter_id: inviterId,
      inviter_name: names.get(inviterId) ?? null,
      friends_counted: friends.filter(
        (friend) =>
          everPaid(friend.joined.state) || everPaid(friend.purchased.state),
      ).length,
      points_active: friends.reduce(
        (sum, friend) => sum + friend.joined.points + friend.purchased.points,
        0,
      ),
      friends,
    });
  }
  return inviters.sort(
    (left, right) =>
      right.points_active - left.points_active ||
      right.friends_counted - left.friends_counted ||
      left.inviter_id.localeCompare(right.inviter_id),
  );
}
