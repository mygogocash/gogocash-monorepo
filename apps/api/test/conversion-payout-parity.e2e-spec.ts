import mongoose from 'mongoose';

import {
  buildConversionOfferLookupVariables,
  conversionConfiguredMaxCap,
  loadOfferMaxCapIndex,
  type ConversionCapIdentity,
  type OfferMaxCapIndex,
} from '../src/withdraw/conversion-offer-identity.util';
import { buildConversionPayoutStages } from '../src/withdraw/conversion-payout-stages';
import { isFeeExemptConversion } from '../src/withdraw/synthetic-payout-conversion';
import {
  cappedConversionNet,
  effectiveMaxCap,
  purchaseTermsNet,
  resolveMaxCapEnforceFrom,
  storedPurchaseTerms,
} from '../src/withdraw/withdraw-conversion-cap';
import { friendNetCashbackFrom } from '../src/point/referral-bonus-hook';

/**
 * Parity between the ONE aggregation rule for what a conversion pays
 * (`buildConversionPayoutStages`, shared by the wallet, the admin conversion
 * list and the customer purchase list — #2848) and its JS twin
 * (`effectiveMaxCap` + `cappedConversionNet`, with `conversionConfiguredMaxCap`
 * choosing the cap — the path the referral bonus engine now takes, #2847).
 *
 * A unit spec can only compare the pipeline to itself. This runs the stages
 * on a real MongoDB, where `$isNumber`, BSON comparison order, int32/double
 * arithmetic and `$lookup` type-strict joins actually happen, and checks every
 * row against the JS answer.
 *
 * Runs only when MONGO_URI is set, e.g.
 * MONGO_URI='mongodb://127.0.0.1:27017/issue_money?replicaSet=rs0' \
 *   npm run test:e2e -w gogocash-api -- conversion-payout-parity
 */
const MONGO_URI = process.env.MONGO_URI;
const suite = MONGO_URI ? describe : describe.skip;

const RUN = Date.now();
const FEE = { system: 30, max_cap: 1000 };
const CUTOFF = resolveMaxCapEnforceFrom(process.env.MAX_CAP_ENFORCE_FROM);
const POST = new Date(CUTOFF.getTime() + 37 * 24 * 60 * 60 * 1000);
const PRE = new Date(CUTOFF.getTime() - 25 * 24 * 60 * 60 * 1000);
// #2845: pinned rather than read from the environment, so the pins below
// hold whatever the machine running this has set.
const UPSIZE_FROM = new Date('2026-09-28T17:00:00.000Z');
const UPSIZE_EVENT = {
  upsize_max_cap: 500,
  upsize_start_date: '2026-10-10',
  upsize_end_date: '2026-10-12',
  upsize_start_time: '09:00',
  upsize_end_time: '18:00',
};
const U_INSIDE = new Date('2026-10-11T05:00:00.000Z');
const U_AT_START = new Date('2026-10-10T02:00:00.000Z');
const U_AT_END = new Date('2026-10-12T11:00:00.000Z');
const U_BEFORE = new Date('2026-10-10T01:59:59.999Z');
const U_AFTER = new Date('2026-10-12T11:00:00.001Z');

type Row = ConversionCapIdentity & {
  _id: string;
  offer_name?: string;
  quest_synthetic_reward?: boolean;
  payout: number;
  currency?: string;
  datetime_conversion?: Date;
  createdAt?: Date;
  /** #3106 saved purchase-time terms. */
  terms_fee_percent?: number;
  terms_max_cap?: number;
};

/*
 * Numeric caps only. The schema stores `max_cap` as a number; a string cap
 * would be read differently by the wallet's `$ifNull` expression and by the
 * withdrawal gate on main today, which is outside #2847/#2848.
 */
