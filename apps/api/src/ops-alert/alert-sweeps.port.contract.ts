import { inspect } from 'node:util';

import { MEMBER_CLAIM_ATTRIBUTION_SOURCE } from 'src/involve/claim-attach-unattributed';
import {
  expectExactPortRow,
  expectPlainRow,
} from 'src/test-support/mongo-port-contract';

import type {
  AlertSweepsPort,
  UntaggedOrderDayBucket,
} from './alert-sweeps.port';

/**
 * The contract every `AlertSweepsPort` adapter keeps (#6401 Part 7). The
 * MongoDB adapter runs it now; a Postgres adapter runs the same suite.
 *
 * Every filter predicate has a decoy: a row that meets every other condition
 * and differs in that one alone. Every value of a list a read or a stamp
 * takes has a row of its own that it alone can match, and every limit is
 * shown with one more qualifying row than it allows, inserted in an order that
 * is not the sorted one. Each stamp is shown on the rows it lists and on rows
 * it must leave exactly as they were, and an empty list is shown on the same
 * rows. A store failure rejects with an error whose message is not the
 * unfinished-port sentinel, so the red run, which points the port at a stub
 * that throws it, fails on the assertion. Data is synthetic.
 */
const UNBUILT_PORT_SENTINEL = 'alert-sweeps port is not built';

type Row = Record<string, unknown>;

export interface AlertSweepsContractHarness {
  port(): AlertSweepsPort;
  reset(): Promise<void>;
  /**
   * Offers, written outside the port. `_id` and `brand_id` are 24-digit hex
   * text here, and the harness stores each in the store's own id kind. A key a
   * row lacks is absent, never null.
   */
  storeOffers(rows: Row[]): Promise<void>;
  /** Reservations, written outside the port. `_id` stays text, `user_id` is hex text. */
  storeReservations(rows: Row[]): Promise<void>;
  /** Conversions, written outside the port. `_id` and `user_id` are hex text. */
  storeConversions(rows: Row[]): Promise<void>;
  /** Every offer as stored, read outside the port, with its ids as hex text. */
  storedOffers(): Promise<Row[]>;
  /** Every reservation as stored, read outside the port, with `user_id` as hex text. */
  storedReservations(): Promise<Row[]>;
  /** A port over a store whose every read and write fails. */
  brokenPort(): AlertSweepsPort;
  /** False on PostgreSQL where `conversions.offer_id` is `NOT NULL`. */
  supportsMissingConversionOfferId?: boolean;
  /** False on PostgreSQL where `conversions.offer_name` is `NOT NULL`. */
  supportsMissingConversionOfferName?: boolean;
}

/** A 24-digit hex id, the text of an offer, brand or member id. */
const hex = (n: number): string => `6551e${String(n).padStart(19, '0')}`;

const STAMPED = new Date('2026-11-01T00:00:00.000Z');
const AT = new Date('2026-11-15T05:00:00.000Z');
/** The reservation cutoff: Sunday 15 Nov 2026, 11:45 in Bangkok. */
const CUTOFF = new Date('2026-11-15T04:45:00.000Z');

/** `base` with `over` on top, and the keys in `omit` removed so they are absent. */
function row(base: Row, over: Row = {}, omit: string[] = []): Row {
  const merged = { ...base, ...over };
  for (const key of omit) delete merged[key];
  return merged;
}

/** A day of November 2026, at 05:00 UTC. */
const day = (d: number): Date => new Date(Date.UTC(2026, 10, d, 5));

/** A pending-review offer. Offer `n` was created on day 1 + n, so a higher `n` is newer. */
const offer = (n: number, over: Row = {}, omit: string[] = []): Row =>
  row(
    {
      _id: hex(n),
      offer_id: 1000 + n,
      merchant_id: 500 + n,
      offer_name: `Shop ${n}`,
      offer_name_display: `Shop ${n} Display`,
      source: 'involve',
      status: 'pending_review',
      createdAt: day(1 + n),
      updatedAt: day(1 + n),
    },
    over,
    omit,
  );

