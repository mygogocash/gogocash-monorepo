import { Types } from 'mongoose';
import { isInsideBonusPeriod, type BonusPeriod } from './referral-bonus-launch';
import {
  calculateReferralBonusPoints,
  referralBonusPayoutKey,
} from './referral-bonus';
import { applyInviterCap } from './referral-reward-settings';

/**
 * Referral bonus payout orchestration (MONEY / R0).
 *
 * What this pays, in the founder's own numbers:
 *
 *   brand pays 100 raw cashback
 *     → the friend keeps 70, exactly as they would with no referral
 *     → the inviter receives 15% of that 70 = 10.5
 *     → GoGoCash keeps the rest of its fee, 19.5
 *
 * The bonus is a percentage of WHAT THE FRIEND ACTUALLY RECEIVED, and it still
 * comes out of GoGoCash's own fee — the friend's cashback is untouched.
 *
 * It used to be a percentage of the brand's raw payout. That was changed on
 * 2026-09-10 because raw payout is a figure no member ever sees, so the promise
 * could not be stated honestly. Against the two numbers a member CAN see, on
 * one ฿1,000 order:
 *
 *                                brand at 5%   brand at 10%
 *   friend's cashback                35             70
 *   inviter's bonus (10% of raw)      5             10
 *   as % of what the friend PAID     0.5%          1.0%    <- varies per store
 *   as % of the friend's CASHBACK    ~14%          ~14%    <- constant
 *
 * "% of the amount paid" is `0.1 × the brand's rate`, so no single honest number
 * can be printed: publish one and it over-promises on every lower-rate brand,
 * and on a very low-rate brand you would owe more than you collected.
 * Share-of-cashback is the only form that can be advertised, so it is the form
 * the engine pays.
 *
 * The rate moved 10 → 15 with the base, which slightly INCREASES the uncapped
 * cost (0.15 × 0.70 = 10.5% of raw, against 10%) — the answer to the old
 * comment's worry that a net base "would silently underpay it".
 *
 * `sourceNetCashback` is what the friend can actually withdraw:
 * `cappedConversionNet`, after the fee AND after the per-offer Max cap. Owner's
 * call over the uncapped amount, so the advertised share is literally true on
 * every conversion — including capped ones, where it pays the inviter less than
 * the old rule did.
 *
 * It is paid as CASH into the inviter's wallet, alongside their own approved
 * cashback — not as points. Points are a quest score; they rank a member for a
 * prize and are a different system entirely.
 *
 * Called only AFTER a referred friend's purchase conversion has been reconciled
 * and their cashback durably credited (see `awardReconciledPurchaseConversion`).
 * The order is fixed and load-bearing: **conversion approved → GoGoCash paid →
 * friend paid → inviter paid.** Nobody is ever paid before approval, which is
 * why a paid-then-refunded clawback is not a case this path handles.
 *
 * Every side effect is idempotent:
 *  - the cash credit carries a deterministic key, so a retried event credits
 *    the wallet at most once;
 *  - the audit row upserts on the same key, so history never duplicates.
 */

/**
 * How many of a friend's approved conversions still earn their inviter.
 * The eleventh onwards pays nothing.
 */
export const REFERRAL_BONUS_MAX_CONVERSIONS_PER_FRIEND = 10;

