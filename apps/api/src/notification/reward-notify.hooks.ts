import type { PurchaseNotifyHook } from 'src/tasks/legacy-purchase-writer';
import type { ReferralBonusNotifyHook } from 'src/point/referral-bonus-hook';
import type { ReferralFriendJoinedNotifyHook } from 'src/quest-task-engine/account-registration.service';
import type {
  NotificationDispatchInput,
  NotificationDispatchResult,
} from './notification.service';

/**
 * Narrow seam the reward writers depend on. They must not import the Nest
 * service (they are deliberately dependency-free pure functions), so both cron
 * call sites compose their hooks through these adapters instead.
 */
export interface NotificationDispatcher {
  dispatch(
    input: NotificationDispatchInput,
  ): Promise<NotificationDispatchResult>;
}

/**
 * `amount` here is a Point balance, not a fiat figure — the legacy purchase
 * writer credits integer points. Labelling the unit "points" keeps the email
 * honest instead of implying a currency the number is not in.
 */
export function buildCashbackConfirmedNotifyHook(
  notifications: NotificationDispatcher,
): PurchaseNotifyHook {
  return (input) =>
    notifications.dispatch({
      userId: input.userId,
      event: 'cashback.confirmed',
      // Reuse the money ledger's payout key so notification idempotency has
      // exactly the same grain as the payout idempotency.
      occurrenceId: input.payoutKey,
      vars: {
        amount: String(input.amount),
        currency: 'points',
        reference: String(input.conversionId),
      },
    });
}

export function buildReferralBonusNotifyHook(
  notifications: NotificationDispatcher,
): ReferralBonusNotifyHook {
  return (input) =>
    notifications.dispatch({
      userId: input.userId,
      event: 'referral.bonus_credited',
      occurrenceId: input.idempotencyKey,
      // Cash, with its currency. Sent as `points` until #2588, which is what
      // made every locale describe a wallet credit as a points balance.
      vars: { amount: String(input.amount), currency: input.currency },
    });
}

export interface ReferralFriendJoinedNotifyDeps {
  /**
   * The Referral programme's emergency hold (`referral_bonus_paused`), read
   * live. Only an explicit `false` lets the message promise money; `true`, any
   * other answer or a failed read sends the version that promises nothing.
   */
  bonusPaused: () => Promise<boolean>;
}

/**
 * Whether this friend's inviter may be promised a cash share (#3101).
 *
 * Two facts, both required. The friend's own sign-up stamp must be exactly
 * `true`: it is the value every payout for this friend is decided from, so a
 * friend stamped `false` never pays and an unstamped friend waits for the
 * backfill. And payouts must not be on hold. The hold is read only for a
 * stamped-eligible friend, and a failed read is "do not promise", never a
 * reason to skip the message.
 */
async function promisesInviterCash(
  friendBonusEligible: boolean | null,
  deps: ReferralFriendJoinedNotifyDeps,
): Promise<boolean> {
  if (friendBonusEligible !== true) return false;
  try {
    return (await deps.bonusPaused()) === false;
  } catch {
    return false;
  }
}

/**
 * The referrer's FIRST signal, at signup — distinct from the bonus message,
 * which only fires once the friend spends. Without this, inviting someone was
 * silent for days and read as broken.
 *
 * Only reads and copy are decided here; nothing about a payout. The message
 * follows the friend's stamp, it never sets or changes it.
 */
export function buildReferralFriendJoinedNotifyHook(
  notifications: NotificationDispatcher,
  deps: ReferralFriendJoinedNotifyDeps,
): ReferralFriendJoinedNotifyHook {
  return async (input) => {
    const cash = await promisesInviterCash(input.friendBonusEligible, deps);
    return notifications.dispatch({
      userId: input.userId,
      event: 'referral.friend_joined',
      // Same grain as the base referral ledger key, so a retried registration
      // cannot mail the same member twice.
      occurrenceId: input.idempotencyKey,
      // The copy selector only. Nothing about the friend (name, email, phone)
      // goes in: none of it is the referrer's business.
      vars: cash ? { inviterReward: 'cash' } : {},
    });
  };
}
