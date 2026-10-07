import { Model, Types } from 'mongoose';
import type { User } from 'src/user/schemas/user.schema';
import type { FeeRate } from 'src/withdraw/schemas/feeRate.schema';
import type { ReferralPayout } from './schemas/referral-payout.schema';
import { REFERRAL_BONUS_DEFAULT_PERCENT } from './referral-bonus';
import {
  isReferralBonusEligibleStamp,
  isReferralBonusSourceConfirmed,
} from './referral-bonus-eligibility';
import { legacySyntheticConversionId } from 'src/tasks/legacy-reward-identity';
import { REFERRAL_BONUS_OFFER_NAME } from 'src/withdraw/synthetic-payout-conversion';
import type { Conversion } from 'src/withdraw/schemas/conversion.schema';
import type { InviterRewardSettings } from './referral-reward-settings';
import {
  cappedConversionNet,
  effectiveMaxCap,
  resolveConversionNetTerms,
  resolveMaxCapEnforceFrom,
} from 'src/withdraw/withdraw-conversion-cap';
import {
  awardReferralBonusForConversion,
  type ReferralBonusInput,
  type ReferralBonusResult,
  type ReferrerCashCredit,
} from './referral-bonus-writer';
import { readStoredDate } from './referral-bonus-launch';

/**
 * Look up the referrer for a given referred friend.
 *
 * Reads `User.referred_by`, which registration stamps for every referred
 * account. This used to read the flat 50-point signup Point row instead
 * (`action: 'referral'`), but that row was deleted with the flat bonus — and
 * it was always the weaker source: it was withheld from any friend without a
 * verified phone, so a LINE-only referral looked unreferred here. The User
 * field carries no such gate.
 *
 * Returns null when the friend arrived on their own.
 */
export async function resolveReferee(
  userModel: Pick<Model<User>, 'findById'>,
  refereeUserId: string,
): Promise<{
  referrerId: string | null;
  joinedAt: Date | null;
  /** Signup stamp (#3101). Absent means OFF. */
  bonusEligible: boolean;
}> {
  const row = (await userModel
    .findById(
      new Types.ObjectId(refereeUserId),
      'referred_by createdAt referral_bonus_eligible',
    )
    .lean()) as {
    referred_by?: unknown;
    createdAt?: unknown;
    referral_bonus_eligible?: unknown;
  } | null;
  const referrer = row?.referred_by;
  const trimmed = typeof referrer === 'string' ? referrer.trim() : '';
  return {
    referrerId: trimmed ? trimmed : null,
    joinedAt: readStoredDate(row?.createdAt),
    bonusEligible: isReferralBonusEligibleStamp(
      row?.referral_bonus_eligible === true
        ? true
        : row?.referral_bonus_eligible === false
          ? false
          : undefined,
    ),
  };
}

/**
 * Single source of truth for the referral bonus percentage:
 * FeeRate.referral_bonus_percent on the fee singleton. Falls back to the schema
 * default when the singleton or field is absent (fresh DB / pre-migration).
 */
export async function resolveReferralBonusPercent(
  feeRateModel: Pick<Model<FeeRate>, 'findOne'>,
): Promise<number> {
  const row = await feeRateModel.findOne().lean();
  const value = (row as { referral_bonus_percent?: unknown } | null)
    ?.referral_bonus_percent;
  return typeof value === 'number' && Number.isFinite(value)
    ? value
    : REFERRAL_BONUS_DEFAULT_PERCENT;
}

/**
 * Mints the inviter's bonus as real cashback in their wallet.
 *
 * A conversion, not a Point row: cash and points are different systems here —
 * conversions are what a member can withdraw, points are a quest score. It
 * carries `REFERRAL_BONUS_OFFER_NAME` so the fee exemption and the
 * "not a purchase" exclusions both recognise it; without that marker the bonus
 * would be reprocessed as a shopping trip and mint another bonus on top.
 *
 * Idempotent on `referral_bonus_payout_key`, so a retried conversion event
 * credits the wallet exactly once.
 */
