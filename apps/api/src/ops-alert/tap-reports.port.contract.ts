import { inspect } from 'node:util';

import {
  expectExactPortRow,
  expectPlainRow,
} from 'src/test-support/mongo-port-contract';

import type {
  ConversionCountBucket,
  ConversionWindowBucket,
  FailedTapBucket,
  TapCountBucket,
  TapReportWindows,
  TapReportsPort,
  TapWindowBucket,
} from './tap-reports.port';

/**
 * The contract every `TapReportsPort` adapter keeps (#6401 Part 6). The
 * MongoDB adapter runs it now; a Postgres adapter runs the same suite.
 *
 * Every read is shown against rows it must count and rows it must leave out:
 * a row exactly on each end of a range, a failure beside a success, a row a
 * member owns, a row another programme owns, and a row whose grouping key is
 * absent. A store failure rejects with an error whose message is not the
 * unfinished-port sentinel, so the red run, which points the port at a stub
 * that throws it, fails on the assertion. The 60-second limit and the index
 * hint are not here: they are options of one store, and the Mongo spec pins
 * them. Data is synthetic.
 */
const UNBUILT_PORT_SENTINEL = 'tap-reports port is not built';

export interface TapReportsContractHarness {
  port(): TapReportsPort;
  reset(): Promise<void>;
  /** Tap rows, written outside the port. A key a row lacks is absent, never null. */
  storeTaps(rows: Array<Record<string, unknown>>): Promise<void>;
  storeOffers(rows: Array<Record<string, unknown>>): Promise<void>;
  storeConversions(rows: Array<Record<string, unknown>>): Promise<void>;
  /** The drop count of one Bangkok day, written outside the port. */
  storeDropCount(dayKey: string, count: number): Promise<void>;
  /** A port over a store whose every read fails. */
  brokenPort(): TapReportsPort;
  /** False on PostgreSQL where `offer_id` columns are numeric (`double precision` / `bigint NOT NULL`). */
  supportsNonNumericOfferId?: boolean;
}

const FROM = new Date('2026-11-14T17:00:00.000Z');
const TO = new Date('2026-11-15T17:00:00.000Z');
const INSIDE = new Date('2026-11-15T03:00:00.000Z');
const JUST_BEFORE_FROM = new Date(FROM.getTime() - 1);

const WINDOWS: TapReportWindows = {
  baselineStart: new Date('2026-10-24T17:00:00.000Z'),
  recentStart: new Date('2026-11-07T17:00:00.000Z'),
  recentEnd: new Date('2026-11-14T17:00:00.000Z'),
};
const IN_BASELINE = new Date('2026-11-01T03:00:00.000Z');
const IN_RECENT = new Date('2026-11-10T03:00:00.000Z');
const JUST_BEFORE_BASELINE = new Date(WINDOWS.baselineStart.getTime() - 1);

/** A member id on every row: no read may return it. */
const MEMBER = 'member-never-read';

type Row = Record<string, unknown>;

/** `base` with `over` on top, and the keys in `omit` removed so they are absent. */
function row(base: Row, over: Row = {}, omit: string[] = []): Row {
  const merged = { ...base, ...over };
  for (const key of omit) delete merged[key];
  return merged;
}

const failure = (over: Row = {}, omit: string[] = []): Row =>
  row(
    {
      user_id: MEMBER,
      result: 'failure',
      partner: 'involve',
      offer_id: 101,
      countries: ['TH'],
      failure_code: 'OFFER_NOT_AVAILABLE',
      occurred_at: INSIDE,
    },
    over,
    omit,
  );

const success = (over: Row = {}, omit: string[] = []): Row =>
  row(
    {
      user_id: MEMBER,
      result: 'success',
      partner: 'involve',
      offer_id: 101,
      occurred_at: INSIDE,
    },
    over,
    omit,
  );

const conversion = (over: Row = {}, omit: string[] = []): Row =>
  row(
    {
      user_id: MEMBER,
      aff_sub1: `user_id:${MEMBER}`,
      source: 'involve',
      offer_id: 101,
      offer_name: 'Alpha',
      datetime_conversion: INSIDE,
    },
    over,
    omit,
  );

function times(count: number, make: () => Row): Row[] {
  return Array.from({ length: count }, make);
}

async function expectStoreFailure(run: () => Promise<unknown>): Promise<void> {
  const pending = run();
  await expect(pending).rejects.toBeInstanceOf(Error);
  await pending.catch((caught: unknown) => {
    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).not.toContain(UNBUILT_PORT_SENTINEL);
  });
}

