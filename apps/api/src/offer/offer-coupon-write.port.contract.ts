import type {
  TransactionPort,
  TransactionToken,
} from 'src/data-access/transaction.port';
import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type { OfferCouponWritePort } from './offer-coupon-write.port';

/**
 * The contract every `OfferCouponWritePort` adapter keeps (#6463 Part 15). The
 * MongoDB adapter runs it on a real replica set and on in-memory stand-ins for
 * its models (CI); a later store runs the same suite.
 *
 * Each condition of a filter is named by a row that matches every other
 * condition and differs in that one alone: a coupon or an offer with another
 * id, a coupon archived already (with a date, and with a stored null, which
 * counts as archived). Each write is checked inside a run that commits, and
 * inside a run that fails after it, which must leave nothing. The reads that
 * take a projection answer exactly its fields. A store failure is a thrown
 * error from every method, never null, false or a row.
 *
 * Rows keep the store's own values: an id is the store's id (`idOf`), so the
 * audit event built from a row stores the same types on every store.
 */

type Row = Record<string, unknown>;

export interface OfferCouponWriteContractHarness {
  port(): OfferCouponWritePort;
  /** The transaction port of the same store. */
  transactions(): TransactionPort;
  /** Empties the coupons and the offers. */
  reset(): Promise<void>;
  /** Stores rows outside the port, as given (ids as `idOf` makes them). */
  insertCoupons(rows: Row[]): Promise<void>;
  insertOffers(rows: Row[]): Promise<void>;
  /** A coupon as stored, read outside any run, or null. */
  storedCoupon(id: string): Promise<Row | null>;
  /** The 24-hex ids of every stored coupon, sorted. */
  storedCouponIds(): Promise<string[]>;
  /** The store's own id for a 24-hex string. */
  idOf(hex: string): unknown;
  /** A 24-hex id, zero-padded, so numeric order and byte order agree. */
  idAt(n: number): string;
  /** A port whose database fails every read and every write. */
  brokenPort(): OfferCouponWritePort;
  /** True only for the broken store's own failure, never for another error. */
  isStoreDownError(error: unknown): boolean;
}

/**
 * What a call fails with. It must fail: a call that answers instead returns a
 * marker the caller's `expect` rejects, so a swallowed store error cannot pass
 * (#6658's lesson).
 */
const ANSWERED = Symbol('answered instead of failing');
async function failureOf(call: () => unknown): Promise<unknown> {
  try {
    await call();
  } catch (error) {
    return error;
  }
  return ANSWERED;
}

const minute = (n: number) => new Date(Date.UTC(2026, 9, 1) + n * 60_000);