async function creditReferrerCash(
  conversionModel: Pick<Model<Conversion>, 'updateOne'>,
  credit: ReferrerCashCredit,
): Promise<void> {
  const referrerId = new Types.ObjectId(credit.referrerUserId);
  await conversionModel.updateOne(
    { referral_bonus_payout_key: credit.idempotencyKey },
    {
      $setOnInsert: {
        conversion_id: legacySyntheticConversionId(credit.idempotencyKey),
        provider_conversion_id: credit.idempotencyKey,
        referral_bonus_payout_key: credit.idempotencyKey,
        offer_id: 0,
        offer_name: REFERRAL_BONUS_OFFER_NAME,
        merchant_id: 0,
        user_id: referrerId,
        aff_sub1: `user_id:${credit.referrerUserId}`,
        conversion_status: 'approved',
        datetime_conversion: new Date(),
        currency: credit.currency,
        payout: credit.amount,
        sale_amount: 0,
        base_payout: 0,
        bonus_payout: 0,
        source: 'involve',
        adv_sub1: `referral_bonus:source_conversion:${credit.sourceConversionId}`,
        // The friend's purchase that earned this bonus, as a number rather
        // than a prefixed string. The wallet shows it as the row's only
        // reference — the bonus's own conversion_id is an internal negative
        // hash that matches nothing anyone can look up. adv_sub1 keeps the
        // older form so rows written before this field still resolve.
        referral_bonus_source_conversion_id: credit.sourceConversionId,
      },
    },
    { upsert: true },
  );
}

/**
 * Optional notification for the REFERRER (a different member from the referee,
 * with their own inbox and their own opt-out). Fires only on a paid bonus, and
 * carries the bonus payout key as the occurrence identity so the notification
 * layer's idempotency fence matches the money ledger's.
 */
export type ReferralBonusNotifyHook = (input: {
  userId: string;
  /**
   * The CASH credited to the inviter's wallet, in `currency` — not points.
   *
   * Named `points` until #2588, which is how all three locales came to email an
   * inviter paid ฿21 that they had earned "21 points". Points are a quest score
   * and a different system entirely; see `creditReferrerCash`.
   */
  amount: number;
  currency: string;
  idempotencyKey: string;
}) => Promise<unknown>;

/**
 * Optional analytics callback for a freshly paid referral bonus. Injected so
 * this module stays free of AnalyticsService — compose at the Nest call site.
 */
export type ReferralBonusAnalyticsHook = (input: {
  referrerId: string;
  bonus: number;
  /** The bonus's own currency, so the amount can be totalled (#2610). */
  currency: string;
  idempotencyKey: string;
}) => Promise<unknown> | void;

/**
 * Compose the injected models into the `referralBonus` hook consumed by
 * `awardReconciledPurchaseConversion`. Reading the kill-switch per-invocation
 * lets the flag flip without a redeploy.
 */
/**
 * What the purchase writer sends. The friend's actual cashback is NOT in here —
 * only the raw payout and the two things needed to derive it — because working
 * it out needs the fee singleton, and fee knowledge lives in this module.
 */
export type ReferralBonusHookInput = Omit<
  ReferralBonusInput,
  'sourceNetCashback'
> & {
  /*
   * The purchase's configured Max cap (see `FriendCashbackSource`), handed
   * over UNRESOLVED and asked for only once the friend's eligibility stamp
   * and the emergency pause both allow a payout. Choosing a partner shop's
   * cap needs the batch's offers read, and when that read failed the choice
   * throws (`OfferMaxCapIndexMissingError`) to fail closed. Resolved up front,
   * that throw fired while payouts were off too, and "not now" was recorded as
   * a failure that spent one of the purchase's retry attempts.
   */
  sourceMaxCap?: () => number | null;
  sourceDatetimeConversion?: Date | string | number | null;
  /**
   * Partner / stored conversion status. Bonus waits for Confirmed (#3101 /
   * #3107). Absent is treated as not confirmed.
   */
  sourceConversionStatus?: unknown;
  /** #3106 — purchase-time fee % / Max cap when the ingest stamp wrote them. */
  termsFeePercent?: number | null;
  termsMaxCap?: number | null;
  /*
   * The referral rate pinned to this purchase when it completed.
   *
   * The inviter earns a % of what their friend earned. The friend's side is a
   * live calculation deliberately shared with the wallet, so the two never
   * drift. The RATE is not like that: an operator edits it from the admin
   * screen, and that edit must not reach backwards into a bonus somebody has
   * already earned — a payment retried eight nights later still owes the rate
   * that applied on the night it was earned.
   *
   * Absent means no rate was pinned (nothing pins it yet on the older paths),
   * and the live setting is used exactly as before.
   */
  percentOverride?: number;
};

/**
 * What the friend can actually withdraw from this conversion.
 *
 * The same formula the wallet and the withdrawal gate use — fee first, then the
 * Max cap, and the cap only on or after the disclosure cutoff. Kept identical on
 * purpose: the customer copy promises a share of the cashback a member can see,
 * so a second formula here would make the promise wrong for anyone who checks.
 */
export type FeeSingleton = { system?: unknown; max_cap?: unknown } | null;

