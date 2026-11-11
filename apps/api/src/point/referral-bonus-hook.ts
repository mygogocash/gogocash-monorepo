import mongoose, { Model, Types } from 'mongoose';
import type { User } from 'src/user/schemas/user.schema';
import {
  readMergedPointer,
  resolveMergedUserId,
  storedObjectId,
  type MergeLinkRow,
} from 'src/user/merged-account';
import type { FeeRate } from 'src/withdraw/schemas/feeRate.schema';
import type { ReferralPayout } from './schemas/referral-payout.schema';
import { REFERRAL_BONUS_DEFAULT_PERCENT } from './referral-bonus';
import { REFERRAL_BONUS_PARTNER_PAID_FROM } from './referral-bonus-state';
import { legacySyntheticConversionId } from 'src/tasks/legacy-reward-identity';
import { REFERRAL_BONUS_OFFER_NAME } from 'src/withdraw/synthetic-payout-conversion';
import type { Conversion } from 'src/withdraw/schemas/conversion.schema';
import type { InviterRewardSettings } from './referral-reward-settings';
import {
  cappedConversionNet,
  effectiveMaxCap,
  purchaseTermsNet,
  resolveMaxCapEnforceFrom,
  storedPurchaseTerms,
  storedTermsCapIsOff,
  type PurchaseTermsFields,
} from 'src/withdraw/withdraw-conversion-cap';
import { lockedCashbackOf } from 'src/withdraw/cashback-lock';
import {
  awardReferralBonusForConversion,
  type ReferralBonusInput,
  type ReferralBonusResult,
  type ReferrerCashCredit,
} from './referral-bonus-writer';
import { readStoredDate } from './referral-bonus-launch';
import {
  payoutRecordsDbOfModel,
  recordPayoutAfterWrite,
} from 'src/withdraw/payout-record-dual-write';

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
 *
 * The same read carries the friend's sign-up bonus stamp (#3101), the admin
 * Referral bonus switch as it stood the day they created their account. Only
 * the two booleans are answers; anything else, most of all a missing stamp on
 * an account created before stamps existed, is `null`: unknown, not "off".
 *
 * #4336 slice C: the referrer follows the merge pointer (AC 10). An inviter
 * merged into another account is paid as that account, never as the closed
 * one, and a kept account invited by its own closed account names ITSELF as
 * its referrer, so the writer's `self_referral` refusal stops a bonus on the
 * member's own purchases. A link that cannot be followed throws: the purchase
 * stays "inviter bonus owed" and the nightly sweep retries it.
 *
 * Review round 1 money M3: the friend is the account whose tag or click made
 * the order (the caller passes `referralFriendOf(row, owner)`), so a purchase
 * made on a closed account pays that account's inviter as with no merge. The
 * same read carries the friend's own merge pointer: `refereeKeptId` is the
 * kept account the friend was merged into (the friend's id when never
 * merged), so an inviter that is the friend's own kept account is a
 * self-referral too.
 */
export async function resolveReferee(
  userModel: Pick<Model<User>, 'findById'>,
  refereeUserId: string,
): Promise<{
  referrerId: string | null;
  joinedAt: Date | null;
  bonusStamp: boolean | null;
  refereeKeptId: string;
}> {
  const row = (await userModel
    .findById(
      new Types.ObjectId(refereeUserId),
      'referred_by createdAt referral_bonus_eligible merged_into_user_id',
    )
    .lean()) as {
    referred_by?: unknown;
    createdAt?: unknown;
    referral_bonus_eligible?: unknown;
    merged_into_user_id?: unknown;
  } | null;
  const referrer = row?.referred_by;
  const trimmed = typeof referrer === 'string' ? referrer.trim() : '';
  const stamp = row?.referral_bonus_eligible;
  return {
    referrerId: trimmed
      ? await forwardMergedReferrer(userModel, trimmed)
      : null,
    joinedAt: readStoredDate(row?.createdAt),
    bonusStamp: typeof stamp === 'boolean' ? stamp : null,
    refereeKeptId:
      readMergedPointer(row?.merged_into_user_id).state === 'none'
        ? refereeUserId
        : await forwardMergedReferrer(userModel, refereeUserId),
  };
}

/**
 * #4336 slice C: the account a stored referrer id ends on after merges. A
 * value that is not an id is returned as it is (there is no pointer to
 * follow, and the writer's own checks apply); so is an id with no account.
 */