/** No member id, link or order tag in anything a read returned. */
function expectNoMember(value: unknown): void {
  const text = inspect(value, { depth: 10 });
  expect(text).not.toContain(MEMBER);
  expect(text).not.toContain('aff_sub');
  expect(text).not.toContain('user_id');
}

const asNumber = (value: unknown): number => Number(value);

function failedView(rows: FailedTapBucket[]) {
  return rows.map((bucket) => ({
    offer_id: bucket._id.offer_id ?? null,
    partner: bucket._id.partner ?? null,
    shop_id: bucket._id.shop_id ?? null,
    countries: bucket._id.countries ?? null,
    failed: bucket.failed,
    codes: bucket.codes
      .map((c) => ({ code: c.code ?? null, n: c.n }))
      .sort((a, b) => String(a.code).localeCompare(String(b.code))),
  }));
}

const byOffer = <T extends { _id?: { offer_id?: unknown } }>(rows: T[]): T[] =>
  [...rows].sort(
    (a, b) => asNumber(a._id?.offer_id) - asNumber(b._id?.offer_id),
  );

function tapCountView(rows: TapCountBucket[]) {
  return byOffer(rows).map((bucket) => ({
    source: bucket._id?.source ?? null,
    offer_id: bucket._id?.offer_id,
    count: bucket.count,
  }));
}

function tapWindowView(rows: TapWindowBucket[]) {
  return byOffer(rows).map((bucket) => ({
    source: bucket._id?.source ?? null,
    offer_id: bucket._id?.offer_id,
    baseline: bucket.baseline,
    recent: bucket.recent,
  }));
}

const programmeView = (key: ConversionCountBucket['_id']) => ({
  source: key?.source ?? null,
  offer_id: key?.offer_id,
  catalog_offer_source: key?.catalog_offer_source ?? null,
  catalog_offer_id: key?.catalog_offer_id ?? null,
});

function conversionCountView(rows: ConversionCountBucket[]) {
  return byOffer(rows).map((bucket) => ({
    ...programmeView(bucket._id),
    count: bucket.count,
    offer_name: bucket.offer_name,
  }));
}

function conversionWindowView(rows: ConversionWindowBucket[]) {
  return byOffer(rows).map((bucket) => ({
    ...programmeView(bucket._id),
    baseline: bucket.baseline,
    recent: bucket.recent,
    offer_name: bucket.offer_name,
  }));
}

const OFFERS: Row[] = [
  {
    offer_id: 101,
    source: 'involve',
    offer_name: 'Shopee TH - CPS',
    offer_name_display: 'Shopee',
    cashback_rate: '5%',
    status: 'active',
  },
  { offer_id: 101, source: 'optimise', offer_name: 'Shopee optimise' },
  { offer_id: 202, source: 'involve', offer_name_display: 'Lazada' },
  { offer_id: 303, source: 'involve', offer_name: 'Not asked for' },
];

