import { randomUUID } from 'node:crypto';

import mongoose, { type Connection, Types } from 'mongoose';

import { User, UserSchema } from 'src/user/schemas/user.schema';
import { buildWithdrawableUserConversionsFilter } from 'src/withdraw/conversion-user-id.util';
import {
  memberConversionStatusWord,
  memberHoldFactsProjection,
  memberPaidOnlyFactsProjection,
} from 'src/withdraw/member-conversion-status';
import {
  Conversion,
  ConversionSchema,
  REFERRAL_BONUS_PAYOUT_INDEX_NAME,
} from 'src/withdraw/schemas/conversion.schema';
import { FeeRate, FeeRateSchema } from 'src/withdraw/schemas/feeRate.schema';
import { migrateMoneyCollectionIndexes } from 'src/withdraw/schemas/money-collection-index.migration';
import { REFERRAL_BONUS_OFFER_NAME } from 'src/withdraw/synthetic-payout-conversion';

import { buildReferralBonusHook } from './referral-bonus-hook';
import { settleReferralBonuses } from './referral-bonus-settle';
import { REFERRAL_BONUS_PARTNER_PAID_FROM } from './referral-bonus-state';
import { resolveInviterRewardSettings } from './referral-reward-settings';
import {
  ReferralPayout,
  ReferralPayoutSchema,
} from './schemas/referral-payout.schema';

const mongoTestUri = process.env.MONGO_TEST_URI;
const describeWithMongo = mongoTestUri ? describe : describe.skip;

const INVITER = new Types.ObjectId();
const FRIEND = new Types.ObjectId();
/** When Involve paid the friend's order, as ingest records it (#4192). */
const PARTNER_PAID_AT = new Date('2026-11-05T02:00:00.000Z');
/** The settle step's own clock, for the stamps it writes. */
const SETTLED_AT = new Date('2026-11-06T00:00:05.000Z');
const SETTLED_LATER = new Date('2026-11-07T00:00:05.000Z');
/**
 * A #3107 paid-only cut-over set before any bonus here is minted, so only the
 * "money GoGoCash minted" clause can make a promoted bonus withdrawable.
 */
const PAID_ONLY_FROM = new Date('2026-10-30T17:00:00.000Z');

const friendKey = (conversionId: number, network = 'involve') =>
  `legacy:purchase:conversion:${network}:default:${conversionId}`;
const bonusKey = (conversionId: number, network = 'involve') =>
  `referral:bonus:v1:source:${friendKey(conversionId, network)}`;

type Row = Record<string, unknown>;

/**
 * Lets two racing runs both reach their first write before either makes it, so
 * each reads the pending bonuses before the other settles one. It gives up
 * after `ms`, kept well inside jest's 5 s test timeout, so a run that never
 * writes cannot hold the other until the test fails.
 */
function rendezvous(parties: number, ms: number): () => Promise<void> {
  let arrived = 0;
  let release!: () => void;
  const all = new Promise<void>((resolve) => (release = resolve));
  return async () => {
    arrived += 1;
    if (arrived >= parties) release();
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([
      all,
      new Promise((resolve) => {
        timer = setTimeout(resolve, ms);
      }),
    ]);
    clearTimeout(timer);
  };
}

function modelsOn(connection: Connection) {
  return {
    conversions: connection.model(Conversion.name, ConversionSchema),
    payouts: connection.model(ReferralPayout.name, ReferralPayoutSchema),
    users: connection.model(User.name, UserSchema),
    feeRates: connection.model(FeeRate.name, FeeRateSchema),
  };
}

/**
 * #3484 acceptance against a real MongoDB. A referral bonus minted by the
 * nightly payout's own hook waits `pending` until the friend's order is
 * partner-paid, and the settle step then promotes or voids it. The unit spec
 * drives the same step through an in-memory fake of the operators it uses.
 * This spec checks what only a server can: that the strict schemas keep every
 * field the step writes, the projections and the `$type` and
 * null-matches-missing filters it reads through, the keyset page tie-break, the
 * compare-and-set two overlapping runs race on, the friend-ten count after a
 * void, the payout guard index, and the withdraw and wallet predicates a
 * member's money is read through.
 *
 * Runs only with MONGO_TEST_URI set, like the other `*.mongo.integration.spec.ts`
 * files. CI does not set it.
 */