const OFFERS: Record<string, unknown>[] = [
  { offer_id: 101, source: 'involve', max_cap: 50 },
  { offer_id: 102, source: 'involve', max_cap: 0 },
  { offer_id: 103, source: 'involve', max_cap: -5 },
  { offer_id: 104, source: 'involve', max_cap: null },
  { offer_id: 105, source: 'involve' },
  // Same numeric id on two networks: the join must follow the source.
  { offer_id: 107, source: 'involve', max_cap: 20 },
  { offer_id: 107, source: 'optimise', max_cap: 80 },
  // Legacy offer with no source reads as involve.
  { offer_id: 108, max_cap: 30 },
  { offer_id: 109, source: 'involve', max_cap: 2 },
  // The live cap of a manual offer, which a manual row must NOT use.
  { offer_id: 201, source: 'manual', max_cap: 900 },
  // #2845 upsize caps: a 10-12 Oct 2026 event, Bangkok clock.
  { offer_id: 301, source: 'involve', max_cap: 200, ...UPSIZE_EVENT },
  {
    offer_id: 302,
    source: 'involve',
    max_cap: 200,
    ...UPSIZE_EVENT,
    upsize_max_cap: 0,
  },
  { offer_id: 303, source: 'involve', max_cap: 0, ...UPSIZE_EVENT },
  { offer_id: 304, source: 'involve', max_cap: 200, upsize_max_cap: 500 },
  {
    offer_id: 305,
    source: 'involve',
    max_cap: 200,
    upsize_max_cap: 500,
    upsize_start_date: '2026-02-30',
    upsize_end_date: '2026-10-12',
  },
  {
    offer_id: 306,
    source: 'involve',
    max_cap: 200,
    upsize_max_cap: 500,
    upsize_start_date: ' 2026-10-10 ',
    upsize_start_time: '9:05',
    upsize_end_date: '2026-10-12',
    upsize_end_time: '25:00',
  },
  {
    offer_id: 307,
    source: 'involve',
    max_cap: 200,
    ...UPSIZE_EVENT,
    upsize_max_cap: 150,
  },
  {
    offer_id: 308,
    source: 'involve',
    max_cap: 200,
    ...UPSIZE_EVENT,
    upsize_max_cap: 99.99,
  },
  {
    offer_id: 309,
    source: 'involve',
    max_cap: 200,
    ...UPSIZE_EVENT,
    upsize_max_cap: '500',
  },
  // The upsize cap of a manual offer, which a manual row must NOT use.
  { offer_id: 202, source: 'manual', max_cap: 900, upsize_max_cap: 5 },
];

const manualPolicy = (catalog_max_cap: unknown) => ({
  catalog_offer_source: 'manual',
  catalog_offer_id: 201,
  catalog_max_cap,
  catalog_policy_version: 1,
  catalog_currency: 'THB',
});