export function describeOfferCouponWritePortContract(
  name: string,
  harness: () => OfferCouponWriteContractHarness,
): void {
  describe(`OfferCouponWritePort contract: ${name}`, () => {
    let h: OfferCouponWriteContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    const offerHex = (n: number) => h.idAt(10 + n);
    const couponHex = (n: number) => h.idAt(100 + n);

    /** A stored coupon. `offer` is stored as given (`undefined` leaves it out). */
    const coupon = (n: number, offer: unknown, extra: Row = {}): Row => {
      const row: Row = {
        _id: h.idOf(couponHex(n)),
        name: `Coupon ${n}`,
        code: `CODE${n}`,
        code_enabled: true,
        offer_id: offer,
        start_date: '2026-11-01',
        end_date: '2026-12-31',
        discount: 10,
        quantity: 0,
        quantity_used: 0,
        disabled: false,
        createdAt: minute(n),
        updatedAt: minute(n),
        ...extra,
      };
      if (offer === undefined) delete row.offer_id;
      return row;
    };

    /** A stored offer: the fields the checks read, and fields they never read. */
    const offer = (n: number, extra: Row = {}): Row => ({
      _id: h.idOf(offerHex(n)),
      offer_name: `Shop ${n}`,
      commissions: [{ rate: '9%' }],
      countries_iso: ['TH'],
      countries: 'Thailand',
      ...extra,
    });

    /** `work` in one run of the store's transaction port. */
    const inRun = <T>(work: (tx: TransactionToken) => Promise<T>) =>
      h.transactions().run(work);

    /** `work` in a run that then fails: the run must leave nothing. */
    async function inFailedRun(
      work: (tx: TransactionToken) => Promise<unknown>,
    ): Promise<void> {
      const boom = new Error('the run fails after the write');
      await expect(
        inRun(async (tx) => {
          await work(tx);
          throw boom;
        }),
      ).rejects.toBe(boom);
    }

    const editFields = (n: number) => ({
      offer_id: offerHex(n),
      discount: 15,
      name: 'Edited',
    });

    describe('findCouponInRun', () => {
      it('answers the coupon whole, every stored field as it is stored, and no other coupon', async () => {
        const wanted = coupon(1, h.idOf(offerHex(1)), { legacy_note: 'kept' });
        await h.insertCoupons([wanted, coupon(2, h.idOf(offerHex(1)))]);

        const row = await inRun((tx) =>
          h.port().findCouponInRun(couponHex(1), tx),
        );

        expectPlainRow(row);
        expect(row).toEqual(wanted);
      });

      it('keeps an offer id stored as text that is not an id', async () => {
        await h.insertCoupons([coupon(1, 'not-an-id')]);

        const row = await inRun((tx) =>
          h.port().findCouponInRun(couponHex(1), tx),
        );

        expect(row?.offer_id).toBe('not-an-id');
      });

      it('answers an archived coupon too', async () => {
        const archived = coupon(1, h.idOf(offerHex(1)), {
          archived_at: minute(50),
          disabled: true,
        });
        await h.insertCoupons([archived]);

        await expect(
          inRun((tx) => h.port().findCouponInRun(couponHex(1), tx)),
        ).resolves.toEqual(archived);
      });

      it('answers null for an id no coupon has, while another coupon is stored', async () => {
        await h.insertCoupons([coupon(2, h.idOf(offerHex(1)))]);

        await expect(
          inRun((tx) => h.port().findCouponInRun(couponHex(1), tx)),
        ).resolves.toBeNull();
      });

      it("sees the run's own update", async () => {
        await h.insertCoupons([coupon(1, h.idOf(offerHex(1)))]);

        const row = await inRun(async (tx) => {
          await h.port().updateCoupon(couponHex(1), editFields(2), tx);
          return h.port().findCouponInRun(couponHex(1), tx);
        });

        expect(row).toMatchObject({ discount: 15, name: 'Edited' });
        expect(row?.offer_id).toEqual(h.idOf(offerHex(2)));
      });
    });

    describe('findOfferCountries', () => {
      it("answers the offer's _id, countries_iso and countries, and nothing else, outside a run", async () => {
        await h.insertOffers([
          offer(1),
          offer(2, { countries_iso: ['VN'], countries: 'Vietnam' }),
        ]);

        const row = await h.port().findOfferCountries(offerHex(1));

        expectPlainRow(row);
        expect(row).toEqual({
          _id: h.idOf(offerHex(1)),
          countries_iso: ['TH'],
          countries: 'Thailand',
        });
      });

      it('answers the same in a run', async () => {
        await h.insertOffers([offer(1), offer(2, { countries_iso: ['VN'] })]);

        await expect(
          inRun((tx) => h.port().findOfferCountries(offerHex(1), tx)),
        ).resolves.toEqual({
          _id: h.idOf(offerHex(1)),
          countries_iso: ['TH'],
          countries: 'Thailand',
        });
      });

      it('leaves out a country field the offer does not store', async () => {
        const legacy = offer(1, { countries: 'Thailand' });
        delete legacy.countries_iso;
        await h.insertOffers([legacy]);

        await expect(h.port().findOfferCountries(offerHex(1))).resolves.toEqual(
          { _id: h.idOf(offerHex(1)), countries: 'Thailand' },
        );
      });

      it("finds the offer by the store's id as well as by its 24-hex text", async () => {
        await h.insertOffers([offer(1), offer(2)]);

        const byId = await h.port().findOfferCountries(h.idOf(offerHex(1)));
        const byText = await h.port().findOfferCountries(offerHex(1));

        expect(byId?._id).toEqual(h.idOf(offerHex(1)));
        expect(byText).toEqual(byId);
      });

      it('answers null for an id no offer has, in a run and outside one, while another offer is stored', async () => {
        await h.insertOffers([offer(2)]);

        await expect(
          h.port().findOfferCountries(offerHex(1)),
        ).resolves.toBeNull();
        await expect(
          inRun((tx) => h.port().findOfferCountries(offerHex(1), tx)),
        ).resolves.toBeNull();
      });

      it('answers null for an offer id stored as null or not stored at all', async () => {
        await h.insertOffers([offer(1)]);

        await expect(h.port().findOfferCountries(null)).resolves.toBeNull();
        await expect(
          h.port().findOfferCountries(undefined),
        ).resolves.toBeNull();
      });
    });

    describe('updateCoupon', () => {
      it('sets the fields, keeps the others, and answers the coupon as stored after the write; another coupon is untouched', async () => {
        const target = coupon(1, h.idOf(offerHex(1)), { legacy_note: 'kept' });
        const other = coupon(2, h.idOf(offerHex(1)));
        await h.insertCoupons([target, other]);

        const row = await inRun((tx) =>
          h.port().updateCoupon(couponHex(1), editFields(2), tx),
        );

        expectPlainRow(row);
        expect(row).toMatchObject({
          _id: h.idOf(couponHex(1)),
          discount: 15,
          name: 'Edited',
          code: 'CODE1',
          legacy_note: 'kept',
          createdAt: minute(1),
        });
        expect(row?.offer_id).toEqual(h.idOf(offerHex(2)));
        expect(row?.updatedAt).toBeInstanceOf(Date);
        expect(row?.updatedAt).not.toEqual(minute(1));
        const stored = await h.storedCoupon(couponHex(1));
        expect(stored).toMatchObject({ discount: 15, name: 'Edited' });
        expect(stored?.offer_id).toEqual(h.idOf(offerHex(2)));
        await expect(h.storedCoupon(couponHex(2))).resolves.toEqual(other);
      });

      it('updates an archived coupon too', async () => {
        await h.insertCoupons([
          coupon(1, h.idOf(offerHex(1)), { archived_at: minute(50) }),
        ]);

        await expect(
          inRun((tx) => h.port().updateCoupon(couponHex(1), editFields(1), tx)),
        ).resolves.toMatchObject({ discount: 15, archived_at: minute(50) });
      });

      it('answers null and stores nothing for an id no coupon has', async () => {
        const other = coupon(2, h.idOf(offerHex(1)));
        await h.insertCoupons([other]);

        await expect(
          inRun((tx) => h.port().updateCoupon(couponHex(1), editFields(1), tx)),
        ).resolves.toBeNull();
        await expect(h.storedCouponIds()).resolves.toEqual([couponHex(2)]);
        await expect(h.storedCoupon(couponHex(2))).resolves.toEqual(other);
      });

      it('leaves the coupon as it was when the run fails after the write', async () => {
        const target = coupon(1, h.idOf(offerHex(1)));
        await h.insertCoupons([target]);

        await inFailedRun((tx) =>
          h.port().updateCoupon(couponHex(1), editFields(2), tx),
        );

        await expect(h.storedCoupon(couponHex(1))).resolves.toEqual(target);
      });
    });

    describe('createCoupon', () => {
      const fields = () => ({
        offer_id: offerHex(1),
        discount: 10,
        quantity: 0,
        disabled: false,
        name: 'New coupon',
        code: '',
        code_enabled: false,
        start_date: '2026-11-01',
        end_date: '2026-12-01',
      });

      it('stores a new coupon and answers it as stored: its new id, the fields, the schema default and the time it was written', async () => {
        await h.insertCoupons([coupon(2, h.idOf(offerHex(1)))]);

        const row = await inRun((tx) => h.port().createCoupon(fields(), tx));

        expectPlainRow(row);
        expect(row).toMatchObject({
          name: 'New coupon',
          discount: 10,
          disabled: false,
          quantity_used: 0,
        });
        expect(row.offer_id).toEqual(h.idOf(offerHex(1)));
        expect(row.createdAt).toBeInstanceOf(Date);
        expect(row.updatedAt).toEqual(row.createdAt);
        const id = String(row._id);
        expect(id).toMatch(/^[a-f0-9]{24}$/);
        await expect(h.storedCouponIds()).resolves.toEqual(
          [couponHex(2), id].sort(),
        );
        await expect(h.storedCoupon(id)).resolves.toEqual(row);
      });

      it('stores nothing when the run fails after the write', async () => {
        await h.insertCoupons([coupon(2, h.idOf(offerHex(1)))]);

        await inFailedRun((tx) => h.port().createCoupon(fields(), tx));

        await expect(h.storedCouponIds()).resolves.toEqual([couponHex(2)]);
      });
    });

    describe('archiveIfLive', () => {
      const archive = () => ({
        archived_at: minute(60),
        archived_by_admin_id: 'admin-1',
        disabled: true,
      });

      it('archives a live coupon and answers true; another live coupon stays live', async () => {
        const other = coupon(2, h.idOf(offerHex(1)));
        await h.insertCoupons([coupon(1, h.idOf(offerHex(1))), other]);

        await expect(
          inRun((tx) => h.port().archiveIfLive(couponHex(1), archive(), tx)),
        ).resolves.toBe(true);

        await expect(h.storedCoupon(couponHex(1))).resolves.toMatchObject(
          archive(),
        );
        await expect(h.storedCoupon(couponHex(2))).resolves.toEqual(other);
      });

      it('answers false and writes nothing for a coupon archived already', async () => {
        const archived = coupon(1, h.idOf(offerHex(1)), {
          archived_at: minute(50),
          archived_by_admin_id: 'earlier',
          disabled: true,
        });
        await h.insertCoupons([archived]);

        await expect(
          inRun((tx) => h.port().archiveIfLive(couponHex(1), archive(), tx)),
        ).resolves.toBe(false);
        await expect(h.storedCoupon(couponHex(1))).resolves.toEqual(archived);
      });

      it('counts a stored null archive mark as archived', async () => {
        const marked = coupon(1, h.idOf(offerHex(1)), { archived_at: null });
        await h.insertCoupons([marked]);

        await expect(
          inRun((tx) => h.port().archiveIfLive(couponHex(1), archive(), tx)),
        ).resolves.toBe(false);
        await expect(h.storedCoupon(couponHex(1))).resolves.toEqual(marked);
      });

      it('answers false for an id no coupon has, and another live coupon stays live', async () => {
        const other = coupon(2, h.idOf(offerHex(1)));
        await h.insertCoupons([other]);

        await expect(
          inRun((tx) => h.port().archiveIfLive(couponHex(1), archive(), tx)),
        ).resolves.toBe(false);
        await expect(h.storedCoupon(couponHex(2))).resolves.toEqual(other);
      });

      it('leaves the coupon live when the run fails after the write', async () => {
        const live = coupon(1, h.idOf(offerHex(1)));
        await h.insertCoupons([live]);

        await inFailedRun((tx) =>
          h.port().archiveIfLive(couponHex(1), archive(), tx),
        );

        await expect(h.storedCoupon(couponHex(1))).resolves.toEqual(live);
      });
    });

    describe('couponExists', () => {
      it('answers true for a live coupon and for an archived one', async () => {
        await h.insertCoupons([
          coupon(1, h.idOf(offerHex(1))),
          coupon(2, h.idOf(offerHex(1)), { archived_at: minute(50) }),
        ]);

        await expect(
          inRun(async (tx) => [
            await h.port().couponExists(couponHex(1), tx),
            await h.port().couponExists(couponHex(2), tx),
          ]),
        ).resolves.toEqual([true, true]);
      });

      it('answers false for an id no coupon has, while other coupons are stored', async () => {
        await h.insertCoupons([coupon(2, h.idOf(offerHex(1)))]);

        await expect(
          inRun((tx) => h.port().couponExists(couponHex(1), tx)),
        ).resolves.toBe(false);
      });

      it('sees a coupon the run created', async () => {
        const seen = await inRun(async (tx) => {
          const created = await h.port().createCoupon(
            {
              offer_id: offerHex(1),
              name: 'Made in the run',
              start_date: '2026-11-01',
              end_date: '2026-12-01',
            },
            tx,
          );
          return h.port().couponExists(String(created._id), tx);
        });

        expect(seen).toBe(true);
      });
    });

    describe('findCouponOfferId', () => {
      it("answers the coupon's _id and offer_id, and nothing else, for that coupon only", async () => {
        await h.insertCoupons([
          coupon(1, h.idOf(offerHex(1))),
          coupon(2, h.idOf(offerHex(2))),
        ]);

        const row = await h.port().findCouponOfferId(couponHex(1));

        expectPlainRow(row);
        expect(row).toEqual({
          _id: h.idOf(couponHex(1)),
          offer_id: h.idOf(offerHex(1)),
        });
      });

      it('answers the offer id in the shape it is stored: text, null, or no key at all', async () => {
        await h.insertCoupons([
          coupon(1, 'not-an-id'),
          coupon(2, null),
          coupon(3, undefined),
        ]);

        await expect(h.port().findCouponOfferId(couponHex(1))).resolves.toEqual(
          { _id: h.idOf(couponHex(1)), offer_id: 'not-an-id' },
        );
        await expect(h.port().findCouponOfferId(couponHex(2))).resolves.toEqual(
          { _id: h.idOf(couponHex(2)), offer_id: null },
        );
        await expect(h.port().findCouponOfferId(couponHex(3))).resolves.toEqual(
          { _id: h.idOf(couponHex(3)) },
        );
      });

      it('answers an archived coupon too, and null for an id no coupon has', async () => {
        await h.insertCoupons([
          coupon(1, h.idOf(offerHex(1)), { archived_at: minute(50) }),
        ]);

        await expect(h.port().findCouponOfferId(couponHex(1))).resolves.toEqual(
          {
            _id: h.idOf(couponHex(1)),
            offer_id: h.idOf(offerHex(1)),
          },
        );
        await expect(
          h.port().findCouponOfferId(couponHex(2)),
        ).resolves.toBeNull();
      });
    });

    describe('a store that is down', () => {
      /** Each method's call, on the broken store, in a run when it takes one. */
      const calls: Array<
        [string, (port: OfferCouponWritePort) => Promise<unknown>]
      > = [
        [
          'findCouponInRun',
          (port) => inRun((tx) => port.findCouponInRun(couponHex(1), tx)),
        ],
        [
          'findOfferCountries outside a run',
          (port) => port.findOfferCountries(offerHex(1)),
        ],
        [
          'findOfferCountries in a run',
          (port) => inRun((tx) => port.findOfferCountries(offerHex(1), tx)),
        ],
        [
          'updateCoupon',
          (port) =>
            inRun((tx) => port.updateCoupon(couponHex(1), editFields(1), tx)),
        ],
        [
          'createCoupon',
          (port) =>
            inRun((tx) =>
              port.createCoupon(
                {
                  offer_id: offerHex(1),
                  name: 'x',
                  start_date: '2026-11-01',
                  end_date: '2026-12-01',
                },
                tx,
              ),
            ),
        ],
        [
          'archiveIfLive',
          (port) =>
            inRun((tx) =>
              port.archiveIfLive(
                couponHex(1),
                { archived_at: minute(60), disabled: true },
                tx,
              ),
            ),
        ],
        [
          'couponExists',
          (port) => inRun((tx) => port.couponExists(couponHex(1), tx)),
        ],
        ['findCouponOfferId', (port) => port.findCouponOfferId(couponHex(1))],
      ];

      it.each(calls)(
        '%s throws the store failure, never an answer',
        async (_name, call) => {
          const error = await failureOf(() => call(h.brokenPort()));
          expect(error).not.toBe(ANSWERED);
          expect(h.isStoreDownError(error)).toBe(true);
        },
      );
    });
  });
}