export function describeTapReportsPortContract(
  name: string,
  harness: () => TapReportsContractHarness,
): void {
  describe(`TapReportsPort contract: ${name}`, () => {
    let h: TapReportsContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    describe('on an empty store', () => {
      it('answers false, an empty list or null, and does not fail', async () => {
        const port = h.port();
        await expect(port.hasTapBefore(TO)).resolves.toBe(false);
        await expect(port.hasSuccessTapBefore(TO)).resolves.toBe(false);
        await expect(port.failedTapBuckets(FROM, TO)).resolves.toEqual([]);
        await expect(port.successTapCounts(FROM, TO)).resolves.toEqual([]);
        await expect(port.conversionCounts(FROM, TO)).resolves.toEqual([]);
        await expect(port.successTapWindowCounts(WINDOWS)).resolves.toEqual([]);
        await expect(port.conversionWindowCounts(WINDOWS)).resolves.toEqual([]);
        await expect(port.offerNames([101])).resolves.toEqual([]);
        await expect(port.offerNamesBounded([101])).resolves.toEqual([]);
        await expect(port.droppedTapCount('2026-11-15')).resolves.toBeNull();
      });
    });

    describe('hasTapBefore', () => {
      it('counts a tap of any result strictly before the instant, and not one at it', async () => {
        const port = h.port();
        await h.storeTaps([failure({ occurred_at: TO })]);
        await expect(port.hasTapBefore(TO)).resolves.toBe(false);
        await h.storeTaps([
          failure({ occurred_at: new Date(TO.getTime() + 1) }),
        ]);
        await expect(port.hasTapBefore(TO)).resolves.toBe(false);
        await h.storeTaps([
          failure({ occurred_at: new Date(TO.getTime() - 1) }),
        ]);
        await expect(port.hasTapBefore(TO)).resolves.toBe(true);
      });

      it('counts a success as well as a failure', async () => {
        await h.storeTaps([success({ occurred_at: JUST_BEFORE_FROM })]);
        await expect(h.port().hasTapBefore(FROM)).resolves.toBe(true);
      });
    });

    describe('hasSuccessTapBefore', () => {
      it('counts only a success strictly before the instant', async () => {
        const port = h.port();
        await h.storeTaps([
          failure({ occurred_at: JUST_BEFORE_FROM }),
          success({ occurred_at: FROM }),
        ]);
        await expect(port.hasSuccessTapBefore(FROM)).resolves.toBe(false);
        await h.storeTaps([success({ occurred_at: JUST_BEFORE_FROM })]);
        await expect(port.hasSuccessTapBefore(FROM)).resolves.toBe(true);
      });
    });

    describe('failedTapBuckets', () => {
      async function seed(): Promise<void> {
        await h.storeTaps([
          // Shop 101: five failures, one of them exactly at `from`.
          failure({ occurred_at: FROM }),
          ...times(2, () => failure()),
          failure({ failure_code: 'SPONSOR_MINT_FAILED' }),
          failure({}, ['failure_code']),
          // Shop 202: two failures with no code, in two countries.
          ...times(2, () =>
            failure(
              { partner: 'optimise', offer_id: 202, countries: ['TH', 'MY'] },
              ['failure_code'],
            ),
          ),
          // An Xtra shop: no offer, no countries and no code.
          failure({ shop_id: 'xs-9' }, [
            'offer_id',
            'countries',
            'failure_code',
          ]),
          // Three more shops, so the order has no ties.
          ...times(6, () =>
            failure({
              partner: 'accesstrade',
              offer_id: 301,
              countries: ['VN'],
            }),
          ),
          ...times(4, () =>
            failure({
              partner: 'accesstrade',
              offer_id: 302,
              countries: ['VN'],
            }),
          ),
          ...times(3, () =>
            failure({
              partner: 'accesstrade',
              offer_id: 303,
              countries: ['VN'],
            }),
          ),
          // Rows that must not count.
          success(),
          success({ partner: 'accesstrade', offer_id: 301 }),
          failure({ occurred_at: JUST_BEFORE_FROM }),
          failure({ occurred_at: TO }),
        ]);
      }

      it('groups the failures of the range, most failures first, and keeps the edge rows', async () => {
        await seed();
        const buckets = await h.port().failedTapBuckets(FROM, TO);
        expectPlainRow(buckets);
        expect(failedView(buckets)).toEqual([
          {
            offer_id: 301,
            partner: 'accesstrade',
            shop_id: null,
            countries: ['VN'],
            failed: 6,
            codes: [{ code: 'OFFER_NOT_AVAILABLE', n: 6 }],
          },
          {
            offer_id: 101,
            partner: 'involve',
            shop_id: null,
            countries: ['TH'],
            failed: 5,
            codes: [
              { code: null, n: 1 },
              { code: 'OFFER_NOT_AVAILABLE', n: 3 },
              { code: 'SPONSOR_MINT_FAILED', n: 1 },
            ],
          },
          {
            offer_id: 302,
            partner: 'accesstrade',
            shop_id: null,
            countries: ['VN'],
            failed: 4,
            codes: [{ code: 'OFFER_NOT_AVAILABLE', n: 4 }],
          },
          {
            offer_id: 303,
            partner: 'accesstrade',
            shop_id: null,
            countries: ['VN'],
            failed: 3,
            codes: [{ code: 'OFFER_NOT_AVAILABLE', n: 3 }],
          },
          {
            offer_id: 202,
            partner: 'optimise',
            shop_id: null,
            countries: ['TH', 'MY'],
            failed: 2,
            codes: [{ code: null, n: 2 }],
          },
          {
            offer_id: null,
            partner: 'involve',
            shop_id: 'xs-9',
            countries: null,
            failed: 1,
            codes: [{ code: null, n: 1 }],
          },
        ]);
      });

      it('never returns the member id', async () => {
        await seed();
        expectNoMember(await h.port().failedTapBuckets(FROM, TO));
      });
    });

    describe('droppedTapCount', () => {
      it('answers the count stored for that day as stored, a stored zero as zero, and null for a day with no row', async () => {
        await h.storeDropCount('2026-11-14', 5);
        await h.storeDropCount('2026-11-15', 12);
        await h.storeDropCount('2026-11-16', 0);
        const port = h.port();
        await expect(port.droppedTapCount('2026-11-15')).resolves.toBe(12);
        await expect(port.droppedTapCount('2026-11-16')).resolves.toBe(0);
        await expect(port.droppedTapCount('2026-11-17')).resolves.toBeNull();
      });
    });

    describe.each([
      [
        'offerNames',
        (port: TapReportsPort, ids: readonly number[]) => port.offerNames(ids),
      ],
      [
        'offerNamesBounded',
        (port: TapReportsPort, ids: readonly number[]) =>
          port.offerNamesBounded(ids),
      ],
    ])('%s', (_label, read) => {
      it('answers the name fields of the offers asked for, under every source, and nothing else', async () => {
        await h.storeOffers(OFFERS);
        const rows = await read(h.port(), [101, 202]);
        expectPlainRow(rows);
        const sorted = [...rows].sort(
          (a, b) =>
            asNumber(a.offer_id) - asNumber(b.offer_id) ||
            String(a.source).localeCompare(String(b.source)),
        );
        expect(sorted).toEqual([
          {
            offer_id: 101,
            source: 'involve',
            offer_name: 'Shopee TH - CPS',
            offer_name_display: 'Shopee',
          },
          {
            offer_id: 101,
            source: 'optimise',
            offer_name: 'Shopee optimise',
          },
          {
            offer_id: 202,
            source: 'involve',
            offer_name_display: 'Lazada',
          },
        ]);
        expectExactPortRow(sorted[0], [
          'offer_id',
          'source',
          'offer_name',
          'offer_name_display',
        ]);
        expectExactPortRow(sorted[1], ['offer_id', 'source', 'offer_name']);
        expectExactPortRow(sorted[2], [
          'offer_id',
          'source',
          'offer_name_display',
        ]);
      });

      it('answers nothing for an offer id no offer has', async () => {
        await h.storeOffers(OFFERS);
        await expect(read(h.port(), [999])).resolves.toEqual([]);
      });
    });

    describe('successTapCounts', () => {
      it('counts the successes of the range per partner and offer, and keeps the edge rows', async () => {
        await h.storeTaps([
          success({ occurred_at: FROM }),
          ...times(2, () => success()),
          success({ partner: 'optimise', offer_id: 202 }),
          // No partner: still counted, under a key without a source.
          success({ offer_id: 404 }, ['partner']),
          // Rows that must not count.
          ...(h.supportsNonNumericOfferId === false
            ? []
            : [success({ offer_id: '101' })]),
          success({}, ['offer_id']),
          success({ result: 'failure' }),
          success({ occurred_at: JUST_BEFORE_FROM }),
          success({ occurred_at: TO }),
        ]);
        const buckets = await h.port().successTapCounts(FROM, TO);
        expectPlainRow(buckets);
        expect(tapCountView(buckets)).toEqual([
          { source: 'involve', offer_id: 101, count: 3 },
          { source: 'optimise', offer_id: 202, count: 1 },
          { source: null, offer_id: 404, count: 1 },
        ]);
        expectNoMember(buckets);
      });
    });

    describe('conversionCounts', () => {
      async function seed(): Promise<void> {
        await h.storeConversions([
          conversion({ datetime_conversion: FROM }),
          conversion({ offer_name: 'Beta' }),
          conversion({
            offer_id: 5,
            catalog_offer_source: 'manual',
            catalog_offer_id: 77,
            offer_name: 'Manual shop',
          }),
          // Payouts GoGoCash minted, and rows that are not orders of the range.
          conversion({ quest_synthetic_reward: true }),
          conversion({ offer_name: 'reward_conversion_quest' }),
          conversion({ offer_name: 'referral_bonus_conversion' }),
          ...(h.supportsNonNumericOfferId === false
            ? []
            : [
                conversion({ offer_id: 'not-a-number' }),
                conversion({}, ['offer_id']),
              ]),
          conversion({ datetime_conversion: JUST_BEFORE_FROM }),
          conversion({ datetime_conversion: TO }),
        ]);
      }

      it('counts the orders of the range per programme with the highest name, and leaves out minted payouts', async () => {
        await seed();
        const buckets = await h.port().conversionCounts(FROM, TO);
        expectPlainRow(buckets);
        expect(conversionCountView(buckets)).toEqual([
          {
            source: 'involve',
            offer_id: 5,
            catalog_offer_source: 'manual',
            catalog_offer_id: 77,
            count: 1,
            offer_name: 'Manual shop',
          },
          {
            source: 'involve',
            offer_id: 101,
            catalog_offer_source: null,
            catalog_offer_id: null,
            count: 2,
            offer_name: 'Beta',
          },
        ]);
      });

      it('never returns the member id or the order tag', async () => {
        await seed();
        expectNoMember(await h.port().conversionCounts(FROM, TO));
      });
    });

    describe('successTapWindowCounts', () => {
      it('splits the successes of the two windows at the recent start, and keeps the edge rows', async () => {
        await h.storeTaps([
          success({ occurred_at: WINDOWS.baselineStart }),
          success({ occurred_at: IN_BASELINE }),
          success({ occurred_at: WINDOWS.recentStart }),
          ...times(2, () => success({ occurred_at: IN_RECENT })),
          success({ offer_id: 404, occurred_at: IN_RECENT }, ['partner']),
          // Rows that must not count.
          ...(h.supportsNonNumericOfferId === false
            ? []
            : [success({ offer_id: '101', occurred_at: IN_RECENT })]),
          success({ result: 'failure', occurred_at: IN_RECENT }),
          success({ occurred_at: JUST_BEFORE_BASELINE }),
          success({ occurred_at: WINDOWS.recentEnd }),
        ]);
        const buckets = await h.port().successTapWindowCounts(WINDOWS);
        expectPlainRow(buckets);
        expect(tapWindowView(buckets)).toEqual([
          { source: 'involve', offer_id: 101, baseline: 2, recent: 3 },
          { source: null, offer_id: 404, baseline: 0, recent: 1 },
        ]);
        expectNoMember(buckets);
      });
    });

    describe('conversionWindowCounts', () => {
      it('splits the orders of the two windows at the recent start, with the highest name, and leaves out minted payouts', async () => {
        await h.storeConversions([
          conversion({ datetime_conversion: WINDOWS.baselineStart }),
          conversion({ datetime_conversion: IN_BASELINE, offer_name: 'Beta' }),
          conversion({ datetime_conversion: WINDOWS.recentStart }),
          conversion({ datetime_conversion: IN_RECENT }),
          conversion({
            offer_id: 5,
            catalog_offer_source: 'manual',
            catalog_offer_id: 77,
            offer_name: 'Manual shop',
            datetime_conversion: IN_RECENT,
          }),
          // Payouts GoGoCash minted, and rows outside the two windows.
          conversion({
            quest_synthetic_reward: true,
            datetime_conversion: IN_RECENT,
          }),
          conversion({
            offer_name: 'referral_bonus_conversion',
            datetime_conversion: IN_RECENT,
          }),
          ...(h.supportsNonNumericOfferId === false
            ? []
            : [conversion({ offer_id: 'x', datetime_conversion: IN_RECENT })]),
          conversion({ datetime_conversion: JUST_BEFORE_BASELINE }),
          conversion({ datetime_conversion: WINDOWS.recentEnd }),
        ]);
        const buckets = await h.port().conversionWindowCounts(WINDOWS);
        expectPlainRow(buckets);
        expect(conversionWindowView(buckets)).toEqual([
          {
            source: 'involve',
            offer_id: 5,
            catalog_offer_source: 'manual',
            catalog_offer_id: 77,
            baseline: 0,
            recent: 1,
            offer_name: 'Manual shop',
          },
          {
            source: 'involve',
            offer_id: 101,
            catalog_offer_source: null,
            catalog_offer_id: null,
            baseline: 2,
            recent: 2,
            offer_name: 'Beta',
          },
        ]);
        expectNoMember(buckets);
      });
    });

    describe('a database failure', () => {
      it.each<[string, (port: TapReportsPort) => Promise<unknown>]>([
        ['hasTapBefore', (p) => p.hasTapBefore(TO)],
        ['failedTapBuckets', (p) => p.failedTapBuckets(FROM, TO)],
        ['droppedTapCount', (p) => p.droppedTapCount('2026-11-15')],
        ['offerNames', (p) => p.offerNames([101])],
        ['successTapCounts', (p) => p.successTapCounts(FROM, TO)],
        ['conversionCounts', (p) => p.conversionCounts(FROM, TO)],
        ['hasSuccessTapBefore', (p) => p.hasSuccessTapBefore(TO)],
        ['successTapWindowCounts', (p) => p.successTapWindowCounts(WINDOWS)],
        ['conversionWindowCounts', (p) => p.conversionWindowCounts(WINDOWS)],
        ['offerNamesBounded', (p) => p.offerNamesBounded([101])],
      ])(
        '%s throws, and does not answer none, false or zero',
        async (_n, run) => {
          await expectStoreFailure(() => run(h.brokenPort()));
        },
      );
    });
  });
}
