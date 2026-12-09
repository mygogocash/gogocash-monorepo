import { Types, mongo } from 'mongoose';

import type {
  CatalogueHealth,
  DashboardEngagementPort,
  DashboardEngagementWindow,
} from './dashboard-engagement.port';

/**
 * The contract every adapter of `DashboardEngagementPort` keeps (#6402 Part
 * 11b). The fake store runs it in CI
 * (`dashboard-engagement.port.contract.fake.spec.ts`); a real replica set
 * runs it with `npm run test:mongo`
 * (`dashboard-engagement.port.contract.mongo.spec.ts`), which also pins the
 * collection names. Data is synthetic.
 *
 * Every filter clause has a decoy that differs from a kept row in that clause
 * alone; every value of a list, every branch and every conjunct of a
 * conditional count has a row kept, or left out, through it alone, at each
 * site that reads it; every window is read at both ends and a millisecond past
 * each; every cap has a row more than it keeps and a tie at its edge, and
 * every sort a tie; each answer is compared whole (a list with no promised
 * order is sorted first); and every method rejects on a store that is down.
 * The points are a reward currency: each way a point's value is read has its
 * own row, and every sum is exact.
 */
export interface DashboardEngagementContractHarness {
  /** The port over the stores the suite empties before each test. */
  port(): DashboardEngagementPort;
  /** Empties every store. */
  reset(): Promise<void>;
  /** Writes rows exactly as given, outside the port. */
  store(kind: DashboardEngagementStoreKind, ...rows: Row[]): Promise<void>;
  /** A port whose database fails every read. */
  brokenPort(): DashboardEngagementPort;
  /**
   * False on PostgreSQL where `0003` `points.user_id` is `NOT NULL` and does
   * not accept `null` or missing values.
   */
  readonly supportsNullOrMissingPointsUserId?: boolean;
}

/** The collections the port reads. */
export type DashboardEngagementStoreKind =
  'quests' | 'deeplinks' | 'offers' | 'favoriteOffers' | 'points';

type Row = Record<string, unknown>;

/** A 24-hex id: `d11b` (Part 11b), the record's kind, then the row number. */
const hexOf = (kind: number, n: number) =>
  `d11b${kind.toString(16)}${n.toString(16).padStart(19, '0')}`;
const idOf = (kind: number, n: number) => new Types.ObjectId(hexOf(kind, n));
const memberId = (n: number) => idOf(9, n);

const HOUR = 3_600_000;

/** 05:00 UTC (12:00 in Bangkok) on day `day` of November 2026, plus `ms`. */
const T = (day: number, ms = 0) => new Date(Date.UTC(2026, 10, day, 5) + ms);

/** A date that is text, not a date: never in a window. */
const TEXT_DATE = '2026-11-15T05:00:00.000Z';

const NOW = T(15);
const WINDOW: DashboardEngagementWindow = { from: T(10), to: T(20) };

/** A row without the fields given as undefined: missing on every store. */
const defined = (row: Row): Row =>
  Object.fromEntries(
    Object.entries(row).filter(([, value]) => value !== undefined),
  );

/** A row's JSON text with its keys sorted: the same for any key order. */
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, inner: unknown) =>
    inner !== null && typeof inner === 'object' && !Array.isArray(inner)
      ? Object.fromEntries(
          Object.entries(inner as Row).sort(([a], [b]) =>
            a < b ? -1 : a > b ? 1 : 0,
          ),
        )
      : inner,
  );

/** A list with no promised order, sorted by each row's canonical text. */
const sorted = <R>(rows: R[]): R[] =>
  [...rows].sort((a, b) => {
    const left = canonical(a);
    const right = canonical(b);
    return left < right ? -1 : left > right ? 1 : 0;
  });

/** A value the store keeps as a 64-bit integer, and one it keeps as a decimal. */
const long = (n: number) => mongo.Long.fromNumber(n);
const decimal = (text: string) => Types.Decimal128.fromString(text);

const quest = (n: number, fields: Row = {}): Row =>
  defined({ _id: idOf(1, n), title: `Synthetic Quest ${n}`, ...fields });

const bucket = (n: number) => (n === 0 ? [] : [{ n }]);
const questCounts = (
  total: number,
  live: number,
  scheduled: number,
  ended: number,
  overlapping: number,
) => ({
  total: bucket(total),
  live: bucket(live),
  scheduled: bucket(scheduled),
  ended: bucket(ended),
  overlapping: bucket(overlapping),
});

/** Deeplink `n`: offer `100 + n`, merchant `n`, member `n`, on Involve. */
const link = (n: number, fields: Row = {}): Row =>
  defined({
    _id: idOf(2, n),
    source: 'involve',
    offer_id: 100 + n,
    merchant_id: n,
    user_id: memberId(n),
    ...fields,
  });

/** Offer `n`: live, mintable, with every field the health counts. */
const offer = (n: number, fields: Row = {}): Row =>
  defined({
    _id: idOf(3, n),
    source: 'involve',
    offer_id: 400 + n,
    offer_name: `Synthetic Offer ${n}`,
    status: 'live',
    banner: `https://img.example.invalid/banner-${n}.png`,
    tracking_link: `https://track.example.invalid/${n}`,
    commission_store: 5,
    merchant_domains: [`shop${n}.example.invalid`],
    categories: 'Food',
    ...fields,
  });