export interface ReferralBonusInput {
  /** The referred friend who just earned cashback. */
  refereeUserId: string;
  /**
   * #4336 review round 1 money M3: the other ids the friend is the same
   * person as: the kept account their account was merged into, and the
   * order's current owner. An inviter that is one of them is the friend
   * themself (`self_referral`), as when it is `refereeUserId`.
   */
  refereeSameAs?: readonly string[];
  /**
   * The BRAND's raw cashback on the friend's purchase, before GoGoCash's fee —
   * a conversion's `payout`. No longer the base for the bonus; kept because the
   * audit row records it, and a payout nobody can re-derive is not a trail.
   */
  sourceRawPayout: number;
  /**
   * What the friend can actually WITHDRAW — `cappedConversionNet`, after the
   * system fee and after the per-offer Max cap. This is the base for the bonus,
   * and the number the customer copy quotes a share of.
   */
  sourceNetCashback: number;
  /** Currency of that raw payout; the inviter is paid in the same one. */
  sourceCurrency: string;
  /** Network conversion id of the friend's qualifying purchase. */
  sourceConversionId: number;
  /** The friend's own purchase payout key (namespaces the bonus key). */
  sourcePayoutKey: string;
  /**
   * When the referred friend's own account was created.
   *
   * A special bonus period prices the cohort it recruited, so this is what
   * decides whether a friend belongs to one. Null when unknown, which keeps
   * the ordinary limit.
   */
  friendJoinedAt?: Date | null;
  /**
   * When the NETWORK APPROVED this purchase — not when the friend shopped.
   *
   * Approval is when the money became real: the brand paid GoGoCash, GoGoCash
   * paid the customer, and only then is there a share to pass on. The shopping
   * date deliberately does not matter here, and the friend's first ten
   * APPROVED conversions are what the per-friend limit counts, so the launch
   * line has to be drawn against the same date the limit is.
   */
  sourceApprovedAt?: Date | null;
}

export interface ReferrerCashCredit {
  referrerUserId: string;
  amount: number;
  currency: string;
  sourceConversionId: number;
  idempotencyKey: string;
}

interface ReferralPayoutAuditModel {
  updateOne(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
    options?: Record<string, unknown>,
  ): Promise<{ upsertedCount?: number } | unknown>;
}

export interface ReferralBonusDeps {
  /**
   * Whether a payout may happen at all, resolved by the caller. The payout
   * hook passes `true` only after the emergency hold and the friend's sign-up
   * stamp (#3101) have both allowed one.
   */
  enabled: boolean;
  /** Resolve the referrer's user id for a referee, or null when none. */
  referrerLookup: (refereeUserId: string) => Promise<string | null>;
  /** Current referral_bonus_percent from the FeeRate singleton. */
  feeRatePercentProvider: () => Promise<number>;
  /**
   * How many bonuses this friend has already earned their inviter, EXCLUDING
   * the conversion being paid right now. The exclusion is what makes a retry
   * safe: counting the current conversion would let its own replay be refused
   * as an eleventh.
   */
  paidBonusCountForReferee: (
    refereeUserId: string,
    excludeConversionId: number,
  ) => Promise<number>;
  /** Credits the inviter's wallet with real cashback, idempotently. */
  creditReferrerCash: (credit: ReferrerCashCredit) => Promise<unknown>;
  referralPayoutModel: ReferralPayoutAuditModel;
  /**
   * Ceiling on this single payout, from the admin Referral programme page.
   * Absent or 0 means no ceiling — see `referral-reward-settings.ts`, where
   * that reading is settled and pinned, because the admin screen prints a bare
   * `0` and says nothing about which way it goes.
   */
  maxCapProvider?: () => Promise<number>;
  /**
   * How many of one friend's conversions may pay. Absent keeps the ten this
   * engine shipped with, so composing without it moves nobody's money.
   */
  maxConversionsProvider?: () => Promise<number>;
  /**
   * When the referral bonus programme started paying, or null before it ever
   * has. Nothing approved before that instant earns anybody anything.
   *
   * ABSENT MEANS NO LINE, WHICH PAYS. That reading is deliberate: the line is
   * only ever missing when the programme has never been switched on, and a
   * composition that forgets to pass this must not silently stop paying every
   * inviter. The switch itself (`enabled`) is what fails closed.
   */
  programmeStartedAt?: () => Promise<Date | null>;
  /**
   * The special bonus period, if one is configured. Inside it the per-friend
   * limit does not apply, and the payout is recorded so it never spends that
   * friend's ordinary allowance once the period closes.
   */
  bonusPeriodProvider?: () => Promise<BonusPeriod>;
  now?: Date;
}