/** A reservation whose provider call started and whose lease ended at 03:0n UTC. */
const reservation = (n: number, over: Row = {}, omit: string[] = []): Row =>
  row(
    {
      _id: `res-${n}`,
      source: 'involve',
      user_id: hex(900 + n),
      offer_id: 1000 + n,
      merchant_id: 500 + n,
      destination_hash: `hash-${n}`,
      destination_url: `https://shop.test/${n}`,
      status: 'provider_started',
      owner_token: `owner-${n}`,
      attempt_token: `attempt-${n}`,
      lease_expires_at: new Date(Date.UTC(2026, 10, 15, 3, n)),
      created_at: new Date('2026-11-15T02:00:00.000Z'),
      updated_at: new Date('2026-11-15T02:00:00.000Z'),
    },
    over,
    omit,
  );

/** A partner order that names no member and carries no member tag. */
const conversion = (n: number, over: Row = {}, omit: string[] = []): Row =>
  row(
    {
      _id: hex(300 + n),
      source: 'involve',
      offer_id: 5030,
      offer_name: 'Lazada Talent',
      aff_sub1: 'guest',
      datetime_conversion: new Date('2026-11-12T05:00:00.000Z'),
    },
    over,
    omit,
  );

/** The week of 9 to 15 Nov 2026 on the Bangkok calendar: `[FROM, TO)`. */
const FROM = new Date('2026-11-08T17:00:00.000Z');
const TO = new Date('2026-11-15T17:00:00.000Z');

async function expectStoreFailure(run: () => Promise<unknown>): Promise<void> {
  const pending = run();
  await expect(pending).rejects.toBeInstanceOf(Error);
  await pending.catch((caught: unknown) => {
    expect(caught).toBeInstanceOf(Error);
    expect(caught).not.toBeInstanceOf(TypeError);
    expect((caught as Error).message).not.toContain(UNBUILT_PORT_SENTINEL);
  });
}

const idsOf = (rows: Array<{ _id: string }>): string[] =>
  rows.map((found) => found._id);

const byId = (rows: Row[]): Record<string, Row> =>
  Object.fromEntries(rows.map((stored) => [String(stored._id), stored]));

/** `stored` without the named keys. */
function without(stored: Row | undefined, keys: string[]): Row {
  const copy = { ...stored };
  for (const key of keys) delete copy[key];
  return copy;
}

/** Name rows in a fixed order, so a test does not depend on the store's order. */
function sortedByOffer<T extends { offer_id: number; source?: string }>(
  rows: T[],
): T[] {
  return [...rows].sort(
    (a, b) =>
      a.offer_id - b.offer_id ||
      String(a.source ?? '').localeCompare(String(b.source ?? '')) ||
      JSON.stringify(a).localeCompare(JSON.stringify(b)),
  );
}

/** The buckets as plain values in a fixed order, a missing key read as null. */
function dayView(buckets: UntaggedOrderDayBucket[]) {
  return buckets
    .map((bucket) => ({
      day: bucket._id.day ?? null,
      source: bucket._id.source ?? null,
      offer_id: bucket._id.offer_id ?? null,
      count: Number(bucket.count),
      offer_name: bucket.offer_name ?? null,
    }))
    .sort(
      (a, b) =>
        String(a.day).localeCompare(String(b.day)) ||
        String(a.source).localeCompare(String(b.source)) ||
        Number(a.offer_id) - Number(b.offer_id),
    );
}