type HealthRow = CatalogueHealth['health'][number];
const health = (counts: Partial<HealthRow>): HealthRow => ({
  _id: null,
  total: 0,
  live: 0,
  disabled: 0,
  missingBanner: 0,
  missingTrackingLink: 0,
  missingCommission: 0,
  mintableOffers: 0,
  missingMerchantDomains: 0,
  ...counts,
});

/** Favourite `n` of an offer, made at `createdAt`. */
const favourite = (n: number, offerRef: unknown, createdAt: unknown): Row =>
  defined({
    _id: idOf(4, n),
    offer_id: offerRef,
    user_id: memberId(n),
    createdAt,
  });

/** Point `n`: one point added for a check-in by member `n`, at noon on the 15th. */
const point = (n: number, fields: Row = {}): Row =>
  defined({
    _id: idOf(5, n),
    user_id: memberId(n),
    type: 'add',
    action: 'checkin',
    point: 1,
    createdAt: T(15),
    ...fields,
  });

export function describeDashboardEngagementPortContract(
  label: string,
  makeHarness: () => DashboardEngagementContractHarness,
): void {
  describe(`DashboardEngagementPort contract (${label})`, () => {
    const harness = makeHarness();
    const port = () => harness.port();

    beforeEach(async () => {
      await harness.reset();
    });

    describe('questCounts', () => {
      const counts = async (
        now: Date = NOW,
        window: DashboardEngagementWindow = WINDOW,
      ) => {
        const rows = await port().questCounts(now, window);
        expect(rows).toHaveLength(1);
        return rows[0];
      };

      it('answers five empty buckets when no quest is stored', async () => {
        await expect(counts()).resolves.toEqual(questCounts(0, 0, 0, 0, 0));
      });

      it('counts a quest live when it started by now and ends at or after it, both ends kept', async () => {
        await harness.store(
          'quests',
          // Starts and ends at now: live, neither scheduled nor ended.
          quest(1, { start_date: NOW, end_date: NOW }),
          // Starts a millisecond after now: scheduled, not live.
          quest(2, { start_date: T(15, 1), end_date: T(16) }),
          // Ended a millisecond before now: ended, not live.
          quest(3, { start_date: T(14), end_date: T(15, -1) }),
        );
        await expect(counts()).resolves.toEqual(questCounts(3, 1, 1, 1, 3));
      });

      it('counts a quest overlapping the window when it starts by its end and ends by its start, both ends kept', async () => {
        await harness.store(
          'quests',
          // Starts at the window's end.
          quest(1, { start_date: T(20), end_date: T(25) }),
          // Ends at the window's start.
          quest(2, { start_date: T(5), end_date: T(10) }),
          // Starts a millisecond after its end, ends inside the window's reach.
          quest(3, { start_date: T(20, 1), end_date: T(25) }),
          // Ends a millisecond before its start, starts before its end.
          quest(4, { start_date: T(5), end_date: T(10, -1) }),
        );
        await expect(counts()).resolves.toEqual(questCounts(4, 0, 2, 2, 2));
      });

      it('puts a quest whose start or end is not a stored date in no bucket but the total', async () => {
        await harness.store(
          'quests',
          quest(1, { start_date: TEXT_DATE, end_date: T(16) }),
          quest(2, { start_date: T(14), end_date: TEXT_DATE }),
          quest(3, { start_date: null, end_date: T(16) }),
          quest(4, { start_date: T(14) }),
          quest(5),
        );
        await expect(counts()).resolves.toEqual(questCounts(5, 0, 0, 0, 0));
      });

      it('reads the now and the window it is given', async () => {
        await harness.store(
          'quests',
          quest(1, { start_date: T(3), end_date: T(5) }),
        );
        await expect(counts(T(4), { from: T(1), to: T(2) })).resolves.toEqual(
          questCounts(1, 1, 0, 0, 0),
        );
        await expect(counts(T(6), { from: T(4), to: T(9) })).resolves.toEqual(
          questCounts(1, 0, 0, 1, 1),
        );
        await expect(counts(T(2), { from: T(5), to: T(9) })).resolves.toEqual(
          questCounts(1, 0, 1, 0, 1),
        );
      });
    });

    describe('clickInsights', () => {
      const clicks = async (window: DashboardEngagementWindow = WINDOW) => {
        const rows = await port().clickInsights(window);
        expect(rows).toHaveLength(1);
        return rows[0];
      };

      it('answers three empty lists when no click is in the window', async () => {
        await harness.store(
          'deeplinks',
          // One click a millisecond before the window, one a millisecond after.
          link(1, { click_date: [T(10, -1), T(20, 1)] }),
          link(2, { click_date: [] }),
          link(3),
          link(4, { click_date: null }),
        );
        await expect(clicks()).resolves.toEqual({
          timeSeries: [],
          summary: [],
          topOffers: [],
        });
      });

      it('counts each click in the window, both ends kept, and no click outside it', async () => {
        await harness.store(
          'deeplinks',
          link(1, {
            click_date: [T(10, -1), T(10), T(15), T(20), T(20, 1)],
          }),
        );
        await expect(clicks()).resolves.toEqual({
          timeSeries: [
            { _id: '2026-11-10', clicks: 1 },
            { _id: '2026-11-15', clicks: 1 },
            { _id: '2026-11-20', clicks: 1 },
          ],
          summary: [{ clicks: 3, uniqueUsers: 1, latestClickAt: T(20) }],
          topOffers: [
            {
              _id: { source: 'involve', offerId: 101, merchantId: 1 },
              clicks: 3,
              offerName: 'Unknown offer',
            },
          ],
        });
      });

      it('never counts a deeplink whose click_date is not a list, even one date in the window', async () => {
        await harness.store(
          'deeplinks',
          link(1, { click_date: T(15) }),
          link(2, { click_date: TEXT_DATE }),
          link(3, { click_date: [T(15)] }),
        );
        await expect(clicks()).resolves.toEqual({
          timeSeries: [{ _id: '2026-11-15', clicks: 1 }],
          summary: [{ clicks: 1, uniqueUsers: 1, latestClickAt: T(15) }],
          topOffers: [
            {
              _id: { source: 'involve', offerId: 103, merchantId: 3 },
              clicks: 1,
              offerName: 'Unknown offer',
            },
          ],
        });
      });

      it('counts the clicks of each Bangkok day, the earliest day first', async () => {
        await harness.store(
          'deeplinks',
          link(1, {
            // 17:00 UTC is midnight in Bangkok: the 13th there.
            click_date: [
              T(18),
              T(12, 12 * HOUR),
              T(12, 12 * HOUR - 1),
              T(18, HOUR),
            ],
          }),
        );
        const answer = await clicks();
        expect(answer.timeSeries).toEqual([
          { _id: '2026-11-12', clicks: 1 },
          { _id: '2026-11-13', clicks: 1 },
          { _id: '2026-11-18', clicks: 2 },
        ]);
      });

      it('counts each member once: a null member is one, a deeplink with no member none, and a store id and its text two', async () => {
        await harness.store(
          'deeplinks',
          link(1, { user_id: memberId(1), click_date: [T(11), T(12)] }),
          link(2, { user_id: memberId(1), click_date: [T(13)] }),
          link(3, { user_id: memberId(2), click_date: [T(14)] }),
          link(4, { user_id: null, click_date: [T(15)] }),
          link(5, { user_id: undefined, click_date: [T(16)] }),
          link(6, { user_id: hexOf(9, 2), click_date: [T(17)] }),
        );
        const answer = await clicks();
        expect(answer.summary).toEqual([
          { clicks: 7, uniqueUsers: 4, latestClickAt: T(17) },
        ]);
      });

      it('groups the top offers by partner in lower case, offer id and merchant id, the most clicks first, then by offer id, at most eight', async () => {
        const days = (n: number) =>
          Array.from({ length: n }, (_, i) => T(11, i * HOUR));
        await harness.store(
          'deeplinks',
          // Inserted from the last group to the first: no natural order helps.
          link(1, { offer_id: 207, merchant_id: 7, click_date: days(1) }),
          link(2, { offer_id: 206, merchant_id: 6, click_date: days(1) }),
          link(3, { offer_id: 204, merchant_id: 4, click_date: days(1) }),
          // The same offer as the 3-click group, another merchant.
          link(4, { offer_id: 203, merchant_id: 4, click_date: days(1) }),
          link(5, { offer_id: 210, merchant_id: 10, click_date: days(2) }),
          link(6, { offer_id: 205, merchant_id: 5, click_date: days(2) }),
          // The same offer and merchant as the 3-click group, another partner.
          link(7, {
            source: 'accesstrade',
            offer_id: 203,
            merchant_id: 3,
            click_date: days(2),
          }),
          link(8, { offer_id: 203, merchant_id: 3, click_date: days(3) }),
          // No partner and a null one are Involve's.
          link(9, {
            source: undefined,
            offer_id: 202,
            merchant_id: 2,
            click_date: days(1),
          }),
          link(10, {
            source: null,
            offer_id: 202,
            merchant_id: 2,
            click_date: days(1),
          }),
          link(11, { offer_id: 202, merchant_id: 2, click_date: days(2) }),
          // One partner, three spellings.
          link(12, {
            source: 'Optimise',
            offer_id: 201,
            merchant_id: 1,
            click_date: days(2),
          }),
          link(13, {
            source: 'OPTIMISE',
            offer_id: 201,
            merchant_id: 1,
            click_date: days(1),
          }),
          link(14, {
            source: 'optimise',
            offer_id: 201,
            merchant_id: 1,
            click_date: days(2),
          }),
        );
        const group = (
          source: string,
          offerId: number,
          merchantId: number,
          count: number,
        ) => ({
          _id: { source, offerId, merchantId },
          clicks: count,
          offerName: 'Unknown offer',
        });
        const answer = await clicks();
        expect(answer.topOffers).toEqual([
          group('optimise', 201, 1, 5),
          group('involve', 202, 2, 4),
          group('involve', 203, 3, 3),
          group('accesstrade', 203, 3, 2),
          group('involve', 205, 5, 2),
          group('involve', 210, 10, 2),
          group('involve', 203, 4, 1),
          group('involve', 204, 4, 1),
        ]);
        expect(answer.summary).toEqual([
          { clicks: 22, uniqueUsers: 14, latestClickAt: T(11, 2 * HOUR) },
        ]);
      });

      it('names each top offer by the offer of the same partner and offer id: its display name, else its name, else Unknown offer', async () => {
        await harness.store(
          'offers',
          // Of another offer id only: never joined.
          offer(9, { offer_id: 399, offer_name: 'Another offer 399' }),
          offer(1, {
            source: 'optimise',
            offer_id: 301,
            offer_name_display: 'Display 301',
            offer_name: 'Name 301',
          }),
          // No partner: Involve's.
          offer(2, {
            source: undefined,
            offer_id: 302,
            offer_name: 'Name 302',
          }),
          // A partner in upper case, and a null display name.
          offer(3, {
            source: 'INVOLVE',
            offer_id: 303,
            offer_name_display: null,
            offer_name: 'Name 303',
          }),
          // No name at all.
          offer(4, { offer_id: 304, offer_name: undefined }),
          // The same offer id, another partner: never joined.
          offer(5, {
            source: 'accesstrade',
            offer_id: 305,
            offer_name: 'Another partner 305',
          }),
        );
        const days = (n: number) =>
          Array.from({ length: n }, (_, i) => T(12, i * HOUR));
        await harness.store(
          'deeplinks',
          link(1, { source: 'Optimise', offer_id: 301, click_date: days(6) }),
          link(2, { offer_id: 302, click_date: days(5) }),
          link(3, { offer_id: 303, click_date: days(4) }),
          link(4, { offer_id: 304, click_date: days(3) }),
          link(5, { offer_id: 305, click_date: days(2) }),
          // No offer has this id.
          link(6, { offer_id: 306, click_date: days(1) }),
        );
        const answer = await clicks();
        expect(answer.topOffers).toEqual([
          {
            _id: { source: 'optimise', offerId: 301, merchantId: 1 },
            clicks: 6,
            offerName: 'Display 301',
          },
          {
            _id: { source: 'involve', offerId: 302, merchantId: 2 },
            clicks: 5,
            offerName: 'Name 302',
          },
          {
            _id: { source: 'involve', offerId: 303, merchantId: 3 },
            clicks: 4,
            offerName: 'Name 303',
          },
          {
            _id: { source: 'involve', offerId: 304, merchantId: 4 },
            clicks: 3,
            offerName: 'Unknown offer',
          },
          {
            _id: { source: 'involve', offerId: 305, merchantId: 5 },
            clicks: 2,
            offerName: 'Unknown offer',
          },
          {
            _id: { source: 'involve', offerId: 306, merchantId: 6 },
            clicks: 1,
            offerName: 'Unknown offer',
          },
        ]);
      });

      it('reads the window it is given', async () => {
        await harness.store(
          'deeplinks',
          link(1, { click_date: [T(3), T(15)] }),
        );
        const answer = await clicks({ from: T(1), to: T(5) });
        expect(answer.summary).toEqual([
          { clicks: 1, uniqueUsers: 1, latestClickAt: T(3) },
        ]);
      });
    });

    describe('catalogueHealth', () => {
      const catalogue = async () => {
        const rows = await port().catalogueHealth();
        expect(rows).toHaveLength(1);
        return rows[0];
      };

      it('answers four empty lists when no offer is stored', async () => {
        await expect(catalogue()).resolves.toEqual({
          health: [],
          sources: [],
          categories: [],
          media: [],
        });
      });

      it('counts every offer, live unless its disabled is true', async () => {
        await harness.store(
          'offers',
          offer(1),
          offer(2, { disabled: false }),
          offer(3, { disabled: null }),
          offer(4, { disabled: true }),
          // Text is not true.
          offer(5, { disabled: 'true' }),
        );
        const answer = await catalogue();
        expect(answer.health).toEqual([
          health({ total: 5, live: 4, disabled: 1, mintableOffers: 4 }),
        ]);
      });

      it('counts a live offer with no banner, missing, null or empty, and never a disabled one', async () => {
        await harness.store(
          'offers',
          offer(1, { banner: undefined }),
          offer(2, { banner: null }),
          offer(3, { banner: '' }),
          offer(4),
          offer(5, { banner: '', disabled: true }),
        );
        const answer = await catalogue();
        expect(answer.health).toEqual([
          health({
            total: 5,
            live: 4,
            disabled: 1,
            missingBanner: 3,
            mintableOffers: 4,
          }),
        ]);
      });

      it('counts a live offer with no tracking link, missing, null or empty, and never a disabled one', async () => {
        await harness.store(
          'offers',
          offer(1, { tracking_link: undefined }),
          offer(2, { tracking_link: null }),
          offer(3, { tracking_link: '' }),
          offer(4),
          offer(5, { tracking_link: '', disabled: true }),
        );
        const answer = await catalogue();
        expect(answer.health).toEqual([
          health({
            total: 5,
            live: 4,
            disabled: 1,
            missingTrackingLink: 3,
            mintableOffers: 4,
          }),
        ]);
      });

      it('counts a live offer whose commission is not a stored number, of each kind, and never a disabled one', async () => {
        await harness.store(
          'offers',
          // A number of each kind the store keeps: an int, a double, a long
          // and a decimal.
          offer(1, { commission_store: 5 }),
          offer(2, { commission_store: 5.5 }),
          offer(3, { commission_store: long(6) }),
          offer(4, { commission_store: decimal('7.5') }),
          // Not a stored number: text (even text that spells one), null,
          // missing.
          offer(5, { commission_store: 'abc' }),
          offer(6, { commission_store: '5' }),
          offer(7, { commission_store: null }),
          offer(8, { commission_store: undefined }),
          offer(9, { commission_store: undefined, disabled: true }),
        );
        const answer = await catalogue();
        expect(answer.health).toEqual([
          health({
            total: 9,
            live: 8,
            disabled: 1,
            missingCommission: 4,
            mintableOffers: 8,
          }),
        ]);
      });

      it('counts the mintable offers, and leaves out each offer the mint refuses, at both counts', async () => {
        await harness.store(
          'offers',
          offer(1),
          // Mintable all the same: no status, a status in another case, an
          // available partner, cashback allowed or not set.
          offer(2, { status: undefined }),
          offer(3, { status: 'REJECTED' }),
          offer(4, { partner_availability: 'available' }),
          offer(5, { cashback_allowed: true }),
          offer(6, { cashback_allowed: null }),
          // Mintable, with no reviewed domain.
          offer(7, { merchant_domains: [] }),
          // Each refused one way alone, and with no reviewed domain, so it
          // would count at both counts but for that way.
          offer(11, { disabled: true, merchant_domains: [] }),
          offer(12, { status: 'pending_review', merchant_domains: [] }),
          offer(13, { status: 'rejected', merchant_domains: [] }),
          offer(14, {
            partner_availability: 'unavailable',
            merchant_domains: [],
          }),
          offer(15, { cashback_allowed: false, merchant_domains: [] }),
        );
        const answer = await catalogue();
        expect(answer.health).toEqual([
          health({
            total: 12,
            live: 11,
            disabled: 1,
            mintableOffers: 7,
            missingMerchantDomains: 1,
          }),
        ]);
      });

      it('counts a mintable offer with no reviewed merchant domain: no list, no text, or only blank text', async () => {
        await harness.store(
          'offers',
          offer(1, { merchant_domains: undefined }),
          offer(2, { merchant_domains: [] }),
          // A domain that is not in a list is not read.
          offer(3, { merchant_domains: 'shop3.example.invalid' }),
          offer(4, { merchant_domains: ['   ', 5, null] }),
          // Reviewed: text that is not blank once trimmed.
          offer(5, { merchant_domains: ['  shop5.example.invalid  '] }),
          offer(6, { merchant_domains: ['', 'shop6.example.invalid'] }),
          offer(7),
        );
        const answer = await catalogue();
        expect(answer.health).toEqual([
          health({
            total: 7,
            live: 7,
            mintableOffers: 7,
            missingMerchantDomains: 4,
          }),
        ]);
      });

      it('counts every offer and the live ones per partner, the most live first, then by partner', async () => {
        await harness.store(
          'offers',
          offer(9, { source: 'impact' }),
          offer(8, { source: 'accesstrade', disabled: true }),
          offer(7, { source: 'accesstrade' }),
          offer(6, { source: 'OPTIMISE' }),
          offer(5, { source: 'optimise' }),
          offer(4, { source: 'Optimise' }),
          offer(3, { source: null, disabled: true }),
          offer(2, { source: undefined }),
          offer(1),
        );
        const answer = await catalogue();
        expect(answer.sources).toEqual([
          { _id: 'optimise', total: 3, live: 3 },
          { _id: 'involve', total: 3, live: 2 },
          { _id: 'accesstrade', total: 2, live: 1 },
          { _id: 'impact', total: 1, live: 1 },
        ]);
      });

      it('counts every offer and the live ones per category as stored, the most live first, then by category, at most eight', async () => {
        await harness.store(
          'offers',
          // Inserted from the last group to the first.
          offer(14, { categories: 'food' }),
          offer(13, { categories: 'Travel', disabled: true }),
          offer(12, { categories: 'Travel' }),
          offer(11, { categories: 'A5' }),
          offer(10, { categories: 'A4' }),
          offer(9, { categories: 'A3' }),
          offer(8, { categories: 'A2' }),
          offer(7, { categories: 'A1' }),
          offer(6, { categories: null }),
          offer(5, { categories: undefined }),
          offer(3, { categories: 'Food' }),
          offer(2, { categories: 'Food' }),
          offer(1, { categories: 'Food' }),
        );
        const answer = await catalogue();
        expect(answer.categories).toEqual([
          { _id: 'Food', total: 3, live: 3 },
          { _id: 'Uncategorized', total: 2, live: 2 },
          { _id: 'A1', total: 1, live: 1 },
          { _id: 'A2', total: 1, live: 1 },
          { _id: 'A3', total: 1, live: 1 },
          { _id: 'A4', total: 1, live: 1 },
          { _id: 'A5', total: 1, live: 1 },
          // `food` ties with it and sorts after it: left out by the cap.
          { _id: 'Travel', total: 2, live: 1 },
        ]);
      });

      it('answers the six image fields of each live offer as stored, and no other field', async () => {
        await harness.store(
          'offers',
          offer(1, {
            logo_desktop: 'https://img.example.invalid/d1.png',
            logo_mobile: 'https://img.example.invalid/m1.png',
            logo_circle: 'https://img.example.invalid/c1.png',
            logo: 'https://img.example.invalid/l1.png',
            banner: 'https://img.example.invalid/b1.png',
            banner_mobile: 'https://img.example.invalid/bm1.png',
          }),
          offer(2, { banner: undefined }),
          offer(3, {
            disabled: true,
            logo: 'https://img.example.invalid/l3.png',
          }),
          offer(4, {
            disabled: null,
            banner: undefined,
            logo: 'https://img.example.invalid/l4.png',
          }),
          offer(5, { banner: undefined, logo_circle: null }),
        );
        const answer = await catalogue();
        expect(sorted(answer.media)).toEqual(
          sorted([
            {
              logo_desktop: 'https://img.example.invalid/d1.png',
              logo_mobile: 'https://img.example.invalid/m1.png',
              logo_circle: 'https://img.example.invalid/c1.png',
              logo: 'https://img.example.invalid/l1.png',
              banner: 'https://img.example.invalid/b1.png',
              banner_mobile: 'https://img.example.invalid/bm1.png',
            },
            {},
            { logo: 'https://img.example.invalid/l4.png' },
            { logo_circle: null },
          ]),
        );
      });
    });

    describe('topFavourites', () => {
      it('answers no row when nothing is favourited in the window', async () => {
        await harness.store(
          'favoriteOffers',
          favourite(1, idOf(3, 1), T(10, -1)),
          favourite(2, idOf(3, 1), T(20, 1)),
          favourite(3, idOf(3, 1), TEXT_DATE),
          favourite(4, idOf(3, 1), undefined),
        );
        await expect(port().topFavourites(WINDOW)).resolves.toEqual([]);
      });

      it('counts the favourites of each offer made in the window, both ends kept', async () => {
        await harness.store(
          'offers',
          offer(1, { offer_name_display: 'Display 1' }),
        );
        await harness.store(
          'favoriteOffers',
          favourite(1, idOf(3, 1), T(10)),
          favourite(2, idOf(3, 1), T(15)),
          favourite(3, idOf(3, 1), T(20)),
          favourite(4, idOf(3, 1), T(10, -1)),
          favourite(5, idOf(3, 1), T(20, 1)),
          favourite(6, idOf(3, 1), TEXT_DATE),
          favourite(7, idOf(3, 1), undefined),
        );
        await expect(port().topFavourites(WINDOW)).resolves.toEqual([
          { offerId: hexOf(3, 1), favorites: 3, offerName: 'Display 1' },
        ]);
      });

      it('lists at most eight offers, the most favourites first, then by offer id', async () => {
        const counts: Array<[number, number]> = [
          [8, 1],
          [7, 1],
          [6, 1],
          [4, 1],
          [2, 1],
          [5, 2],
          [3, 2],
          [1, 2],
          [9, 3],
          [10, 4],
        ];
        await harness.store(
          'offers',
          ...counts.map(([n]) => offer(n, { offer_name: `Offer ${n}` })),
        );
        let made = 0;
        await harness.store(
          'favoriteOffers',
          ...counts.flatMap(([n, count]) =>
            Array.from({ length: count }, () => {
              made += 1;
              return favourite(made, idOf(3, n), T(12, made * HOUR));
            }),
          ),
        );
        const row = (n: number, favorites: number) => ({
          offerId: hexOf(3, n),
          favorites,
          offerName: `Offer ${n}`,
        });
        await expect(port().topFavourites(WINDOW)).resolves.toEqual([
          row(10, 4),
          row(9, 3),
          row(1, 2),
          row(3, 2),
          row(5, 2),
          row(2, 1),
          row(4, 1),
          // 7 and 8 tie with 6 and sort after it: left out by the cap.
          row(6, 1),
        ]);
      });

      it("names each offer by its display name, else its name, else Unknown offer, joined on the offer's own id", async () => {
        await harness.store(
          'offers',
          offer(1, { offer_name_display: 'Display 1', offer_name: 'Name 1' }),
          offer(2, { offer_name: 'Name 2' }),
          offer(3, { offer_name_display: null, offer_name: 'Name 3' }),
          offer(4, { offer_name: undefined }),
        );
        const favourites: Row[] = [];
        const add = (offerNo: number, count: number) => {
          for (let i = 0; i < count; i += 1) {
            const n = favourites.length + 1;
            favourites.push(favourite(n, idOf(3, offerNo), T(12, n * HOUR)));
          }
        };
        add(1, 5);
        add(2, 4);
        add(3, 3);
        add(4, 2);
        // No offer 5 is stored.
        add(5, 1);
        await harness.store('favoriteOffers', ...favourites);
        await expect(port().topFavourites(WINDOW)).resolves.toEqual([
          { offerId: hexOf(3, 1), favorites: 5, offerName: 'Display 1' },
          { offerId: hexOf(3, 2), favorites: 4, offerName: 'Name 2' },
          { offerId: hexOf(3, 3), favorites: 3, offerName: 'Name 3' },
          { offerId: hexOf(3, 4), favorites: 2, offerName: 'Unknown offer' },
          { offerId: hexOf(3, 5), favorites: 1, offerName: 'Unknown offer' },
        ]);
      });

      it('answers a store id as its hex text, text as it is, and null for favourites with no offer id', async () => {
        await harness.store(
          'offers',
          offer(1, { offer_name_display: 'Display 1' }),
        );
        await harness.store(
          'favoriteOffers',
          favourite(1, idOf(3, 1), T(11)),
          favourite(2, idOf(3, 1), T(12)),
          favourite(3, idOf(3, 1), T(13)),
          favourite(4, null, T(14)),
          favourite(5, undefined, T(15)),
          // The same id as text: a value of its own, which joins no offer.
          favourite(6, hexOf(3, 1), T(16)),
        );
        await expect(port().topFavourites(WINDOW)).resolves.toEqual([
          { offerId: hexOf(3, 1), favorites: 3, offerName: 'Display 1' },
          { offerId: null, favorites: 2, offerName: 'Unknown offer' },
          { offerId: hexOf(3, 1), favorites: 1, offerName: 'Unknown offer' },
        ]);
      });

      it('reads the window it is given', async () => {
        await harness.store(
          'favoriteOffers',
          favourite(1, idOf(3, 1), T(3)),
          favourite(2, idOf(3, 1), T(15)),
        );
        await expect(
          port().topFavourites({ from: T(1), to: T(5) }),
        ).resolves.toEqual([
          { offerId: hexOf(3, 1), favorites: 1, offerName: 'Unknown offer' },
        ]);
      });
    });

    describe('rewardInsights', () => {
      const rewards = async (window: DashboardEngagementWindow = WINDOW) => {
        const rows = await port().rewardInsights(window);
        expect(rows).toHaveLength(1);
        return rows[0];
      };

      it('answers three empty lists when no point is made in the window', async () => {
        await harness.store(
          'points',
          point(1, { createdAt: T(10, -1) }),
          point(2, { createdAt: T(20, 1) }),
          point(3, { createdAt: TEXT_DATE }),
          point(4, { createdAt: undefined }),
          point(5, { type: 'remove', createdAt: T(20, 1) }),
        );
        await expect(rewards()).resolves.toEqual({
          summary: [],
          byCategory: [],
          revoked: [],
        });
      });

      it('adds the points made in the window, both ends kept', async () => {
        await harness.store(
          'points',
          point(1, { createdAt: T(10), point: 1 }),
          point(2, { createdAt: T(15), point: 2 }),
          point(3, { createdAt: T(20), point: 4 }),
          point(4, { createdAt: T(10, -1), point: 8 }),
          point(5, { createdAt: T(20, 1), point: 16 }),
          point(6, { createdAt: TEXT_DATE, point: 32 }),
          point(7, { type: 'remove', createdAt: T(10), point: 64 }),
          point(8, { type: 'remove', createdAt: T(20), point: 128 }),
          point(9, { type: 'remove', createdAt: T(10, -1), point: 256 }),
          point(10, { type: 'remove', createdAt: T(20, 1), point: 512 }),
        );
        await expect(rewards()).resolves.toEqual({
          summary: [{ events: 3, pointsIssued: 7, uniqueEarners: 3 }],
          byCategory: [{ _id: 'other', events: 3, pointsIssued: 7 }],
          revoked: [{ _id: null, events: 2, points: 192 }],
        });
      });

      it('reads each point value as a number at every sum, never cut or rounded', async () => {
        await harness.store(
          'points',
          point(1, { point: 3 }),
          point(2, { point: 10.5 }),
          point(3, { point: decimal('2.25') }),
          point(4, { point: '7.5' }),
          point(5, { point: 'abc' }),
          point(6, { point: null }),
          point(7, { point: undefined }),
          point(8, { point: true }),
          point(9, { point: false }),
          point(10, { point: long(4) }),
          // A date is read as its milliseconds; an id, a list and a document
          // as 0.
          point(17, { point: new Date(1_000) }),
          point(18, { point: memberId(18) }),
          point(19, { point: [1] }),
          point(20, { point: { n: 1 } }),
          point(11, { type: 'remove', point: '1.25' }),
          point(12, { type: 'remove', point: decimal('0.5') }),
          point(13, { type: 'remove', point: 'x' }),
          point(14, { type: 'remove', point: true }),
          point(15, { type: 'remove', point: null }),
          point(16, { type: 'remove', point: 2 }),
        );
        await expect(rewards()).resolves.toEqual({
          summary: [{ events: 14, pointsIssued: 1_028.25, uniqueEarners: 14 }],
          byCategory: [{ _id: 'other', events: 14, pointsIssued: 1_028.25 }],
          revoked: [{ _id: null, events: 6, points: 4.75 }],
        });
      });

      it('counts each earner once: a null member is one, a point with no member none, and a store id and its text two', async () => {
        const supportsNullOrMissing =
          harness.supportsNullOrMissingPointsUserId !== false;
        await harness.store(
          'points',
          point(1, { user_id: memberId(1) }),
          point(2, { user_id: memberId(1) }),
          point(3, { user_id: memberId(2) }),
          ...(supportsNullOrMissing
            ? [point(4, { user_id: null }), point(5, { user_id: undefined })]
            : []),
          point(6, { user_id: hexOf(9, 2) }),
          // Removed: not an earner.
          point(7, { type: 'remove', user_id: memberId(3) }),
        );
        const answer = await rewards();
        expect(answer.summary).toEqual([
          {
            events: supportsNullOrMissing ? 6 : 4,
            pointsIssued: supportsNullOrMissing ? 6 : 4,
            uniqueEarners: supportsNullOrMissing ? 4 : 3,
          },
        ]);
      });

      it('puts each added point in its category, the most first, then by category', async () => {
        await harness.store(
          'points',
          point(1, { action: 'purchase', point: 1 }),
          point(2, { action: 'purchase_balance_only', point: 2 }),
          point(3, { action: 'reward_quest_social:fb', point: 4 }),
          point(4, { action: 'reward_quest_social:', point: 8 }),
          point(5, { action: 'checkin', point: 16 }),
          // Other: not exactly a purchase action, or not text that starts
          // with `reward_quest_social:`.
          point(6, { action: 'Purchase', point: 32 }),
          point(7, { action: 'x reward_quest_social:fb', point: 64 }),
          point(8, { action: 'reward_quest_social', point: 128 }),
          point(9, { action: 'REWARD_QUEST_SOCIAL:fb', point: 256 }),
          point(10, { action: undefined, point: 512 }),
          point(11, { action: null, point: 1024 }),
          point(12, { action: 'purchase ', point: 2048 }),
          // Removed: in no category.
          point(13, { type: 'remove', action: 'purchase', point: 4096 }),
          point(14, {
            type: 'remove',
            action: 'reward_quest_social:fb',
            point: 8192,
          }),
        );
        await expect(rewards()).resolves.toEqual({
          summary: [{ events: 12, pointsIssued: 4095, uniqueEarners: 12 }],
          byCategory: [
            { _id: 'other', events: 8, pointsIssued: 4080 },
            { _id: 'purchase', events: 2, pointsIssued: 3 },
            { _id: 'social', events: 2, pointsIssued: 12 },
          ],
          revoked: [{ _id: null, events: 2, points: 12288 }],
        });
      });

      it('counts only points added as added and only points removed as removed, each type exactly', async () => {
        await harness.store(
          'points',
          point(1, { type: 'add', point: 1 }),
          point(2, { type: 'remove', point: 2 }),
          point(3, { type: 'remove', point: 4 }),
          point(4, { type: 'Add', point: 8 }),
          point(5, { type: 'REMOVE', point: 16 }),
          point(6, { type: 'hold', point: 32 }),
          point(7, { type: undefined, point: 64 }),
          point(8, { type: null, point: 128 }),
        );
        await expect(rewards()).resolves.toEqual({
          summary: [{ events: 1, pointsIssued: 1, uniqueEarners: 1 }],
          byCategory: [{ _id: 'other', events: 1, pointsIssued: 1 }],
          revoked: [{ _id: null, events: 2, points: 6 }],
        });
      });

      it('reads the window it is given', async () => {
        await harness.store(
          'points',
          point(1, { createdAt: T(3), point: 1 }),
          point(2, { createdAt: T(15), point: 2 }),
        );
        const answer = await rewards({ from: T(1), to: T(5) });
        expect(answer.summary).toEqual([
          { events: 1, pointsIssued: 1, uniqueEarners: 1 },
        ]);
      });
    });

    it('answers no store type in any read', async () => {
      await harness.store(
        'quests',
        quest(1, { start_date: T(14), end_date: T(16) }),
      );
      await harness.store(
        'offers',
        offer(1, { offer_id: 101, offer_name_display: 'Display 1' }),
      );
      await harness.store('deeplinks', link(1, { click_date: [T(15)] }));
      await harness.store('favoriteOffers', favourite(1, idOf(3, 1), T(15)));
      await harness.store('points', point(1, { point: long(2) }));
      const answers = await Promise.all([
        port().questCounts(NOW, WINDOW),
        port().clickInsights(WINDOW),
        port().catalogueHealth(),
        port().topFavourites(WINDOW),
        port().rewardInsights(WINDOW),
      ]);
      const storeTypes: string[] = [];
      const walk = (value: unknown, at: string) => {
        if (value === null || typeof value !== 'object') return;
        if (value instanceof Date) return;
        const tag = (value as { _bsontype?: unknown })._bsontype;
        if (tag !== undefined) {
          storeTypes.push(`${at}: ${String(tag)}`);
          return;
        }
        for (const [key, inner] of Object.entries(value)) {
          walk(inner, `${at}.${key}`);
        }
      };
      walk(answers, 'answers');
      expect(storeTypes).toEqual([]);
      expect(answers[3]).toEqual([
        { offerId: hexOf(3, 1), favorites: 1, offerName: 'Display 1' },
      ]);
    });

    describe('a store that is down', () => {
      const broken = () => harness.brokenPort();
      it.each([
        [
          'questCounts',
          (p: DashboardEngagementPort) => p.questCounts(NOW, WINDOW),
        ],
        [
          'clickInsights',
          (p: DashboardEngagementPort) => p.clickInsights(WINDOW),
        ],
        [
          'catalogueHealth',
          (p: DashboardEngagementPort) => p.catalogueHealth(),
        ],
        [
          'topFavourites',
          (p: DashboardEngagementPort) => p.topFavourites(WINDOW),
        ],
        [
          'rewardInsights',
          (p: DashboardEngagementPort) => p.rewardInsights(WINDOW),
        ],
      ])('%s rejects, never answers nothing', async (_name, read) => {
        await expect(read(broken())).rejects.toBeDefined();
      });
    });
  });
}