const ROWS: Row[] = [
  {
    _id: 'cap-positive',
    offer_id: 101,
    payout: 2000,
    datetime_conversion: POST,
  },
  {
    _id: 'cap-positive-pre-cutoff',
    offer_id: 101,
    payout: 2000,
    datetime_conversion: PRE,
  },
  {
    _id: 'cap-positive-at-cutoff',
    offer_id: 101,
    payout: 2000,
    datetime_conversion: CUTOFF,
  },
  {
    _id: 'cap-positive-1ms-before-cutoff',
    offer_id: 101,
    payout: 2000,
    datetime_conversion: new Date(CUTOFF.getTime() - 1),
  },
  // SEC-9: no purchase time and no first-stored time, so the cap applies.
  { _id: 'cap-positive-no-datetime', offer_id: 101, payout: 2000 },
  // SEC-9: no purchase time, judged by when it was first stored.
  {
    _id: 'cap-positive-no-datetime-stored-pre-cutoff',
    offer_id: 101,
    payout: 2000,
    createdAt: PRE,
  },
  { _id: 'cap-zero', offer_id: 102, payout: 2000, datetime_conversion: POST },
  {
    _id: 'cap-negative',
    offer_id: 103,
    payout: 2000,
    datetime_conversion: POST,
  },
  { _id: 'cap-null', offer_id: 104, payout: 2000, datetime_conversion: POST },
  {
    _id: 'cap-missing',
    offer_id: 105,
    payout: 2000,
    datetime_conversion: POST,
  },
  {
    _id: 'cap-under-safety-limit',
    offer_id: 104,
    payout: 500,
    datetime_conversion: POST,
  },
  {
    _id: 'no-offer-joined',
    offer_id: 999,
    payout: 2000,
    datetime_conversion: POST,
  },
  {
    _id: 'source-involve',
    offer_id: 107,
    source: 'involve',
    payout: 2000,
    datetime_conversion: POST,
  },
  {
    _id: 'source-optimise',
    offer_id: 107,
    source: 'optimise',
    payout: 2000,
    datetime_conversion: POST,
  },
  {
    _id: 'legacy-no-source',
    offer_id: 108,
    payout: 2000,
    datetime_conversion: POST,
  },
  {
    _id: 'fractional-thb',
    offer_id: 104,
    payout: 123.45,
    datetime_conversion: POST,
  },
  {
    _id: 'manual-snapshot',
    offer_id: 555,
    ...manualPolicy(50),
    payout: 2000,
    datetime_conversion: POST,
  },
  {
    _id: 'manual-snapshot-zero',
    offer_id: 555,
    ...manualPolicy(0),
    payout: 2000,
    datetime_conversion: POST,
  },
  {
    _id: 'manual-attribution-snapshot',
    offer_id: 101,
    attribution_source: 'shop_detail_manual',
    catalog_max_cap: 70,
    payout: 2000,
    datetime_conversion: POST,
  },
  {
    _id: 'manual-no-snapshot-pre-cutoff',
    offer_id: 555,
    catalog_offer_source: 'manual',
    catalog_offer_id: 201,
    payout: 2000,
    datetime_conversion: PRE,
  },
  {
    _id: 'referral-bonus',
    offer_id: 0,
    offer_name: 'referral_bonus_conversion',
    payout: 7.5,
    datetime_conversion: POST,
  },
  {
    _id: 'quest-prize',
    offer_id: 101,
    offer_name: 'reward_conversion_quest',
    payout: 100,
    datetime_conversion: POST,
  },
  {
    _id: 'quest-synthetic',
    offer_id: 101,
    offer_name: 'Some Shop - CPS',
    quest_synthetic_reward: true,
    payout: 250,
    datetime_conversion: POST,
  },
  {
    _id: 'usd-capped',
    offer_id: 109,
    currency: 'USD',
    payout: 3.33,
    datetime_conversion: POST,
  },
  {
    _id: 'usd-under-cap',
    offer_id: 101,
    currency: 'USD',
    payout: 3.33,
    datetime_conversion: POST,
  },
  {
    _id: 'usd-pre-cutoff',
    offer_id: 109,
    currency: 'USD',
    payout: 3.33,
    datetime_conversion: PRE,
  },
  // #2845 upsize caps.
  ...(
    [
      ['upsize-inside-above', 301, 2000, U_INSIDE],
      ['upsize-inside-below', 301, 600, U_INSIDE],
      ['upsize-at-start', 301, 2000, U_AT_START],
      ['upsize-at-end', 301, 2000, U_AT_END],
      ['upsize-1ms-before', 301, 2000, U_BEFORE],
      ['upsize-1ms-after', 301, 2000, U_AFTER],
      ['upsize-no-datetime', 301, 2000, undefined],
      ['upsize-zero', 302, 2000, U_INSIDE],
      ['upsize-over-base-zero', 303, 2000, U_INSIDE],
      ['upsize-open-window', 304, 2000, U_INSIDE],
      ['upsize-open-at-cutoff', 304, 2000, UPSIZE_FROM],
      [
        'upsize-open-1ms-before-cutoff',
        304,
        2000,
        new Date(UPSIZE_FROM.getTime() - 1),
      ],
      ['upsize-impossible-start-day', 305, 2000, UPSIZE_FROM],
      [
        'upsize-lenient-clocks',
        306,
        2000,
        new Date('2026-10-10T02:05:00.000Z'),
      ],
      [
        'upsize-lenient-clocks-early',
        306,
        2000,
        new Date('2026-10-10T02:04:59.999Z'),
      ],
      [
        'upsize-bad-end-clock-open',
        306,
        2000,
        new Date('2026-12-01T00:00:00.000Z'),
      ],
      ['upsize-below-base', 307, 2000, U_INSIDE],
      ['upsize-decimal-cap', 308, 142.85, U_INSIDE],
      ['upsize-string-cap', 309, 2000, U_INSIDE],
    ] as const
  ).map(([_id, offer_id, payout, datetime_conversion]) => ({
    _id,
    offer_id,
    payout,
    ...(datetime_conversion ? { datetime_conversion } : {}),
  })),
  // Saved decisions win over the live offer, whatever it says now.
  {
    _id: 'upsize-snapshot-wins-over-edited-offer',
    offer_id: 307, // live upsize cap is now 150
    upsize_window_matched: true,
    upsize_max_cap_snapshot: 500,
    payout: 2000,
    datetime_conversion: U_INSIDE,
  },
  {
    _id: 'upsize-decided-outside-ignores-widened-window',
    offer_id: 301, // live window now covers the purchase
    upsize_window_matched: false,
    payout: 2000,
    datetime_conversion: U_INSIDE,
  },
  {
    _id: 'upsize-snapshot-corrupt-falls-to-base',
    offer_id: 301,
    upsize_window_matched: true,
    upsize_max_cap_snapshot: 0,
    payout: 2000,
    datetime_conversion: U_INSIDE,
  },
  {
    _id: 'upsize-manual-keeps-snapshot',
    offer_id: 555,
    ...manualPolicy(50),
    catalog_offer_id: 202,
    payout: 2000,
    datetime_conversion: U_INSIDE,
  },
  // #3106: saved purchase-time terms win over the live fee and cap, cut.
  {
    _id: 'terms-no-cap-cut',
    offer_id: 101,
    terms_fee_percent: 30,
    payout: 50.935,
    datetime_conversion: POST,
  },
  {
    _id: 'terms-cap-wins-over-live',
    offer_id: 101,
    terms_fee_percent: 25,
    terms_max_cap: 80,
    payout: 2000,
    datetime_conversion: POST,
  },
  {
    _id: 'terms-zero-cap',
    offer_id: 101,
    terms_fee_percent: 30,
    terms_max_cap: 0,
    payout: 2000,
    datetime_conversion: POST,
  },
  {
    _id: 'terms-float-noise',
    offer_id: 101,
    terms_fee_percent: 30,
    payout: 9.1,
    datetime_conversion: POST,
  },
].map((row) => ({ currency: 'THB', ...row }));