export type ReferralBonusResult =
  | { status: 'disabled' }
  /**
   * The friend's account is stamped `false`: they signed up while the
   * Referral bonus switch was off (#3101). Settles; their inviter never earns
   * from this friend, even after the switch is turned on.
   */
  | { status: 'ineligible' }
  /**
   * The friend's account carries NO stamp yet (#3101): unknown, not "off".
   * Like 'disabled', it settles nothing and spends no attempt; the purchase
   * stays owed until the backfill stamps the account.
   */
  | { status: 'awaiting_stamp' }
  | { status: 'no_referrer' }
  | { status: 'self_referral' }
  | { status: 'zero_bonus' }
  | { status: 'friend_limit_reached' }
  | { status: 'before_launch' }
  | {
      status: 'paid';
      referrerId: string;
      bonus: number;
      percent: number;
      idempotency_key: string;
      /** True only when the audit row was freshly inserted (not a replay). */
      fresh: boolean;
    };

export async function awardReferralBonusForConversion(
  input: ReferralBonusInput,
  deps: ReferralBonusDeps,
): Promise<ReferralBonusResult> {
  if (!deps.enabled) return { status: 'disabled' };

  /*
   * The launch line, before any lookup or arithmetic.
   *
   * Placed first among the per-conversion checks on purpose: a purchase from
   * before the programme must not consume one of the friend's ten paying
   * conversions. Charging the allowance for a purchase that paid nobody would
   * let a friend arrive on launch day already spent.
   */
  if (deps.programmeStartedAt) {
    const startedAt = await deps.programmeStartedAt();
    if (startedAt) {
      /*
       * THROWS rather than refusing. A conversion with no approval date cannot
       * be proved to sit on either side of the line, and both silent answers
       * are wrong: paying risks a pre-launch bonus, and refusing would stamp
       * the purchase settled, which nothing ever revisits — a permanent loss
       * recorded as a correct decision.
       *
       * Throwing is the one answer that keeps the question open. The caller
       * already marks the purchase "inviter bonus owed" before this runs, so a
       * throw leaves a debt the nightly sweep retries and the 6am note
       * reports. Unreachable by construction anyway: the hook resolves the
       * date from the approval moment and falls back to the conversion date,
       * which every conversion carries.
       */
      if (!input.sourceApprovedAt) {
        throw new Error(
          'Referral bonus cannot be decided: the purchase carries no approval date, ' +
            'and the programme start line needs one.',
        );
      }
      if (input.sourceApprovedAt.getTime() < startedAt.getTime()) {
        return { status: 'before_launch' };
      }
    }
  }

  const referrerId = (await deps.referrerLookup(input.refereeUserId))
    ?.toString()
    .trim();
  if (!referrerId) return { status: 'no_referrer' };
  const friend = new Set(
    [input.refereeUserId, ...(input.refereeSameAs ?? [])].map((id) =>
      id.toString().trim().toLowerCase(),
    ),
  );
  if (
    referrerId === input.refereeUserId.toString().trim() ||
    friend.has(referrerId.toLowerCase())
  ) {
    return { status: 'self_referral' };
  }

  const percent = await deps.feeRatePercentProvider();
  // Throws on a negative/NaN source — fail closed rather than pay a guess.
  // A friend who received nothing (fully capped, or a zero payout) earns their
  // inviter nothing: a share of zero is zero, and this returns 'zero_bonus'.
  const uncapped = calculateReferralBonusPoints(
    input.sourceNetCashback,
    percent,
  );
  /*
   * WHICH SETTINGS ARE ACTIVE, resolved before the ceiling is applied.
   *
   * The everyday numbers are the foundation. A special bonus period is a short
   * window with its own, and while a purchase falls inside it those are the
   * ones that run. A campaign that says nothing about a number leaves the
   * everyday one in force, so it only ever changes what it was given.
   */
  const period = deps.bonusPeriodProvider && (await deps.bonusPeriodProvider());
  const inBonusPeriod = period
    ? isInsideBonusPeriod({
        approvedAt: input.sourceApprovedAt ?? null,
        friendJoinedAt: input.friendJoinedAt ?? null,
        period,
      })
    : false;
  const active = inBonusPeriod && period ? period : null;

  /*
   * The ceiling is applied HERE, before the wallet credit and before the audit
   * row, so both carry the figure that actually moved. A cap applied after the
   * credit would make every capped payout look short by the difference to
   * anyone reconciling the ledger later.
   */
  const everydayCap = deps.maxCapProvider ? await deps.maxCapProvider() : 0;
  const bonus = applyInviterCap(uncapped, active?.maxCap ?? everydayCap);
  if (bonus <= 0) return { status: 'zero_bonus' };

  /*
   * The per-friend limit. A period does not EXEMPT its payments from it —
   * every payout it makes is an ordinary payout row and still counts — it
   * replaces the number while the window is open. So the everyday ten resumes
   * afterwards against whatever total the campaign left behind: twelve earned
   * inside a period means that friend never pays again, eight means they have
   * two left. The owner settled both cases on 2026-09-20.
   */
  const activeMaxConversions =
    active?.maxConversions ??
    (deps.maxConversionsProvider
      ? await deps.maxConversionsProvider()
      : REFERRAL_BONUS_MAX_CONVERSIONS_PER_FRIEND);

  // Zero is the campaign saying "no limit"; the everyday field refuses a zero,
  // so the two spellings can never be confused for one another.
  if (activeMaxConversions > 0) {
    const alreadyPaid = await deps.paidBonusCountForReferee(
      input.refereeUserId,
      input.sourceConversionId,
    );
    if (alreadyPaid >= activeMaxConversions) {
      return { status: 'friend_limit_reached' };
    }
  }

  const key = referralBonusPayoutKey(input.sourcePayoutKey);

  // 1) Credit the inviter's wallet (idempotent via the deterministic key).
  await deps.creditReferrerCash({
    referrerUserId: referrerId,
    amount: bonus,
    currency: input.sourceCurrency,
    sourceConversionId: input.sourceConversionId,
    idempotencyKey: key,
  });

  // 2) Append the immutable audit row (idempotent upsert on the same key).
  // Mirror PointService.addPointsToUser: concurrent upserts against the unique
  // idempotency_key raise E11000; treat that as a successful replay (#2346).
  const createdAt = deps.now ?? new Date();
  const clampedPercent = Math.min(100, Math.max(0, percent));
  let auditWrite: unknown;
  try {
    auditWrite = await deps.referralPayoutModel.updateOne(
      { idempotency_key: key },
      {
        $setOnInsert: {
          referrer_id: new Types.ObjectId(referrerId),
          referee_id: new Types.ObjectId(input.refereeUserId),
          source_conversion_id: input.sourceConversionId,
          source_payout_key: input.sourcePayoutKey,
          // Unchanged meaning, so rows written before 2026-09-10 still read the
          // same. The net sits beside it as the figure actually used.
          source_amount: input.sourceRawPayout,
          source_net_cashback: input.sourceNetCashback,
          percent: clampedPercent,
          bonus_amount: bonus,
          idempotency_key: key,
          createdAt,
        },
      },
      { upsert: true },
    );
  } catch (error) {
    if ((error as { code?: number })?.code !== 11000) throw error;
    auditWrite = { upsertedCount: 0, matchedCount: 1, modifiedCount: 0 };
  }
  const fresh =
    typeof auditWrite === 'object' &&
    auditWrite !== null &&
    'upsertedCount' in auditWrite &&
    Number((auditWrite as { upsertedCount?: number }).upsertedCount ?? 0) > 0;

  return {
    status: 'paid',
    referrerId,
    bonus,
    percent: clampedPercent,
    idempotency_key: key,
    fresh,
  };
}
