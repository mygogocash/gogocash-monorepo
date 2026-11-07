import { cutMoney2 } from '@gogocash/contracts';

import type { ReferralBonusClawbackNotifyHook } from 'src/point/referral-bonus-clawback';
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
 * A money notice's amount: cut to 2 decimals on its digits, never rounded
 * (#3106), and `toFixed(2)` only pads. An amount that is not a finite number
 * is sent empty, like the other member money notices, so the copy says "your
 * balance" or "the bonus" instead of a false "0.00" (#5722 review round 1):
 * `cutMoney2(NaN)` is 0.
 */
function noticeAmount(amount: number): string {
  return Number.isFinite(amount) ? cutMoney2(amount).toFixed(2) : '';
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
      // made every locale describe a wallet credit as a points balance. Cut to
      // 2 decimals, never rounded, like every money notice (#3106, #5722):
      // `String(amount)` sent a 12.3456 share as "12.3456".
      vars: {
        amount: noticeAmount(input.amount),
        currency: input.currency,
      },
    });
}

/**
 * 18B (#4812) slice 2: the inviter's notice when the nightly clawback writes a
 * take-back or give-back line. The line's key is the occurrence, so a run that
 * finds the line written cannot notify twice. The amount is cut to 2 decimals,
 * never rounded, like every money notice (#3106); the reference is the friend's
 * conversion id, never the friend's shop.
 */
export function buildReferralBonusClawbackNotifyHook(
  notifications: NotificationDispatcher,
): ReferralBonusClawbackNotifyHook {
  return (input) =>
    notifications.dispatch({
      userId: input.userId,
      event:
        input.kind === 'take_back'
          ? 'referral.bonus_taken_back'
          : 'referral.bonus_restored',
      occurrenceId: input.idempotencyKey,
      vars: {
        amount: noticeAmount(input.amount),
        currency: input.currency,
        reference: input.reference,
      },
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