/**
 * Fails closed by design: no snapshot means no manual policy, so the wallet's
 * `max_cap` is null, the row's policy is unresolved and `checkWithdraw` 503s
 * the balance rather than guess. Asserted on its own below.
 */
const MANUAL_WITHOUT_SNAPSHOT: Row = {
  _id: 'manual-no-snapshot-post-cutoff',
  currency: 'THB',
  offer_id: 555,
  catalog_offer_source: 'manual',
  catalog_offer_id: 201,
  payout: 2000,
  datetime_conversion: POST,
};

/** The JS answer: what the withdrawal gate and the referral engine compute. */
function jsPayout(row: Row, index: OfferMaxCapIndex): number {
  const payout = Number(row.payout);
  if (isFeeExemptConversion(row)) return payout;
  const terms = storedPurchaseTerms(row, FEE.max_cap);
  if (terms) return purchaseTermsNet(payout, terms);
  return cappedConversionNet(
    payout,
    FEE.system,
    effectiveMaxCap({
      datetimeConversion: row.datetime_conversion as Date | undefined,
      firstStoredAt: row.createdAt,
      cutoff: CUTOFF,
      offerMaxCap: conversionConfiguredMaxCap(row, index, {
        upsizeEnforceFrom: UPSIZE_FROM,
      }),
      feeMaxCap: FEE.max_cap,
    }),
  );
}