/** The three things on a purchase that the formula below reads. */
export type FriendCashbackSource = {
  sourceRawPayout: number;
  /**
   * The cap configured for the purchase, chosen exactly as the wallet chooses
   * it — `conversionConfiguredMaxCap`: a manual click's snapshot, a partner
   * shop's LIVE `offer.max_cap` (#2847). Passing only `catalog_max_cap` here
   * left every partner purchase on the global safety limit, so the inviter was
   * paid a share of money the friend never received.
   */
  sourceMaxCap?: number | null;
  sourceDatetimeConversion?: Date | string | number | null;
  /** #3106 — purchase-time fee % when the ingest stamp wrote it. */
  termsFeePercent?: number | null;
  /** #3106 — purchase-time Max cap when stamped (omit = fee-only). */
  termsMaxCap?: number | null;
};

/**
 * The formula on its own, with the fee settings already in hand.
 *
 * Split out from the lookup so that anything counting a batch of purchases can
 * read the fee singleton ONCE and still get a figure identical to the one the
 * payment engine works out per purchase. A second copy of this arithmetic is
 * the specific thing the note above forbids.
 */
export function friendNetCashbackFrom(
  fee: FeeSingleton,
  input: FriendCashbackSource,
): number {
  const systemPercent = Number.isFinite(Number(fee?.system))
    ? Number(fee?.system)
    : 0;
  const feeMaxCap = Number.isFinite(Number(fee?.max_cap))
    ? Number(fee?.max_cap)
    : Number.POSITIVE_INFINITY;
  const configuredCap =
    typeof input.sourceMaxCap === 'number' ? input.sourceMaxCap : feeMaxCap;
  const liveMaxCap = effectiveMaxCap({
    datetimeConversion: input.sourceDatetimeConversion,
    cutoff: resolveMaxCapEnforceFrom(process.env.MAX_CAP_ENFORCE_FROM),
    offerMaxCap: configuredCap,
    feeMaxCap,
  });
  const { feeSystemPercent, maxCap } = resolveConversionNetTerms({
    liveFeeSystemPercent: systemPercent,
    liveMaxCap,
    termsFeePercent: input.termsFeePercent,
    termsMaxCap: input.termsMaxCap,
  });
  return cappedConversionNet(
    input.sourceRawPayout,
    feeSystemPercent,
    maxCap,
  );
}

async function resolveFriendNetCashback(
  feeRateModel: Pick<Model<FeeRate>, 'findOne'>,
  input: ReferralBonusHookInput,
): Promise<number> {
  // First, so a cap that fails closed costs no fee read.
  const sourceMaxCap = input.sourceMaxCap?.();
  return friendNetCashbackFrom(
    (await feeRateModel.findOne().lean()) as FeeSingleton,
    {
      sourceRawPayout: input.sourceRawPayout,
      sourceMaxCap,
      sourceDatetimeConversion: input.sourceDatetimeConversion,
      termsFeePercent: input.termsFeePercent,
      termsMaxCap: input.termsMaxCap,
    },
  );
}

/**
 * The referral rate in force right now, from whichever source owns it.
 *
 * Exported because the payout writer has to resolve the SAME number to pin it
 * to a purchase, and two copies of this expression is precisely the drift this
 * work exists to stop.
 */
export function liveReferralBonusPercent(deps: {
  feeRateModel: Parameters<typeof resolveReferralBonusPercent>[0];
  rewardSettings?: () => Promise<{ inviter_reward_percent: number }>;
}): () => Promise<number> {
  return async () =>
    deps.rewardSettings
      ? (await deps.rewardSettings()).inviter_reward_percent
      : resolveReferralBonusPercent(deps.feeRateModel);
}