describeWithMongo('referral bonus settle real-Mongo acceptance (#3484)', () => {
  let connection: Connection;
  let models: ReturnType<typeof modelsOn>;
  const notify = jest.fn().mockResolvedValue(undefined);
  const analytics = jest.fn().mockResolvedValue(undefined);

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(mongoTestUri as string, {
        dbName: `gogocash_referral_settle_${randomUUID().replaceAll('-', '')}`,
      })
      .asPromise();
    models = modelsOn(connection);
    // Each model's own declared indexes first (the payout rows' unique key, the
    // users' unique Firebase id), then the payout guard on conversions, built by
    // the migration that built it on production (#4324).
    await models.conversions.init();
    await models.payouts.init();
    await models.users.init();
    await models.feeRates.init();
    await migrateMoneyCollectionIndexes(connection.db as never, {
      apply: true,
    });
  }, 30_000);

  afterAll(async () => {
    if (!connection) return;
    await connection.dropDatabase();
    await connection.close();
  });

  beforeEach(async () => {
    notify.mockClear();
    analytics.mockClear();
    await models.conversions.deleteMany({});
    await models.payouts.deleteMany({});
    await models.users.deleteMany({});
    await models.users.collection.insertMany([
      {
        _id: INVITER,
        id_firebase: `inviter-${INVITER.toString()}`,
        createdAt: new Date('2026-09-01T00:00:00.000Z'),
      },
      {
        _id: FRIEND,
        id_firebase: `friend-${FRIEND.toString()}`,
        referred_by: INVITER.toString(),
        referral_bonus_eligible: true,
        createdAt: new Date('2026-10-01T00:00:00.000Z'),
      },
    ]);
  });

  /**
   * The friend's purchase as ingest and the nightly payout leave it: approved,
   * not yet paid. Involve, unless `network` names another partner.
   */
  async function seedFriendOrder(
    conversionId: number,
    network = 'involve',
  ): Promise<void> {
    await models.conversions.collection.insertOne({
      conversion_id: conversionId,
      source: network,
      user_id: FRIEND,
      aff_sub1: `user_id:${FRIEND.toString()}`,
      offer_name: 'Partner shop',
      conversion_status: 'approved',
      partner_status: 'approved',
      payout: 100,
      currency: 'THB',
      datetime_conversion: new Date('2026-10-20T03:00:00.000Z'),
      legacy_point_payout_key: friendKey(conversionId, network),
    });
  }

  /** The partner's next word on the friend's order, as ingest records it (#4192). */
  async function partnerSays(
    conversionId: number,
    word: 'paid' | 'rejected',
  ): Promise<void> {
    await models.conversions.collection.updateOne(
      {
        conversion_id: conversionId,
        legacy_point_payout_key: friendKey(conversionId),
      },
      {
        $set:
          word === 'paid'
            ? { partner_status: 'paid', partner_paid_at: PARTNER_PAID_AT }
            : { partner_status: 'rejected', conversion_status: 'rejected' },
      },
    );
  }

  /**
   * The inviter's bonus for one friend purchase, minted by the nightly payout's
   * own hook. `maxConversions` narrows the friend's ten, so a freed slot shows.
   */
  function mintBonus(
    conversionId: number,
    maxConversions?: number,
    network = 'involve',
  ) {
    const hook = buildReferralBonusHook({
      userModel: models.users as never,
      feeRateModel: models.feeRates as never,
      referralPayoutModel: models.payouts as never,
      conversionModel: models.conversions as never,
      rewardSettings: async () =>
        resolveInviterRewardSettings(
          maxConversions === undefined
            ? {}
            : { inviter_max_conversions: maxConversions },
        ),
      notify,
      onAttributed: analytics,
    });
    return hook({
      refereeUserId: FRIEND.toString(),
      sourceRawPayout: 100,
      sourceCurrency: 'THB',
      sourceConversionId: conversionId,
      sourcePayoutKey: friendKey(conversionId, network),
      sourceApprovedAt: new Date('2026-10-30T03:00:00.000Z'),
      sourceDatetimeConversion: new Date('2026-10-20T03:00:00.000Z'),
    });
  }

  function settle(
    mode: 'dry-run' | 'apply',
    now: Date = SETTLED_AT,
    batchSize?: number,
  ) {
    return settleReferralBonuses(
      {
        conversionModel: models.conversions as never,
        referralPayoutModel: models.payouts as never,
        notify,
        analytics,
      },
      { mode, now, batchSize },
    );
  }

  async function bonusRow(
    conversionId: number,
    network = 'involve',
  ): Promise<Row | null> {
    return (await models.conversions
      .findOne({ referral_bonus_payout_key: bonusKey(conversionId, network) })
      .lean()) as unknown as Row | null;
  }

  async function payoutRow(conversionId: number): Promise<Row | null> {
    return (await models.payouts
      .findOne({ idempotency_key: bonusKey(conversionId) })
      .lean()) as unknown as Row | null;
  }

  /**
   * The inviter's rows the withdraw gate counts, through `checkWithdraw`'s own
   * predicate. The held-order exclusion (#3108 item 4) is left off: a bonus row
   * carries none of the hold facts it reads.
   */
  async function withdrawableIds(paidOnlyFrom: Date | null): Promise<string[]> {
    const rows = (await models.conversions
      .find(
        buildWithdrawableUserConversionsFilter(
          INVITER,
          paidOnlyFrom,
          false,
        ) as never,
        { _id: 1 },
      )
      .lean()) as unknown as Row[];
    return rows.map((row) => String(row._id)).sort();
  }

  /** The member wallet's word for a bonus, read the way the wallet list reads it (#3107 D3). */
  async function walletWord(
    conversionId: number,
    paidOnlyFrom: Date | null,
  ): Promise<unknown> {
    const [row] = await models.conversions.aggregate<Row>([
      { $match: { referral_bonus_payout_key: bonusKey(conversionId) } },
      {
        $project: {
          conversion_status: 1,
          member_hold: memberHoldFactsProjection(),
          member_paid_only: memberPaidOnlyFactsProjection(),
        },
      },
    ]);
    return memberConversionStatusWord(
      row,
      row.member_hold as Row,
      row.member_paid_only as Row,
      paidOnlyFrom,
      false,
    );
  }

  /**
   * The conversions model as one of two racing runs sees it: the settle step's
   * reads, its payout-record database, and writes whose first one waits at
   * `gate`.
   */
  function racingConversions(gate: () => Promise<void>) {
    const conversions = models.conversions;
    let waited = false;
    return {
      db: conversions.db,
      find: conversions.find.bind(conversions),
      updateOne: async (...args: unknown[]) => {
        if (!waited) {
          waited = true;
          await gate();
        }
        return (conversions.updateOne as (...a: unknown[]) => unknown).apply(
          conversions,
          args,
        );
      },
    };
  }

  /** Every conversion and payout row, for a write-nothing check. */
  async function snapshot() {
    return {
      conversions: await models.conversions.find({}).sort({ _id: 1 }).lean(),
      payouts: await models.payouts.find({}).sort({ _id: 1 }).lean(),
    };
  }

  it('approved but not partner-paid: the bonus waits pending, is not withdrawable, and nobody is told', async () => {
    await seedFriendOrder(9001);
    await expect(mintBonus(9001)).resolves.toMatchObject({
      status: 'paid',
      bonus: 15,
      fresh: true,
    });

    const minted = await bonusRow(9001);
    // The hook reads its own clock, and every mint after the 28 Oct 2026 cut-over is pending.
    expect(
      (minted.datetime_conversion as Date).getTime(),
    ).toBeGreaterThanOrEqual(REFERRAL_BONUS_PARTNER_PAID_FROM.getTime());
    expect(minted).toMatchObject({
      conversion_status: 'pending',
      offer_name: REFERRAL_BONUS_OFFER_NAME,
      payout: 15,
      currency: 'THB',
      referral_bonus_source_conversion_id: 9001,
    });
    expect(String(minted?.user_id)).toBe(INVITER.toString());

    // Two nights pass, and the partner has still not paid.
    await expect(settle('apply')).resolves.toMatchObject({
      scanned: 1,
      waiting: 1,
      promoted: 0,
      voided: 0,
      unmatched: 0,
      failed: 0,
    });
    await expect(settle('apply', SETTLED_LATER)).resolves.toMatchObject({
      scanned: 1,
      waiting: 1,
      promoted: 0,
      voided: 0,
    });

    expect(await bonusRow(9001)).toMatchObject({
      conversion_status: 'pending',
    });
    const payout = await payoutRow(9001);
    expect(payout).not.toBeNull();
    expect(payout?.paid_at ?? null).toBeNull();
    expect(payout?.voided_at ?? null).toBeNull();
    expect(await withdrawableIds(null)).toEqual([]);
    expect(await withdrawableIds(PAID_ONLY_FROM)).toEqual([]);
    expect(await walletWord(9001, null)).toBe('pending');
    expect(notify).not.toHaveBeenCalled();
    expect(analytics).not.toHaveBeenCalled();
  });

  it('partner-paid: the next run promotes the bonus once, and it is withdrawable and Confirmed, before and after a paid-only cut-over', async () => {
    await seedFriendOrder(9002);
    await mintBonus(9002);
    await expect(settle('apply')).resolves.toMatchObject({
      waiting: 1,
      promoted: 0,
    });

    await partnerSays(9002, 'paid');
    await expect(settle('apply', SETTLED_LATER)).resolves.toMatchObject({
      scanned: 1,
      promoted: 1,
      voided: 0,
      waiting: 0,
      lost: 0,
      failed: 0,
    });

    const bonus = await bonusRow(9002);
    expect(bonus).toMatchObject({
      conversion_status: 'approved',
      referral_bonus_settled_at: SETTLED_LATER,
    });
    expect((await payoutRow(9002))?.paid_at).toEqual(SETTLED_LATER);
    // Minted after the cut-over below, so "approved before it" cannot carry it.
    expect(
      (bonus.datetime_conversion as Date).getTime(),
    ).toBeGreaterThanOrEqual(PAID_ONLY_FROM.getTime());
    // A bonus is money GoGoCash minted, so no partner pays it, and the #3107
    // cut-over leaves it withdrawable.
    expect(await withdrawableIds(null)).toEqual([String(bonus?._id)]);
    expect(await withdrawableIds(PAID_ONLY_FROM)).toEqual([String(bonus?._id)]);
    expect(await walletWord(9002, null)).toBe('approved');
    expect(await walletWord(9002, PAID_ONLY_FROM)).toBe('approved');
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith({
      userId: INVITER.toString(),
      amount: 15,
      currency: 'THB',
      idempotencyKey: bonusKey(9002),
    });
    expect(analytics).toHaveBeenCalledTimes(1);

    // Nothing is left pending, so a later run changes nothing and tells nobody again.
    await expect(
      settle('apply', new Date('2026-11-08T00:00:05.000Z')),
    ).resolves.toMatchObject({ scanned: 0, promoted: 0 });
    expect(await bonusRow(9002)).toMatchObject({
      referral_bonus_settled_at: SETTLED_LATER,
    });
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it('rejected: the bonus is voided, frees its slot in the friend ten, and never becomes withdrawable', async () => {
    await seedFriendOrder(9003);
    await seedFriendOrder(9004);
    // A limit of one makes the friend ten observable with two purchases.
    await expect(mintBonus(9003, 1)).resolves.toMatchObject({
      status: 'paid',
    });
    // While the first bonus is pending, it holds the friend's only slot.
    await expect(mintBonus(9004, 1)).resolves.toEqual({
      status: 'friend_limit_reached',
    });

    await partnerSays(9003, 'rejected');
    await expect(settle('apply')).resolves.toMatchObject({
      scanned: 1,
      voided: 1,
      promoted: 0,
      lost: 0,
      failed: 0,
    });

    expect(await bonusRow(9003)).toMatchObject({
      conversion_status: 'rejected',
      referral_bonus_void_reason: 'source_rejected',
      referral_bonus_slot_freed_at: SETTLED_AT,
    });
    expect((await payoutRow(9003))?.voided_at).toEqual(SETTLED_AT);
    expect(await withdrawableIds(null)).toEqual([]);
    expect(await withdrawableIds(PAID_ONLY_FROM)).toEqual([]);
    expect(await walletWord(9003, null)).toBe('rejected');
    expect(notify).not.toHaveBeenCalled();

    // The void freed the slot, so the friend's next purchase earns a bonus.
    await expect(mintBonus(9004, 1)).resolves.toMatchObject({
      status: 'paid',
    });
    expect(await bonusRow(9004)).toMatchObject({
      conversion_status: 'pending',
    });

    // A voided bonus is never read again: the next run sees only the new pending one.
    await expect(settle('apply', SETTLED_LATER)).resolves.toMatchObject({
      scanned: 1,
      waiting: 1,
      promoted: 0,
      voided: 0,
      repaired: 0,
    });
    expect(await bonusRow(9003)).toMatchObject({
      conversion_status: 'rejected',
      referral_bonus_slot_freed_at: SETTLED_AT,
    });
  });

  // #5862 R-L1: a take-back can be undone, so an open one holds the bonus;
  // the run after the restore pays it once, and a real rejection voids it.
  it('paid, then reversed before the run: the bonus is held, not voided or promoted, and paid once after the take-back is undone (#3107 D3-B, #5862 R-L1)', async () => {
    await seedFriendOrder(9005);
    await mintBonus(9005);
    await partnerSays(9005, 'paid');
    // A take-back after Confirmed keeps the order approved and opens a reversal line.
    await models.conversions.collection.updateOne(
      { conversion_id: 9005, legacy_point_payout_key: friendKey(9005) },
      {
        $set: {
          partner_reversal_open_at: new Date('2026-11-05T09:00:00.000Z'),
          partner_reversal_count: 1,
        },
      },
    );

    await expect(settle('apply')).resolves.toMatchObject({
      waiting: 1,
      voided: 0,
      promoted: 0,
    });
    expect(await bonusRow(9005)).toMatchObject({
      conversion_status: 'pending',
    });
    expect((await payoutRow(9005))?.voided_at ?? null).toBeNull();
    expect(await withdrawableIds(null)).toEqual([]);

    // The partner confirms the order again: the restore clears the marker.
    await models.conversions.collection.updateOne(
      { conversion_id: 9005, legacy_point_payout_key: friendKey(9005) },
      { $unset: { partner_reversal_open_at: '' } },
    );
    await expect(settle('apply', SETTLED_LATER)).resolves.toMatchObject({
      promoted: 1,
      voided: 0,
    });
    await expect(settle('apply', SETTLED_LATER)).resolves.toMatchObject({
      scanned: 0,
      promoted: 0,
    });
    const bonus = await bonusRow(9005);
    expect(bonus).toMatchObject({
      conversion_status: 'approved',
      referral_bonus_settled_at: SETTLED_LATER,
    });
    expect(await withdrawableIds(null)).toEqual([String(bonus?._id)]);
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it('paid, reversed and then rejected for good: held first, then voided and its slot freed (#5862 R-L1)', async () => {
    await seedFriendOrder(9008);
    await mintBonus(9008);
    await partnerSays(9008, 'paid');
    await models.conversions.collection.updateOne(
      { conversion_id: 9008, legacy_point_payout_key: friendKey(9008) },
      {
        $set: {
          partner_reversal_open_at: new Date('2026-11-05T09:00:00.000Z'),
          partner_reversal_count: 1,
        },
      },
    );
    await expect(settle('apply')).resolves.toMatchObject({
      waiting: 1,
      voided: 0,
    });

    await partnerSays(9008, 'rejected');
    await expect(settle('apply', SETTLED_LATER)).resolves.toMatchObject({
      voided: 1,
      promoted: 0,
    });
    expect(await bonusRow(9008)).toMatchObject({
      conversion_status: 'rejected',
      referral_bonus_void_reason: 'source_rejected',
    });
    expect((await payoutRow(9008))?.voided_at).toEqual(SETTLED_LATER);
    expect(await withdrawableIds(null)).toEqual([]);
    expect(notify).not.toHaveBeenCalled();
  });

  it('a dry run writes nothing, and two racing runs settle each bonus exactly once', async () => {
    await seedFriendOrder(9006);
    await seedFriendOrder(9007);
    await mintBonus(9006);
    await mintBonus(9007);
    await partnerSays(9006, 'paid');
    await partnerSays(9007, 'rejected');

    const before = await snapshot();
    await expect(settle('dry-run')).resolves.toMatchObject({
      scanned: 2,
      wouldPromote: 1,
      wouldVoid: 1,
      promoted: 0,
      voided: 0,
    });
    expect(await snapshot()).toEqual(before);
    expect(notify).not.toHaveBeenCalled();

    // Two runs on their own clocks, as two nights' runs would be. Each reads
    // both bonuses before either writes, so only the compare-and-set decides.
    const gate = rendezvous(2, 2_000);
    const runs = await Promise.all(
      [SETTLED_AT, SETTLED_LATER].map((now) =>
        settleReferralBonuses(
          {
            conversionModel: racingConversions(gate) as never,
            referralPayoutModel: models.payouts as never,
            notify,
            analytics,
          },
          { mode: 'apply', now },
        ),
      ),
    );
    expect(runs.map((run) => run.scanned)).toEqual([2, 2]);
    expect(runs.reduce((sum, run) => sum + run.promoted, 0)).toBe(1);
    expect(runs.reduce((sum, run) => sum + run.voided, 0)).toBe(1);
    expect(runs.reduce((sum, run) => sum + run.lost, 0)).toBe(2);
    expect(runs.reduce((sum, run) => sum + run.failed, 0)).toBe(0);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(analytics).toHaveBeenCalledTimes(1);
    expect(await bonusRow(9006)).toMatchObject({
      conversion_status: 'approved',
    });
    expect(await bonusRow(9007)).toMatchObject({
      conversion_status: 'rejected',
    });
    const voidedAt = (await payoutRow(9007)).voided_at as Date;
    expect([SETTLED_AT.getTime(), SETTLED_LATER.getTime()]).toContain(
      voidedAt.getTime(),
    );
  });

  it('reads each paid signal on its own: the stamp, the folded word and a legacy paid row promote, and a quarantined or non-Involve order keeps its bonus waiting', async () => {
    const paidStampOnly = 9301;
    const foldedWordOnly = 9302;
    const legacyPaid = 9303;
    const quarantined = 9304;
    const otherNetwork = 9305;
    for (const id of [paidStampOnly, foldedWordOnly, legacyPaid, quarantined]) {
      await seedFriendOrder(id);
      await mintBonus(id);
    }
    await seedFriendOrder(otherNetwork, 'accesstrade');
    await mintBonus(otherNetwork, undefined, 'accesstrade');
    const orderOf = (id: number, network = 'involve') => ({
      conversion_id: id,
      legacy_point_payout_key: friendKey(id, network),
    });
    // The partner's last word went back to approved out of order. The stamp is
    // the first paid read, and it never moves (partner-paid.ts).
    await models.conversions.collection.updateOne(orderOf(paidStampOnly), {
      $set: { partner_status: 'approved', partner_paid_at: PARTNER_PAID_AT },
    });
    // A legacy paid row after the fold: approved, the paid word kept, no stamp.
    await models.conversions.collection.updateOne(orderOf(foldedWordOnly), {
      $set: { partner_status: 'paid' },
    });
    // A legacy row the fold has not reached: still stored as paid.
    await models.conversions.collection.updateOne(orderOf(legacyPaid), {
      $set: { conversion_status: 'paid' },
      $unset: { partner_status: '' },
    });
    // Paid, but held by the reconciliation planner.
    await models.conversions.collection.updateOne(orderOf(quarantined), {
      $set: {
        partner_status: 'paid',
        partner_paid_at: PARTNER_PAID_AT,
        legacy_point_reconciliation_status: 'quarantined',
      },
    });
    // AccessTrade's own paid word never counts: only Involve paid does (decision D).
    await models.conversions.collection.updateOne(
      orderOf(otherNetwork, 'accesstrade'),
      { $set: { partner_status: 'paid' } },
    );

    await expect(settle('apply')).resolves.toMatchObject({
      scanned: 5,
      promoted: 3,
      waiting: 2,
      voided: 0,
      unmatched: 0,
      failed: 0,
    });
    for (const id of [paidStampOnly, foldedWordOnly, legacyPaid]) {
      expect(await bonusRow(id)).toMatchObject({
        conversion_status: 'approved',
      });
    }
    expect(await bonusRow(quarantined)).toMatchObject({
      conversion_status: 'pending',
    });
    expect(await bonusRow(otherNetwork, 'accesstrade')).toMatchObject({
      conversion_status: 'pending',
    });
  });

  it('walks every pending bonus once when a page boundary falls inside one timestamp', async () => {
    const ids = [9101, 9102, 9103, 9104, 9105];
    for (const id of ids) {
      await seedFriendOrder(id);
      await mintBonus(id);
      await partnerSays(id, 'paid');
    }
    // One instant for all five, so only the `_id` tie-break orders the pages.
    await models.conversions.collection.updateMany(
      { offer_name: REFERRAL_BONUS_OFFER_NAME },
      { $set: { datetime_conversion: new Date('2026-11-01T00:00:00.000Z') } },
    );

    // A dry run leaves every bonus pending, so only the cursor keeps a page from
    // reading rows an earlier page read.
    await expect(settle('dry-run', SETTLED_AT, 2)).resolves.toMatchObject({
      scanned: 5,
      wouldPromote: 5,
      capped: false,
    });
    await expect(settle('apply', SETTLED_AT, 2)).resolves.toMatchObject({
      scanned: 5,
      promoted: 5,
      lost: 0,
      failed: 0,
      capped: false,
    });
    expect(notify).toHaveBeenCalledTimes(5);
    expect(
      new Set(notify.mock.calls.map(([input]) => input.idempotencyKey)),
    ).toEqual(new Set(ids.map((id) => bonusKey(id))));
    expect(
      await models.conversions.countDocuments({
        offer_name: REFERRAL_BONUS_OFFER_NAME,
        conversion_status: 'pending',
      }),
    ).toBe(0);
  });

  it('the payout guard refuses a second bonus row for one payout key, and a replayed mint adds none', async () => {
    const guard = (await models.conversions.collection.indexes()).find(
      (index) => index.name === REFERRAL_BONUS_PAYOUT_INDEX_NAME,
    );
    expect(guard).toMatchObject({
      key: { referral_bonus_payout_key: 1 },
      unique: true,
      partialFilterExpression: {
        referral_bonus_payout_key: { $type: 'string' },
      },
    });

    await seedFriendOrder(9201);
    await mintBonus(9201);
    await expect(mintBonus(9201)).resolves.toMatchObject({
      status: 'paid',
      fresh: false,
    });
    expect(
      await models.conversions.countDocuments({
        referral_bonus_payout_key: bonusKey(9201),
      }),
    ).toBe(1);
    expect(
      await models.payouts.countDocuments({ idempotency_key: bonusKey(9201) }),
    ).toBe(1);

    const minted = await bonusRow(9201);
    expect(minted).not.toBeNull();
    await expect(
      models.conversions.collection.insertOne({
        ...(minted as Row),
        _id: new Types.ObjectId(),
      }),
    ).rejects.toMatchObject({ code: 11000 });
  });
});