async function forwardMergedReferrer(
  userModel: Pick<Model<User>, 'findById'>,
  referrerId: string,
): Promise<string> {
  if (!storedObjectId(referrerId)) return referrerId;
  const kept = await resolveMergedUserId(
    referrerId,
    async (id) =>
      (await userModel
        .findById(id, '_id merged_into_user_id')
        .lean()) as MergeLinkRow | null,
  );
  return kept.toHexString() === referrerId.toLowerCase()
    ? referrerId
    : kept.toHexString();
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
 * #3484 S2a: the partner-paid cut-over, a fixed instant: 28 Oct 2026 00:00 in
 * Asia/Bangkok. A bonus minted at or after it is written `pending` and waits
 * until the friend's order is partner-paid (`referral-bonus-settle.ts`). A bonus
 * minted earlier keeps the approved status it was minted with. The instant itself
 * lives in `referral-bonus-state.ts`, beside the state rule that reads it (L1).
 */

/** The status a bonus is minted with, decided by its mint time alone. */
function referralBonusMintStatus(mintedAt: Date): 'pending' | 'approved' {
  return mintedAt.getTime() >= REFERRAL_BONUS_PARTNER_PAID_FROM.getTime()
    ? 'pending'
    : 'approved';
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
  mintedAt: Date,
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
        conversion_status: referralBonusMintStatus(mintedAt),
        datetime_conversion: mintedAt,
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
  // #3114 S2b: the bonus's payout record, found by its payout key; never throws.
  await recordPayoutAfterWrite(payoutRecordsDbOfModel(conversionModel), {
    origin: 'conversions',
    match: { referral_bonus_payout_key: credit.idempotencyKey },
  });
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
 * `awardReconciledPurchaseConversion`. The emergency hold and the friend's
 * sign-up stamp are both read per invocation, so neither needs a redeploy.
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
   * over UNRESOLVED and asked for only once the emergency hold is off and the
   * friend qualified at sign-up. Choosing a partner shop's cap needs the
   * batch's offers read, and when that read failed the choice throws
   * (`OfferMaxCapIndexMissingError`) to fail closed. Resolved up front, that
   * throw fired while payouts were held too, and "not now" was recorded as a
   * failure that spent one of the purchase's retry attempts.
   */
  sourceMaxCap?: () => number | null;
  sourceDatetimeConversion?: Date | string | number | null;
  /** The purchase row's `createdAt`; see FriendCashbackSource. */
  sourceFirstStoredAt?: Date | string | number | null;
  /** The purchase's saved brand terms (#3106); see FriendCashbackSource. */
  sourcePurchaseTerms?: PurchaseTermsFields | null;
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

/** The things on a purchase that the formula below reads. */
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
  /**
   * The purchase row's `createdAt`. The wallet judges an undated row by it
   * (SEC-9), so the inviter's share must too.
   */
  sourceFirstStoredAt?: Date | string | number | null;
  /**
   * #3106 — the purchase row's saved brand terms (`terms_fee_percent`,
   * `terms_max_cap`). When present the wallet pays the purchase on them, cut
   * to 2 decimals, so the inviter's share is a share of that same figure.
   * Absent on a purchase stored before #3106: the live terms apply, as before.
   */
  sourcePurchaseTerms?: PurchaseTermsFields | null;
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
  // #3106: a purchase locked at Confirmed pays the locked cashback, so the
  // inviter's share is a share of that same figure.
  const locked = lockedCashbackOf(input.sourcePurchaseTerms);
  if (locked !== null) return locked;
  const feeMaxCap = Number.isFinite(Number(fee?.max_cap))
    ? Number(fee?.max_cap)
    : Number.POSITIVE_INFINITY;
  const terms = storedPurchaseTerms(input.sourcePurchaseTerms, feeMaxCap);
  if (terms) return purchaseTermsNet(input.sourceRawPayout, terms);
  const systemPercent = Number.isFinite(Number(fee?.system))
    ? Number(fee?.system)
    : 0;
  const configuredCap =
    typeof input.sourceMaxCap === 'number' ? input.sourceMaxCap : feeMaxCap;
  const maxCap = effectiveMaxCap({
    datetimeConversion: input.sourceDatetimeConversion,
    firstStoredAt: input.sourceFirstStoredAt,
    cutoff: resolveMaxCapEnforceFrom(process.env.MAX_CAP_ENFORCE_FROM),
    offerMaxCap: configuredCap,
    feeMaxCap,
  });
  return cappedConversionNet(input.sourceRawPayout, systemPercent, maxCap);
}

async function resolveFriendNetCashback(
  feeRateModel: Pick<Model<FeeRate>, 'findOne'>,
  input: ReferralBonusHookInput,
): Promise<number> {
  // #3106: a purchase paid on its saved terms needs neither the live cap nor
  // the live fee, and must not read them. The one exception is a saved cap that
  // is Off (#2837 / D1): it pays the live global limit, so the fee is read.
  const terms = input.sourcePurchaseTerms;
  if (storedPurchaseTerms(terms, Number.POSITIVE_INFINITY)) {
    const fee = storedTermsCapIsOff(terms)
      ? ((await feeRateModel.findOne().lean()) as FeeSingleton)
      : null;
    return friendNetCashbackFrom(fee, {
      sourceRawPayout: input.sourceRawPayout,
      sourcePurchaseTerms: terms,
    });
  }
  // First, so a cap that fails closed costs no fee read.
  const sourceMaxCap = input.sourceMaxCap?.();
  return friendNetCashbackFrom(
    (await feeRateModel.findOne().lean()) as FeeSingleton,
    {
      sourceRawPayout: input.sourceRawPayout,
      sourceMaxCap,
      sourceDatetimeConversion: input.sourceDatetimeConversion,
      sourceFirstStoredAt: input.sourceFirstStoredAt,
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
     * The mint time of this attempt. One clock read decides both the status the
     * row is written with and whether the inviter is told at mint (#3484 S2a).
     */
    const mintedAt = new Date();

    /*
     * The emergency hold, the "pay later" button (#2598, kept by #3101). The
     * only stored setting that stops a payout for a friend who qualified at
     * sign-up, and it stops it without settling: 'disabled' keeps the
     * purchase owed, so it is paid on the first pass after the hold is
     * released.
     *
     * Answered before anything about the purchase is worked out — its cap in
     * particular, which can throw to fail closed when the batch's offers read
     * failed. 'disabled' keeps the purchase owed without spending a retry
     * attempt; a throw here would spend one while nobody could be paid.
     */
    if ((await deps.rewardSettings?.())?.referral_bonus_paused === true) {
      return { status: 'disabled' };
    }

    /*
     * ONE read of the friend, for three questions: who invited them, when
     * they joined, and whether they qualified their inviter for a bonus on the
     * day they signed up. A special bonus period prices the cohort it
     * recruited, so the joining date has to travel with the purchase.
     */
    const referee = await resolveReferee(deps.userModel, input.refereeUserId);

    /*
     * WHO EARNS IS DECIDED AT SIGN-UP (#3101). The admin Referral bonus switch
     * is copied onto each new account, and this is the only place a payout
     * reads it — the live switch and the retired `REFERRAL_BONUS_ENABLED`
     * variable are never consulted. A friend who signed up while the bonus
     * was on keeps earning their inviter a bonus after it is turned off; one
     * who signed up while it was off never does, even after it is turned on.
     *
     * Three answers, and only two of them settle:
     *  - nobody invited this friend: `no_referrer`, settled;
     *  - stamped `false`: `ineligible`, settled — a recorded decision that no
     *    retry can change;
     *  - NO stamp (an account created before stamps existed, or one whose
     *    switch read failed): `awaiting_stamp`, which waits exactly as a held
     *    purchase does — owed, no attempt spent, retried each pass. Unknown is
     *    not "off": writing it off here would let a routine deploy destroy
     *    bonuses owed under case 1. The backfill stamps those accounts, and
     *    the first pass after that pays or settles the purchase.
     * All three are answered before the purchase's cap and fee are worked
     * out, so a cap that would fail closed cannot spend a retry attempt on a
     * friend who cannot be paid tonight.
     */
    if (!referee.referrerId) return { status: 'no_referrer' };
    if (referee.bonusStamp === false) return { status: 'ineligible' };
    if (referee.bonusStamp !== true) return { status: 'awaiting_stamp' };

    const sourceNetCashback = await resolveFriendNetCashback(
      deps.feeRateModel,
      input,
    );

    const result = await awardReferralBonusForConversion(
      {
        ...input,
        // #4336 review round 1 money M3: the friend's kept account and the
        // order's current owner are the friend too.
        refereeSameAs: [...(input.refereeSameAs ?? []), referee.refereeKeptId],
        sourceNetCashback,
        friendJoinedAt: input.friendJoinedAt ?? referee.joinedAt ?? null,
      },
      {
        // Both gates above have already passed; the writer keeps its own
        // `enabled` check for callers that compose it directly.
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
            source_conversion_id: mongoose.trusted({
              $ne: excludeConversionId,
            }),
            // A voided payout frees its slot in the friend's ten (#3484 S2a).
            voided_at: null,
          }),
        creditReferrerCash: (credit) =>
          creditReferrerCash(deps.conversionModel, credit, mintedAt),
        referralPayoutModel: deps.referralPayoutModel,
      },
    );

    // Swallowed on failure: the bonus is already credited and audited, so mail
    // must not turn a successful payout into a retried one.
    // A bonus minted pending is announced when it is promoted, not here (#3484 S2a).
    if (
      deps.notify &&
      result.status === 'paid' &&
      referralBonusMintStatus(mintedAt) === 'approved'
    ) {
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
    // A bonus minted pending is attributed at promotion instead, so the event
    // never counts a bonus that is not yet withdrawable (#3484 S2a).
    if (
      deps.onAttributed &&
      result.status === 'paid' &&
      result.fresh &&
      referralBonusMintStatus(mintedAt) === 'approved'
    ) {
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