export function describeAlertSweepsPortContract(
  name: string,
  harness: () => AlertSweepsContractHarness,
): void {
  describe(`AlertSweepsPort contract: ${name}`, () => {
    let h: AlertSweepsContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    describe('pendingReviewOffers', () => {
      it('returns a pending offer with no stamp: its id as text and the two name fields it has, nothing else', async () => {
        await h.storeOffers([
          offer(1),
          offer(2, {}, ['offer_name_display']),
          offer(3, {}, ['offer_name', 'offer_name_display']),
        ]);

        const found = await h.port().pendingReviewOffers(10);

        expectPlainRow(found);
        expect(found).toHaveLength(3);
        const rows = byId(found);
        expectExactPortRow(rows[hex(1)], [
          '_id',
          'offer_name',
          'offer_name_display',
        ]);
        expectExactPortRow(rows[hex(2)], ['_id', 'offer_name']);
        expectExactPortRow(rows[hex(3)], ['_id']);
        expect(rows[hex(1)]).toEqual({
          _id: hex(1),
          offer_name: 'Shop 1',
          offer_name_display: 'Shop 1 Display',
        });
        expect(rows[hex(2)]).toEqual({ _id: hex(2), offer_name: 'Shop 2' });
      });

      it('leaves out an offer in another status', async () => {
        await h.storeOffers([
          offer(1, { status: 'approved' }),
          offer(2, { status: 'rejected' }),
          offer(3),
        ]);

        expect(idsOf(await h.port().pendingReviewOffers(10))).toEqual([hex(3)]);
      });

      it('leaves out an offer that already carries a stamp', async () => {
        await h.storeOffers([offer(1, { ops_alerted_at: STAMPED }), offer(2)]);

        expect(idsOf(await h.port().pendingReviewOffers(10))).toEqual([hex(2)]);
      });

      it('returns the newest `limit` offers, newest first, and leaves the older one out', async () => {
        // Four qualify for a limit of three, inserted in an order that is
        // neither the sorted one nor its reverse. Two rows newer than all of
        // them are out for one reason each, so the limit counts only
        // offers that qualify.
        await h.storeOffers([
          offer(3, { createdAt: day(12) }),
          offer(5, { createdAt: day(14) }),
          offer(1, { createdAt: day(10) }),
          offer(4, { createdAt: day(13) }),
          offer(6, { createdAt: day(20), ops_alerted_at: STAMPED }),
          offer(7, { createdAt: day(19), status: 'approved' }),
        ]);

        const found = await h.port().pendingReviewOffers(3);

        expect(idsOf(found)).toEqual([hex(5), hex(4), hex(3)]);
      });

      it('answers an empty list when nothing is waiting', async () => {
        await expect(h.port().pendingReviewOffers(10)).resolves.toEqual([]);
        await h.storeOffers([offer(1, { status: 'approved' })]);
        await expect(h.port().pendingReviewOffers(10)).resolves.toEqual([]);
      });
    });

    describe('stampOffersAlerted', () => {
      /** Offers 5 to 7 are not listed: an unstamped one, one in another status and a stamped one. */
      const seed = (): Row[] => [
        offer(5),
        offer(6, { status: 'approved' }),
        offer(7, { ops_alerted_at: STAMPED }),
        offer(1),
        offer(2),
        offer(3, { status: 'approved' }),
        offer(4, { ops_alerted_at: STAMPED }),
      ];
      const LISTED = [hex(1), hex(2), hex(3), hex(4)];
      const NOT_LISTED = [hex(5), hex(6), hex(7)];

      it('stamps every listed offer with the given time, whatever its status or earlier stamp, and no other offer', async () => {
        await h.storeOffers(seed());
        const before = byId(await h.storedOffers());

        await expect(
          h.port().stampOffersAlerted(LISTED, AT),
        ).resolves.toBeUndefined();

        const after = byId(await h.storedOffers());
        for (const id of LISTED) {
          expect(after[id]?.ops_alerted_at).toEqual(AT);
        }
        for (const id of NOT_LISTED) {
          expect(after[id]).toEqual(before[id]);
        }
      });

      it('sets the stamp and no other field of a listed offer, apart from the store modification time', async () => {
        await h.storeOffers(seed());
        const before = byId(await h.storedOffers());

        await h.port().stampOffersAlerted(LISTED, AT);

        const after = byId(await h.storedOffers());
        for (const id of LISTED) {
          expect(without(after[id], ['ops_alerted_at', 'updatedAt'])).toEqual(
            without(before[id], ['ops_alerted_at', 'updatedAt']),
          );
        }
      });

      it('an empty list stamps nothing and leaves every offer exactly as it was', async () => {
        await h.storeOffers(seed());
        const before = await h.storedOffers();

        await expect(
          h.port().stampOffersAlerted([], AT),
        ).resolves.toBeUndefined();

        expect(await h.storedOffers()).toEqual(before);
      });

      it('ignores an id that no offer has', async () => {
        await h.storeOffers(seed());
        const before = byId(await h.storedOffers());

        await h.port().stampOffersAlerted([hex(99), hex(1)], AT);

        const after = byId(await h.storedOffers());
        expect(after[hex(1)]?.ops_alerted_at).toEqual(AT);
        expect(Object.keys(after)).toEqual(Object.keys(before));
        for (const id of [...NOT_LISTED, hex(2), hex(3)]) {
          expect(after[id]).toEqual(before[id]);
        }
      });
    });

    describe('stuckMintReservations', () => {
      it('returns each stuck reservation with its id, offer id, lease end and the member id as text, nothing else', async () => {
        await h.storeReservations([
          reservation(1),
          reservation(2, {}, ['user_id']),
        ]);

        const found = await h.port().stuckMintReservations(CUTOFF, 10);

        expectPlainRow(found);
        expect(found).toHaveLength(2);
        expectExactPortRow(found[0], [
          '_id',
          'offer_id',
          'user_id',
          'lease_expires_at',
        ]);
        expectExactPortRow(found[1], ['_id', 'offer_id', 'lease_expires_at']);
        expect(found[0]).toEqual({
          _id: 'res-1',
          offer_id: 1001,
          user_id: hex(901),
          lease_expires_at: new Date('2026-11-15T03:01:00.000Z'),
        });
        expect(found[1]).toEqual({
          _id: 'res-2',
          offer_id: 1002,
          lease_expires_at: new Date('2026-11-15T03:02:00.000Z'),
        });
      });

      it('leaves out a reservation in another status', async () => {
        await h.storeReservations([
          reservation(1, { status: 'reserved' }),
          reservation(2, { status: 'pre_mint_failed' }),
          reservation(3, { status: 'provider_rejected' }),
          reservation(4, { status: 'provider_succeeded' }),
          reservation(5, { status: 'committed' }),
          reservation(6),
        ]);

        expect(idsOf(await h.port().stuckMintReservations(CUTOFF, 10))).toEqual(
          ['res-6'],
        );
      });

      it('takes a lease that ends exactly at the cutoff, and leaves out one that ends a millisecond after it', async () => {
        await h.storeReservations([
          reservation(1, {
            lease_expires_at: new Date(CUTOFF.getTime() + 1),
          }),
          reservation(2, {
            lease_expires_at: new Date(CUTOFF.getTime() + 3_600_000),
          }),
          reservation(3, { lease_expires_at: CUTOFF }),
          reservation(4, {
            lease_expires_at: new Date(CUTOFF.getTime() - 1),
          }),
        ]);

        expect(idsOf(await h.port().stuckMintReservations(CUTOFF, 10))).toEqual(
          ['res-4', 'res-3'],
        );
      });

      it('leaves out a reservation that already carries a stamp', async () => {
        await h.storeReservations([
          reservation(1, { ops_alerted_at: STAMPED }),
          reservation(2),
        ]);

        expect(idsOf(await h.port().stuckMintReservations(CUTOFF, 10))).toEqual(
          ['res-2'],
        );
      });

      it('returns the oldest `limit` leases, oldest first, and leaves the newer one out', async () => {
        // Four qualify for a limit of three, inserted out of order. Two rows
        // with older leases than all of them are out for one reason each, so
        // the limit counts only reservations that qualify.
        const lease = (minute: number) =>
          new Date(Date.UTC(2026, 10, 15, 3, minute));
        await h.storeReservations([
          reservation(3, { lease_expires_at: lease(30) }),
          reservation(1, { lease_expires_at: lease(10) }),
          reservation(4, { lease_expires_at: lease(40) }),
          reservation(2, { lease_expires_at: lease(20) }),
          reservation(5, {
            lease_expires_at: lease(0),
            ops_alerted_at: STAMPED,
          }),
          reservation(6, { lease_expires_at: lease(5), status: 'committed' }),
        ]);

        const found = await h.port().stuckMintReservations(CUTOFF, 3);

        expect(idsOf(found)).toEqual(['res-1', 'res-2', 'res-3']);
      });

      it('answers an empty list when nothing is stuck', async () => {
        await expect(
          h.port().stuckMintReservations(CUTOFF, 10),
        ).resolves.toEqual([]);
      });
    });

    describe('stampReservationsAlerted', () => {
      /** A reservation whose id is 24 hex digits stored as text, listed by that text. */
      const HEX_LOOKING = hex(77);
      const seed = (): Row[] => [
        reservation(5),
        reservation(6, { status: 'committed' }),
        reservation(7, { ops_alerted_at: STAMPED }),
        reservation(1),
        reservation(2),
        reservation(3, { status: 'committed' }),
        reservation(4, { ops_alerted_at: STAMPED }),
        reservation(8, { _id: HEX_LOOKING }),
      ];
      const LISTED = ['res-1', 'res-2', 'res-3', 'res-4', HEX_LOOKING];
      const NOT_LISTED = ['res-5', 'res-6', 'res-7'];

      it('stamps every listed reservation with the given time, whatever its status or earlier stamp, and no other', async () => {
        await h.storeReservations(seed());
        const before = byId(await h.storedReservations());

        await expect(
          h.port().stampReservationsAlerted(LISTED, AT),
        ).resolves.toBeUndefined();

        const after = byId(await h.storedReservations());
        for (const id of LISTED) {
          expect(after[id]?.ops_alerted_at).toEqual(AT);
        }
        for (const id of NOT_LISTED) {
          expect(after[id]).toEqual(before[id]);
        }
      });

      it('changes nothing but the stamp on a listed reservation', async () => {
        await h.storeReservations(seed());
        const before = byId(await h.storedReservations());

        await h.port().stampReservationsAlerted(LISTED, AT);

        const after = byId(await h.storedReservations());
        for (const id of LISTED) {
          expect(after[id]).toEqual({ ...before[id], ops_alerted_at: AT });
        }
      });

      it('an empty list stamps nothing and leaves every reservation exactly as it was', async () => {
        await h.storeReservations(seed());
        const before = await h.storedReservations();

        await expect(
          h.port().stampReservationsAlerted([], AT),
        ).resolves.toBeUndefined();

        expect(await h.storedReservations()).toEqual(before);
      });

      it('ignores an id that no reservation has', async () => {
        await h.storeReservations(seed());
        const before = byId(await h.storedReservations());

        await h.port().stampReservationsAlerted(['res-99', 'res-1'], AT);

        const after = byId(await h.storedReservations());
        expect(after['res-1']?.ops_alerted_at).toEqual(AT);
        expect(Object.keys(after)).toEqual(Object.keys(before));
        for (const id of [...NOT_LISTED, 'res-2', HEX_LOOKING]) {
          expect(after[id]).toEqual(before[id]);
        }
      });
    });

    describe('offerNamesForIds', () => {
      it('returns the name fields of each listed offer, under every source, with no other field', async () => {
        await h.storeOffers([
          offer(9, { offer_id: 909 }),
          offer(1, { offer_id: 101 }),
          offer(2, { offer_id: 202 }, ['offer_name_display']),
          offer(3, { offer_id: 303 }, ['offer_name']),
          offer(4, { offer_id: 404 }, ['offer_name', 'offer_name_display']),
          offer(
            5,
            { offer_id: 101, source: 'optimise', offer_name: 'Other network' },
            ['offer_name_display'],
          ),
        ]);

        const found = await h.port().offerNamesForIds([101, 202, 303, 404]);

        expectPlainRow(found);
        for (const each of found) {
          expect(
            Object.keys(each).every((key) => key.startsWith('offer_')),
          ).toBe(true);
          expect(bsonFree(each)).toBe(true);
        }
        expect(sortedByOffer(found)).toEqual([
          {
            offer_id: 101,
            offer_name: 'Other network',
          },
          {
            offer_id: 101,
            offer_name: 'Shop 1',
            offer_name_display: 'Shop 1 Display',
          },
          { offer_id: 202, offer_name: 'Shop 2' },
          { offer_id: 303, offer_name_display: 'Shop 3 Display' },
          { offer_id: 404 },
        ]);
      });

      it('leaves out an offer whose id is not listed', async () => {
        await h.storeOffers([
          offer(1, { offer_id: 101 }),
          offer(2, { offer_id: 202 }),
        ]);

        const found = await h.port().offerNamesForIds([202]);

        expect(found.map((each) => each.offer_id)).toEqual([202]);
      });

      it('answers an empty list for an empty list of ids', async () => {
        await h.storeOffers([offer(1, { offer_id: 101 })]);

        await expect(h.port().offerNamesForIds([])).resolves.toEqual([]);
      });
    });

    describe('untaggedOrderDayCounts', () => {
      it('counts an order that names no member and carries no member tag, however its tag is wrong', async () => {
        await h.storeConversions([
          conversion(1),
          conversion(2, { aff_sub1: '' }),
          conversion(3, {}, ['aff_sub1']),
          conversion(4, { aff_sub1: 'user_id:123' }),
          conversion(5, { aff_sub1: `user_id:${'a'.repeat(23)}` }),
          conversion(6, { aff_sub1: `user_id:${'a'.repeat(24)}x` }),
          conversion(7, { user_id: null }),
          // The tag is read as written: its prefix is lower case and starts the text.
          conversion(8, { aff_sub1: `USER_ID:${hex(900)}` }),
          conversion(9, { aff_sub1: `x user_id:${hex(900)}` }),
        ]);

        const found = await h.port().untaggedOrderDayCounts(FROM, TO);

        expectPlainRow(found);
        expect(dayView(found)).toEqual([
          {
            day: '2026-11-12',
            source: 'involve',
            offer_id: 5030,
            count: 9,
            offer_name: 'Lazada Talent',
          },
        ]);
      });

      it('leaves out an order that carries a member tag, spaces and capitals included', async () => {
        await h.storeConversions([
          conversion(2, { aff_sub1: `user_id:${hex(900)}` }),
          conversion(3, { aff_sub1: `  user_id:${hex(900)}  ` }),
          conversion(4, { aff_sub1: `user_id:${'ABCDEF'.repeat(4)}` }),
          conversion(5, {
            user_id: hex(901),
            attribution_source: MEMBER_CLAIM_ATTRIBUTION_SOURCE,
            aff_sub1: `user_id:${hex(901)}`,
          }),
          conversion(1),
        ]);

        const found = await h.port().untaggedOrderDayCounts(FROM, TO);

        expect(dayView(found).map((bucket) => bucket.count)).toEqual([1]);
      });

      it('counts an order with no member, and an order a member claim attributed, and no order with a member and no claim', async () => {
        await h.storeConversions([
          conversion(3, { user_id: hex(901), offer_id: 8001 }),
          conversion(4, {
            user_id: hex(902),
            attribution_source: 'tracking',
            offer_id: 8002,
          }),
          conversion(5, {
            user_id: hex(903),
            attribution_source: `${MEMBER_CLAIM_ATTRIBUTION_SOURCE}_later`,
            offer_id: 8003,
          }),
          conversion(1, { offer_id: 7001 }),
          conversion(2, {
            offer_id: 7002,
            user_id: hex(900),
            attribution_source: MEMBER_CLAIM_ATTRIBUTION_SOURCE,
          }),
        ]);

        const found = await h.port().untaggedOrderDayCounts(FROM, TO);

        expect(dayView(found).map((bucket) => bucket.offer_id)).toEqual([
          7001, 7002,
        ]);
      });

      it('takes an order exactly at the start and just before the end, and leaves out one just before the start and one exactly at the end', async () => {
        await h.storeConversions([
          conversion(1, { datetime_conversion: new Date(FROM.getTime() - 1) }),
          conversion(2, { datetime_conversion: TO }),
          conversion(3, { datetime_conversion: FROM }),
          conversion(4, { datetime_conversion: new Date(TO.getTime() - 1) }),
          conversion(5, {
            datetime_conversion: new Date('2026-12-20T05:00:00.000Z'),
          }),
        ]);

        const found = await h.port().untaggedOrderDayCounts(FROM, TO);

        expect(dayView(found).map((bucket) => bucket.day)).toEqual([
          '2026-11-09',
          '2026-11-15',
        ]);
      });

      it('groups by partner source, offer id and Bangkok day, and counts the orders of each group', async () => {
        await h.storeConversions([
          // Bangkok midnight: 16:59:59 UTC is still the 11th, 17:00:00 UTC is the 12th.
          conversion(1, {
            datetime_conversion: new Date('2026-11-11T16:59:59.000Z'),
          }),
          conversion(2, {
            datetime_conversion: new Date('2026-11-11T17:00:00.000Z'),
          }),
          conversion(3, {
            datetime_conversion: new Date('2026-11-11T17:00:01.000Z'),
          }),
          // The same offer id under another partner is another group.
          conversion(4, {
            source: 'optimise',
            datetime_conversion: new Date('2026-11-11T17:00:00.000Z'),
          }),
          // Another offer id under the same partner is another group.
          conversion(5, {
            offer_id: 7,
            offer_name: 'Shopee TH',
            datetime_conversion: new Date('2026-11-11T17:00:00.000Z'),
          }),
        ]);

        const found = await h.port().untaggedOrderDayCounts(FROM, TO);

        expect(dayView(found)).toEqual([
          {
            day: '2026-11-11',
            source: 'involve',
            offer_id: 5030,
            count: 1,
            offer_name: 'Lazada Talent',
          },
          {
            day: '2026-11-12',
            source: 'involve',
            offer_id: 7,
            count: 1,
            offer_name: 'Shopee TH',
          },
          {
            day: '2026-11-12',
            source: 'involve',
            offer_id: 5030,
            count: 2,
            offer_name: 'Lazada Talent',
          },
          {
            day: '2026-11-12',
            source: 'optimise',
            offer_id: 5030,
            count: 1,
            offer_name: 'Lazada Talent',
          },
        ]);
      });

      it('names a group by the highest order name it carries, and by null when no order carries one', async () => {
        const allowMissingName = h.supportsMissingConversionOfferName !== false;
        await h.storeConversions([
          conversion(1, { offer_name: 'Lazada Talent' }),
          conversion(2, { offer_name: 'Lazada Talent Store' }),
          conversion(3, { offer_name: 'Lazada' }),
          ...(allowMissingName
            ? [
                conversion(4, {}, ['offer_name']),
                conversion(5, { offer_id: 7 }, ['offer_name']),
              ]
            : []),
        ]);

        const found = dayView(await h.port().untaggedOrderDayCounts(FROM, TO));

        expect(found).toEqual([
          ...(allowMissingName
            ? [
                {
                  day: '2026-11-12',
                  source: 'involve',
                  offer_id: 7,
                  count: 1,
                  offer_name: null,
                },
              ]
            : []),
          {
            day: '2026-11-12',
            source: 'involve',
            offer_id: 5030,
            count: allowMissingName ? 4 : 3,
            offer_name: 'Lazada Talent Store',
          },
        ]);
      });

      it('leaves a key out of a group when no order of it carried one', async () => {
        const allowMissingOfferId =
          h.supportsMissingConversionOfferId !== false;
        await h.storeConversions([
          conversion(1, {}, ['source']),
          ...(allowMissingOfferId ? [conversion(2, {}, ['offer_id'])] : []),
        ]);

        const found = await h.port().untaggedOrderDayCounts(FROM, TO);

        const keysOf = found
          .map((bucket) => Object.keys(bucket._id).sort().join(','))
          .sort();
        expect(keysOf).toEqual(
          allowMissingOfferId
            ? ['day,offer_id', 'day,source']
            : ['day,offer_id'],
        );
      });

      it('returns no member id, member tag or order number', async () => {
        await h.storeConversions([
          conversion(1, {
            user_id: hex(900),
            attribution_source: MEMBER_CLAIM_ATTRIBUTION_SOURCE,
            aff_sub1: 'a-tag-that-is-not-a-member',
            conversion_id: 424242,
          }),
        ]);

        const found = await h.port().untaggedOrderDayCounts(FROM, TO);

        expect(found).toHaveLength(1);
        expect(Object.keys(found[0] ?? {}).sort()).toEqual([
          '_id',
          'count',
          'offer_name',
        ]);
        const text = inspect(found, { depth: 10 });
        expect(text).not.toContain(hex(900));
        expect(text).not.toContain('a-tag-that-is-not-a-member');
        expect(text).not.toContain('424242');
      });

      it('answers an empty list when no order is untagged', async () => {
        await expect(
          h.port().untaggedOrderDayCounts(FROM, TO),
        ).resolves.toEqual([]);
      });
    });

    describe('offerBrandRefs', () => {
      it('returns the offer id, source and brand id (as text) of each listed offer, under every source, with no other field', async () => {
        await h.storeOffers([
          offer(9, { offer_id: 909, brand_id: hex(809) }),
          offer(1, { offer_id: 101, brand_id: hex(801) }),
          offer(2, { offer_id: 202, brand_id: hex(802) }),
          offer(3, { offer_id: 202, source: 'optimise' }),
          offer(4, { offer_id: 303 }),
        ]);

        const found = await h.port().offerBrandRefs([101, 202, 303]);

        expectPlainRow(found);
        for (const each of found) {
          expect(bsonFree(each)).toBe(true);
        }
        expect(sortedByOffer(found)).toEqual([
          { offer_id: 101, source: 'involve', brand_id: hex(801) },
          { offer_id: 202, source: 'involve', brand_id: hex(802) },
          { offer_id: 202, source: 'optimise' },
          { offer_id: 303, source: 'involve' },
        ]);
        expect(found).toHaveLength(4);
      });

      it('leaves out an offer whose id is not listed', async () => {
        await h.storeOffers([
          offer(1, { offer_id: 101, brand_id: hex(801) }),
          offer(2, { offer_id: 202, brand_id: hex(802) }),
        ]);

        const found = await h.port().offerBrandRefs([101]);

        expect(found.map((each) => each.offer_id)).toEqual([101]);
      });

      it('answers an empty list for an empty list of ids', async () => {
        await h.storeOffers([offer(1, { offer_id: 101, brand_id: hex(801) })]);

        await expect(h.port().offerBrandRefs([])).resolves.toEqual([]);
      });
    });

    describe('a database failure', () => {
      it.each<[string, (port: AlertSweepsPort) => Promise<unknown>]>([
        ['pendingReviewOffers', (port) => port.pendingReviewOffers(5)],
        ['stampOffersAlerted', (port) => port.stampOffersAlerted([hex(1)], AT)],
        [
          'stuckMintReservations',
          (port) => port.stuckMintReservations(CUTOFF, 5),
        ],
        [
          'stampReservationsAlerted',
          (port) => port.stampReservationsAlerted(['res-1'], AT),
        ],
        ['offerNamesForIds', (port) => port.offerNamesForIds([101])],
        [
          'untaggedOrderDayCounts',
          (port) => port.untaggedOrderDayCounts(FROM, TO),
        ],
        ['offerBrandRefs', (port) => port.offerBrandRefs([101])],
      ])(
        'makes %s throw, and never answers empty or stamped',
        async (_name, call) => {
          await expectStoreFailure(() => call(h.brokenPort()));
        },
      );
    });
  });
}

/** True when no value in `value` is a store type: an id or a date as a store holds it. */
function bsonFree(value: unknown): boolean {
  if (value === null || typeof value !== 'object') return true;
  if (value instanceof Date) return true;
  if ('_bsontype' in value) return false;
  return Object.values(value).every(bsonFree);
}