suite('conversion payoutNew parity — real Mongo', () => {
  let connection: mongoose.Connection;
  let conversions: mongoose.mongo.Collection;
  let offers: mongoose.mongo.Collection;
  let staged: Map<
    string,
    { payoutNew: unknown; catalog_policy_resolved: unknown }
  >;
  let index: OfferMaxCapIndex;

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(MONGO_URI as string)
      .asPromise();
    conversions = connection.db.collection(
      `conversions_payout_parity_e2e_${RUN}`,
    );
    offers = connection.db.collection(`offers_payout_parity_e2e_${RUN}`);
    await offers.insertMany(OFFERS.map((offer) => ({ ...offer })));
    await conversions.insertMany(
      [...ROWS, MANUAL_WITHOUT_SNAPSHOT].map((row) => ({ ...row })) as never[],
    );

    const out = await conversions
      .aggregate([
        { $match: {} },
        // The wallet's source-pinned join, pointed at this run's offers.
        {
          $lookup: {
            from: offers.collectionName,
            let: buildConversionOfferLookupVariables(),
            pipeline: [
              {
                $match: {
                  $expr: {
                    $and: [
                      { $eq: [{ $ifNull: ['$source', 'involve'] }, '$$src'] },
                      { $eq: ['$offer_id', '$$oid'] },
                    ],
                  },
                },
              },
              { $limit: 1 },
            ],
            as: 'offer',
          },
        },
        { $unwind: { path: '$offer', preserveNullAndEmptyArrays: true } },
        ...buildConversionPayoutStages({
          feeSystemPercent: FEE.system,
          feeMaxCap: FEE.max_cap,
          maxCapEnforceFrom: CUTOFF,
          upsizeEnforceFrom: UPSIZE_FROM,
        }),
        { $project: { payoutNew: 1, catalog_policy_resolved: 1 } },
      ])
      .toArray();
    staged = new Map(out.map((doc) => [String(doc._id), doc as never]));

    // The referral engine's batched read, against the same offers.
    index = await loadOfferMaxCapIndex(
      {
        find: (filter, projection) => ({
          lean: () => offers.find(filter, { projection }).toArray(),
        }),
      },
      ROWS,
    );
  });

  afterAll(async () => {
    await conversions?.drop().catch(() => undefined);
    await offers?.drop().catch(() => undefined);
    await connection?.close();
  });

  it.each(ROWS.map((row) => [row._id, row] as const))(
    '%s > the shared stage pays exactly what the JS rule pays',
    (_id, row) => {
      expect(staged.get(_id)?.payoutNew).toBe(jsPayout(row, index));
    },
  );

  it.each(
    ROWS.filter((row) => !isFeeExemptConversion(row)).map(
      (row) => [row._id, row] as const,
    ),
  )(
    "%s > the inviter's base (friendNetCashbackFrom) is what the wallet pays the friend",
    (_id, row) => {
      expect(
        friendNetCashbackFrom(FEE, {
          sourceRawPayout: Number(row.payout),
          sourceMaxCap: conversionConfiguredMaxCap(row, index, {
            upsizeEnforceFrom: UPSIZE_FROM,
          }),
          sourceDatetimeConversion: row.datetime_conversion as Date | undefined,
          sourceFirstStoredAt: row.createdAt,
          sourcePurchaseTerms: row,
        }),
      ).toBe(staged.get(_id)?.payoutNew);
    },
  );

  it('pins the headline figures, so a rule change on both sides still shows', () => {
    const pay = (id: string) => staged.get(id)?.payoutNew;
    // #2847's example: 2,000 raw, 30% fee -> 1,400, shop cap 50.
    expect(pay('cap-positive')).toBe(50);
    expect(pay('cap-positive-pre-cutoff')).toBe(1400);
    expect(pay('cap-positive-at-cutoff')).toBe(50);
    expect(pay('cap-positive-1ms-before-cutoff')).toBe(1400);
    expect(pay('cap-positive-no-datetime')).toBe(50);
    expect(pay('cap-positive-no-datetime-stored-pre-cutoff')).toBe(1400);
    // #3106: saved terms, cut — 50.935 x 0.7 = 35.6545 → 35.65.
    expect(pay('terms-no-cap-cut')).toBe(35.65);
    expect(pay('terms-cap-wins-over-live')).toBe(80);
    // #2837 / D1: a saved cap of 0 is Off: the global limit applies.
    expect(pay('terms-zero-cap')).toBe(FEE.max_cap);
    expect(pay('terms-float-noise')).toBe(6.37);
    // #2837 / D1: a shop cap of 0 or below is Off: the global limit applies.
    expect(pay('cap-zero')).toBe(FEE.max_cap);
    expect(pay('cap-negative')).toBe(FEE.max_cap);
    for (const noCap of ['cap-null', 'cap-missing', 'no-offer-joined']) {
      expect(pay(noCap)).toBe(FEE.max_cap);
    }
    expect(pay('cap-under-safety-limit')).toBe(350);
    expect(pay('source-involve')).toBe(20);
    expect(pay('source-optimise')).toBe(80);
    expect(pay('legacy-no-source')).toBe(30);
    expect(pay('manual-snapshot')).toBe(50);
    expect(pay('manual-snapshot-zero')).toBe(FEE.max_cap);
    expect(pay('manual-attribution-snapshot')).toBe(70);
    expect(pay('manual-no-snapshot-pre-cutoff')).toBe(1400);
    expect(pay('referral-bonus')).toBe(7.5);
    expect(pay('quest-prize')).toBe(100);
    expect(pay('quest-synthetic')).toBe(250);
    expect(pay('usd-capped')).toBe(2);
    expect(pay('usd-pre-cutoff')).toBe(pay('usd-under-cap'));
  });

  it('#2845 pins the upsize figures: 2,000 raw -> 1,400 after fee, base cap 200, upsize cap 500', () => {
    const pay = (id: string) => staged.get(id)?.payoutNew;
    expect(pay('upsize-inside-above')).toBe(500);
    expect(pay('upsize-inside-below')).toBe(420);
    expect(pay('upsize-at-start')).toBe(500);
    expect(pay('upsize-at-end')).toBe(500);
    expect(pay('upsize-1ms-before')).toBe(200);
    expect(pay('upsize-1ms-after')).toBe(200);
    // SEC-9: no purchase or stored time, so the base cap applies (and an
    // undated purchase never gets the upsize cap).
    expect(pay('upsize-no-datetime')).toBe(200);
    expect(pay('upsize-zero')).toBe(200);
    // Inside the window the upsize cap replaces a base cap of 0.
    expect(pay('upsize-over-base-zero')).toBe(500);
    expect(pay('upsize-open-window')).toBe(500);
    expect(pay('upsize-open-at-cutoff')).toBe(500);
    expect(pay('upsize-open-1ms-before-cutoff')).toBe(200);
    expect(pay('upsize-impossible-start-day')).toBe(500);
    expect(pay('upsize-lenient-clocks')).toBe(500);
    expect(pay('upsize-lenient-clocks-early')).toBe(200);
    expect(pay('upsize-bad-end-clock-open')).toBe(500);
    expect(pay('upsize-below-base')).toBe(150);
    expect(pay('upsize-decimal-cap')).toBe(99.99);
    expect(pay('upsize-string-cap')).toBe(200);
    expect(pay('upsize-manual-keeps-snapshot')).toBe(50);
    expect(pay('upsize-snapshot-wins-over-edited-offer')).toBe(500);
    expect(pay('upsize-decided-outside-ignores-widened-window')).toBe(200);
    expect(pay('upsize-snapshot-corrupt-falls-to-base')).toBe(200);
  });

  it('totals per currency the same way on both sides', () => {
    const totals = (payoutOf: (row: Row) => number) =>
      ROWS.reduce<Record<string, number>>((acc, row) => {
        const currency = String(row.currency);
        acc[currency] = (acc[currency] ?? 0) + payoutOf(row);
        return acc;
      }, {});
    expect(totals((row) => Number(staged.get(row._id)?.payoutNew))).toEqual(
      totals((row) => jsPayout(row, index)),
    );
  });

  it('keeps a manual row with no cap snapshot fail-closed after the cutoff', () => {
    const row = staged.get(MANUAL_WITHOUT_SNAPSHOT._id);
    expect(row?.catalog_policy_resolved).toBe(false);
    expect(row?.payoutNew).toBeNull();
  });
});