export function buildReferralBonusHook(deps: {
  userModel: Pick<Model<User>, 'findById'>;
  feeRateModel: Pick<Model<FeeRate>, 'findOne'>;
  referralPayoutModel: Pick<
    Model<ReferralPayout>,
    'updateOne' | 'countDocuments'
  >;
  conversionModel: Pick<Model<Conversion>, 'updateOne'>;
  /*
   * The admin Referral programme settings: the rate, the per-payout ceiling
   * and how many of a friend's conversions pay.
   *
   * Optional, so a composition without it keeps exactly what shipped — the fee
   * singleton's rate, no ceiling, ten conversions. That is what makes this
   * deployable before anybody opens the page.
   */
  rewardSettings?: () => Promise<InviterRewardSettings>;
  notify?: ReferralBonusNotifyHook;
  onAttributed?: ReferralBonusAnalyticsHook;
}): (input: ReferralBonusHookInput) => Promise<ReferralBonusResult> {
  return async (input: ReferralBonusHookInput) => {
    /*
     * Emergency pause only (#3101). The admin enable switch decides NEW
     * sign-up stamps, not live payouts — friends stamped eligible keep
     * earning when the switch is later turned off. The pause is the "pay
     * later" brake: it defers without settling.
     */
    const paused =
      (await deps.rewardSettings?.())?.referral_bonus_paused === true;
    if (paused) return { status: 'disabled' };

    /*
     * Confirmed = partner paid (#3101 ↔ #3107). Not confirmed yet stays
     * owed and is retried; never settled as a final no.
     */
    if (!isReferralBonusSourceConfirmed(input.sourceConversionStatus)) {
      return { status: 'awaiting_confirmed' };
    }

    /*
     * ONE read of the friend: inviter, join date, and eligibility stamp.
     * Stamp absent/false settles as ineligible — case 2 never pays, even if
     * the live switch is later turned on.
     */
    const referee = await resolveReferee(deps.userModel, input.refereeUserId);
    // Unreferred friends settle as no_referrer before the eligibility stamp is
    // judged — a stamp alone never invents an inviter.
    if (!referee.referrerId) {
      return { status: 'no_referrer' };
    }
    if (!referee.bonusEligible) {
      return { status: 'ineligible' };
    }

    const sourceNetCashback = await resolveFriendNetCashback(
      deps.feeRateModel,
      input,
    );

    const result = await awardReferralBonusForConversion(
      {
        ...input,
        sourceNetCashback,
        friendJoinedAt: input.friendJoinedAt ?? referee.joinedAt ?? null,
      },
      {
        enabled: true,
        referrerLookup: async () => referee.referrerId,
        feeRatePercentProvider: async () => {
          // A pinned rate wins over every live source: it is the rate this
          // purchase was earned at, and that is what is owed.
          if (Number.isFinite(input.percentOverride)) {
            return Number(input.percentOverride);
          }
          return liveReferralBonusPercent(deps)();
        },
        maxCapProvider: deps.rewardSettings
          ? async () => (await deps.rewardSettings!()).inviter_max_cap
          : undefined,
        maxConversionsProvider: deps.rewardSettings
          ? async () => (await deps.rewardSettings!()).inviter_max_conversions
          : undefined,
        // The launch line. Absent settings means no line, which pays — the
        // behaviour that shipped before the programme had a start date.
        programmeStartedAt: deps.rewardSettings
          ? async () => (await deps.rewardSettings!()).inviter_bonus_started_at
          : undefined,
        bonusPeriodProvider: deps.rewardSettings
          ? async () => {
              const settings = await deps.rewardSettings!();
              return {
                startsAt: settings.bonus_period_starts_at,
                endsAt: settings.bonus_period_ends_at,
                // The campaign's own numbers travel with its dates, because
                // they are the settings that run while it is open.
                maxConversions: settings.bonus_period_max_conversions,
                maxCap: settings.bonus_period_max_cap,
              };
            }
          : undefined,
        // Excludes the conversion being paid right now, so its own retry is not
        // mistaken for one conversion too many.
        paidBonusCountForReferee: (refereeId, excludeConversionId) =>
          deps.referralPayoutModel.countDocuments({
            referee_id: new Types.ObjectId(refereeId),
            source_conversion_id: { $ne: excludeConversionId },
          }),
        creditReferrerCash: (credit) =>
          creditReferrerCash(deps.conversionModel, credit),
        referralPayoutModel: deps.referralPayoutModel,
      },
    );

    // Swallowed on failure: the bonus is already credited and audited, so mail
    // must not turn a successful payout into a retried one.
    if (deps.notify && result.status === 'paid') {
      try {
        await deps.notify({
          userId: result.referrerId,
          amount: result.bonus,
          // The friend's conversion currency, which is what the bonus was
          // credited in — the payout is a share of their cashback.
          currency: input.sourceCurrency,
          idempotencyKey: result.idempotency_key,
        });
      } catch {
        // Intentionally silent — see above.
      }
    }

    // Analytics only on a fresh audit insert — idempotent replay must not
    // double-fire PostHog (unlike notify, which has its own occurrence fence).
    if (deps.onAttributed && result.status === 'paid' && result.fresh) {
      try {
        await deps.onAttributed({
          referrerId: result.referrerId,
          bonus: result.bonus,
          currency: input.sourceCurrency,
          idempotencyKey: result.idempotency_key,
        });
      } catch {
        // Intentionally silent — analytics must not fail a paid bonus.
      }
    }

    return result;
  };
}
