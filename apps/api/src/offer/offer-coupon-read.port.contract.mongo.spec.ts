import mongoose, { type Connection, type Model, Types } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoOfferCouponReadAdapter } from './offer-coupon-read.mongo.adapter';
import {
  BROWSE_COUPON_OFFER_FIELDS,
  PUBLIC_COUPON_READ_FIELDS,
  SHOP_COUPON_OFFER_FIELDS,
} from './offer-coupon-read.port';
import { describeOfferCouponReadPortContract } from './offer-coupon-read.port.contract';
import { Coupon, CouponSchema } from './schemas/coupon.schema';
import { Offer, OfferSchema } from './schemas/offer.schema';
import { exactCommandLog } from './testing/exact-command-log';

/**
 * #6463 Part 13: the coupon port on a real MongoDB replica set. Skipped unless
 * QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 *
 * The collections are the models' own (`coupons`, `offers`), with no index
 * built: the reads filter and sort, and the contract's offers carry no `source`
 * pair for the unique index to hold apart. The broken store is a view over each
 * of the two collections, which fails every read and refuses every write.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const HEX_ID = /^[a-f0-9]{24}$/i;
const ID_FIELDS = ['_id', 'offer_id', 'brand_id'] as const;
const idAt = (n: number) => n.toString(16).padStart(24, '0');
const oid = (n: number) => new Types.ObjectId(idAt(n));
const minute = (n: number) => new Date(Date.UTC(2026, 9, 1) + n * 60_000);

type Row = Record<string, unknown>;

describeLocalMongo(
  'MongoOfferCouponReadAdapter on a real MongoDB (#6463 Part 13)',
  () => {
    jest.setTimeout(120_000);
    const database = `data_access_offer_coupon_6463_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let coupons: Model<Coupon>;
    let offers: Model<Offer>;
    let brokenCoupons: Model<Coupon>;
    let brokenOffers: Model<Offer>;
    /** What the failing views raise, sampled once: a read of each, a distinct. */
    let downSamples: Error[] = [];

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
        })
        .asPromise();
      coupons = connection.model(Coupon.name, CouponSchema);
      offers = connection.model(Offer.name, OfferSchema);
      for (const model of [coupons, offers]) {
        await model.createCollection();
      }
      expect(coupons.collection.name).toBe('coupons');
      expect(offers.collection.name).toBe('offers');

      for (const model of [coupons, offers]) {
        await createFailingView(
          connection,
          model.collection.name,
          `${model.collection.name}_failing`,
        );
      }
      const failing = <T>(model: Model<T>, schema: unknown) =>
        connection.model(
          `${model.modelName}Failing`,
          schema as never,
          `${model.collection.name}_failing`,
        ) as unknown as Model<T>;
      brokenCoupons = failing(coupons, CouponSchema);
      brokenOffers = failing(offers, OfferSchema);
      const sample = (run: () => Promise<unknown>) =>
        run().then(
          () => {
            throw new Error('the failing view answered');
          },
          (error: unknown) => error as Error,
        );
      downSamples = [
        await sample(() => brokenCoupons.find({}).lean()),
        await sample(() => brokenCoupons.countDocuments({})),
        await sample(() => brokenOffers.find({}).lean()),
        await sample(() => brokenOffers.distinct('_id', {})),
      ];
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    const adapter = () => new MongoOfferCouponReadAdapter(coupons, offers);

    function stored(row: Row): Row {
      const out: Row = { ...row };
      for (const field of ID_FIELDS) {
        const value = out[field];
        if (typeof value === 'string' && HEX_ID.test(value)) {
          out[field] = new Types.ObjectId(value);
        }
      }
      return out;
    }

    const reset = async () => {
      await Promise.all([coupons.deleteMany({}), offers.deleteMany({})]);
    };

    const isDownError = (error: unknown) =>
      error instanceof Error &&
      downSamples.some(
        (sample) =>
          sample.name === error.name && sample.message === error.message,
      );

    describeOfferCouponReadPortContract('MongoDB', () => ({
      port: adapter,
      reset,
      insertCoupons: async (rows) => {
        await coupons.collection.insertMany(rows.map(stored));
      },
      insertOffers: async (rows) => {
        await offers.collection.insertMany(rows.map(stored));
      },
      idAt,
      brokenPort: () =>
        new MongoOfferCouponReadAdapter(brokenCoupons, brokenOffers),
      isStoreDownError: isDownError,
    }));

    describe('on MongoDB only', () => {
      beforeEach(reset);

      const commands = exactCommandLog(
        () => connection,
        ['coupons', 'offers', 'coupons_failing', 'offers_failing'],
      );
      /** What a call fails with, or `undefined` when it answers. */
      async function failure(call: () => unknown): Promise<unknown> {
        try {
          await call();
          return undefined;
        } catch (error) {
          return error;
        }
      }
      /** Every command one call sends, whole, as the driver was handed it. */
      async function sent(call: () => unknown): Promise<string[]> {
        await commands.begin();
        try {
          await call();
        } catch {
          // The failing steps read what was sent before the failure.
        }
        return (await commands.end()) as string[];
      }
      const wire = (command: unknown) => JSON.stringify(command);
      const oidOf = (n: number) => ({ $oid: idAt(n) });
      const liveFilter = { archived_at: { $exists: false } };
      const publicProjection = Object.fromEntries(
        PUBLIC_COUPON_READ_FIELDS.map((field) => [field, 1]),
      );
      const projectionOf = (fields: readonly string[]) =>
        Object.fromEntries(fields.map((field) => [field, 1]));

      const offer = (n: number, extra: Row = {}): Row =>
        stored({
          _id: idAt(n),
          offer_name: `Shop ${n}`,
          offer_name_display: `Shop ${n} shown`,
          tracking_link: `https://track.example/${n}`,
          logo_circle: `https://cdn.example/${n}.png`,
          brand_id: idAt(900 + n),
          ...extra,
        });
      const coupon = (n: number, offerId: unknown, extra: Row = {}): Row => ({
        _id: oid(100 + n),
        name: `Coupon ${n}`,
        ...(offerId === undefined ? {} : { offer_id: offerId }),
        start_date: '2026-11-01',
        end_date: '2026-12-31',
        createdAt: minute(n),
        ...extra,
      });
      const insert = async (offerRows: Row[], couponRows: Row[]) => {
        if (offerRows.length) await offers.collection.insertMany(offerRows);
        if (couponRows.length) await coupons.collection.insertMany(couponRows);
      };

      describe('the commands the adapter sends', () => {
        it('reads the offers of a country set with one distinct of _id and the global-or-country clause', async () => {
          expect(
            await sent(() => adapter().findOfferIdsInCountrySet(['TH'])),
          ).toEqual([
            wire({
              distinct: 'offers',
              key: '_id',
              query: {
                $or: [
                  { is_global: true },
                  {
                    countries_iso: { $in: ['TH', 'INTERNATIONAL', 'GLOBAL'] },
                  },
                ],
              },
            }),
          ]);
        });

        it('reads an empty set as an _id in no list, and all as an empty query', async () => {
          expect(
            await sent(() => adapter().findOfferIdsInCountrySet([])),
          ).toEqual([
            wire({
              distinct: 'offers',
              key: '_id',
              query: { _id: { $in: [] } },
            }),
          ]);
          expect(
            await sent(() => adapter().findOfferIdsInCountrySet('all')),
          ).toEqual([wire({ distinct: 'offers', key: '_id', query: {} })]);
        });

        it('reads a page with one find of the filter, the skip and the limit, no sort and no projection, then the offers by name', async () => {
          await insert(
            [offer(1), offer(2)],
            [coupon(1, oid(2)), coupon(2, oid(1))],
          );

          expect(
            await sent(() => adapter().listCoupons({}, { skip: 1, limit: 7 })),
          ).toEqual([
            wire({ find: 'coupons', filter: liveFilter, skip: 1, limit: 7 }),
            wire({
              find: 'offers',
              filter: { _id: { $in: [oidOf(1)] } },
              projection: { offer_name: 1 },
            }),
          ]);
        });

        it('names the offers a page names once each in the order they first appear, with a null among them for a stored null', async () => {
          await insert(
            [offer(1), offer(2)],
            [
              coupon(1, oid(2)),
              coupon(2, oid(1)),
              coupon(3, oid(2)),
              coupon(4, null),
              coupon(5, undefined),
            ],
          );

          const log = await sent(() =>
            adapter().listCoupons({}, { skip: 0, limit: 50 }),
          );

          expect(log[1]).toBe(
            wire({
              find: 'offers',
              filter: { _id: { $in: [oidOf(2), oidOf(1), null] } },
              projection: { offer_name: 1 },
            }),
          );
        });

        it('sends no offer lookup for an empty page, a page of coupons that name no offer, or only nulls', async () => {
          expect(
            await sent(() => adapter().listCoupons({}, { skip: 0, limit: 5 })),
          ).toHaveLength(1);
          await insert([], [coupon(1, undefined), coupon(2, null)]);
          expect(
            await sent(() => adapter().listCoupons({}, { skip: 0, limit: 5 })),
          ).toHaveLength(1);
        });

        it('builds the filter with the offers and then the search, on the name and then the code, escaped, with the i flag', async () => {
          expect(
            await sent(() =>
              adapter().listCoupons(
                { offerIds: [idAt(2), idAt(1)], search: 'a.b[' },
                { skip: 0, limit: 3 },
              ),
            ),
          ).toEqual([
            wire({
              find: 'coupons',
              // Mongoose casts the filter and puts `$or` first on the wire.
              filter: {
                $or: [
                  { name: { $regex: 'a\\.b\\[', $options: 'i' } },
                  { code: { $regex: 'a\\.b\\[', $options: 'i' } },
                ],
                archived_at: { $exists: false },
                offer_id: { $in: [oidOf(2), oidOf(1)] },
              },
              skip: 0,
              limit: 3,
            }),
          ]);
        });

        it('counts with one aggregate of the same filter', async () => {
          expect(
            await sent(() =>
              adapter().countCoupons({ offerIds: [idAt(1)], search: 'x' }),
            ),
          ).toEqual([
            wire({
              aggregate: 'coupons',
              pipeline: [
                {
                  $match: {
                    $or: [
                      { name: { $regex: 'x', $options: 'i' } },
                      { code: { $regex: 'x', $options: 'i' } },
                    ],
                    archived_at: { $exists: false },
                    offer_id: { $in: [oidOf(1)] },
                  },
                },
                { $group: { _id: 1, n: { $sum: 1 } } },
              ],
              cursor: {},
            }),
          ]);
        });

        it('reads a shop with one find: the filter, the sort, the public fields, no limit, then its offer', async () => {
          await insert([offer(1)], [coupon(1, oid(1))]);

          expect(
            await sent(() => adapter().findPublicCouponsOfOffer(idAt(1))),
          ).toEqual([
            wire({
              find: 'coupons',
              filter: { ...liveFilter, offer_id: oidOf(1) },
              sort: { end_date: 1, createdAt: -1 },
              projection: publicProjection,
            }),
            wire({
              find: 'offers',
              filter: { _id: { $in: [oidOf(1)] } },
              projection: projectionOf(SHOP_COUPON_OFFER_FIELDS),
            }),
          ]);
        });

        it('reads the browse with one find: the filter, the sort, the public fields and the limit, then the offers with the logo', async () => {
          await insert([offer(1)], [coupon(1, oid(1))]);

          expect(await sent(() => adapter().findPublicCoupons(200))).toEqual([
            wire({
              find: 'coupons',
              filter: liveFilter,
              sort: { end_date: 1, createdAt: -1 },
              projection: publicProjection,
              limit: 200,
            }),
            wire({
              find: 'offers',
              filter: { _id: { $in: [oidOf(1)] } },
              projection: projectionOf(BROWSE_COUPON_OFFER_FIELDS),
            }),
          ]);
        });

        it('reads the live coupons of some offers with one find, whole', async () => {
          expect(
            await sent(() =>
              adapter().findLiveCouponsOfOffers([idAt(2), idAt(1)]),
            ),
          ).toEqual([
            wire({
              find: 'coupons',
              filter: {
                ...liveFilter,
                offer_id: { $in: [oidOf(2), oidOf(1)] },
              },
            }),
          ]);
        });

        it('throws for an id that is not an id and sends nothing', async () => {
          expect(
            await sent(() => adapter().findPublicCouponsOfOffer('nope')),
          ).toEqual([]);
          expect(
            await sent(() =>
              adapter().listCoupons(
                { offerIds: ['nope'] },
                { skip: 0, limit: 1 },
              ),
            ),
          ).toEqual([]);
          await expect(
            Promise.resolve().then(() =>
              adapter().findLiveCouponsOfOffers(['nope']),
            ),
          ).rejects.toBeInstanceOf(Error);
        });
      });

      describe('a coupon read as a document, and as it is stored', () => {
        it('fills the defaults a coupon stored before them lacks ahead of its own fields, and keeps a field the schema does not declare', async () => {
          await insert(
            [offer(1)],
            [
              {
                _id: oid(101),
                name: 'Legacy',
                offer_id: oid(1),
                start_date: '2026-11-01',
                end_date: '2026-12-31',
                legacy_flag: true,
              },
            ],
          );

          const [row] = await adapter().listCoupons({}, { skip: 0, limit: 5 });

          expect(Object.keys(row)).toEqual([
            'quantity_used',
            'disabled',
            '_id',
            'name',
            'offer_id',
            'start_date',
            'end_date',
            'legacy_flag',
          ]);
          expect(row.quantity_used).toBe(0);
          expect(row.disabled).toBe(false);
          expect(row.legacy_flag).toBe(true);
        });

        it('shows an offer name stored as a number as text in the admin list, and as the number in the public reads', async () => {
          await insert([offer(1, { offer_name: 12345 })], [coupon(1, oid(1))]);

          const [listed] = await adapter().listCoupons(
            {},
            { skip: 0, limit: 5 },
          );
          const [browsed] = await adapter().findPublicCoupons(5);
          const [shop] = await adapter().findPublicCouponsOfOffer(idAt(1));

          expect(listed.offer_id).toEqual({
            _id: idAt(1),
            offer_name: '12345',
          });
          expect(browsed.offer_id?.offer_name).toBe(12345);
          expect(shop.offer_id?.offer_name).toBe(12345);
        });

        it('reads an offer id stored as text that is an id as that offer in the list, and the browse, and not as the shop', async () => {
          await insert([offer(1)], [coupon(1, idAt(1))]);

          const [listed] = await adapter().listCoupons(
            {},
            { skip: 0, limit: 5 },
          );
          const [browsed] = await adapter().findPublicCoupons(5);

          expect(listed.offer_id).toEqual({
            _id: idAt(1),
            offer_name: 'Shop 1',
          });
          expect(browsed.offer_id).toEqual(
            expect.objectContaining({ _id: idAt(1), offer_name: 'Shop 1' }),
          );
          expect(await adapter().findPublicCouponsOfOffer(idAt(1))).toEqual([]);
        });

        it('leaves out the offer_id of a listed coupon whose stored offer id is not an id, and reads no offer for it', async () => {
          await insert([], [coupon(1, 'not-an-id')]);

          const log = await sent(() =>
            adapter().listCoupons({}, { skip: 0, limit: 5 }),
          );
          const [row] = await adapter().listCoupons({}, { skip: 0, limit: 5 });

          expect(log).toHaveLength(1);
          expect(row).not.toHaveProperty('offer_id');
          expect(row.name).toBe('Coupon 1');
        });

        it('fails the whole browse for an offer id stored as text that is not an id, after the coupons were read', async () => {
          await insert([offer(1)], [coupon(1, oid(1)), coupon(2, 'not-an-id')]);

          const log = await sent(() => adapter().findPublicCoupons(5));

          expect(log).toHaveLength(1);
          await expect(adapter().findPublicCoupons(5)).rejects.toThrow(/Cast/);
        });
      });

      describe('when only one of the two collections fails', () => {
        it('fails the list, the browse and the shop after their coupons were read, when only the offers fail', async () => {
          await insert([], [coupon(1, oid(1))]);
          const offersDown = new MongoOfferCouponReadAdapter(
            coupons,
            brokenOffers,
          );

          const reads = [
            () => offersDown.listCoupons({}, { skip: 0, limit: 5 }),
            () => offersDown.findPublicCoupons(5),
            () => offersDown.findPublicCouponsOfOffer(idAt(1)),
          ];
          for (const read of reads) {
            const log = await sent(read);
            expect(log[0]).toContain('"find":"coupons"');
            expect(log[1]).toContain('"find":"offers_failing"');
            expect(log).toHaveLength(2);
            expect(isDownError(await failure(read))).toBe(true);
          }
        });

        it('fails the scope read when only the offers fail', async () => {
          const offersDown = new MongoOfferCouponReadAdapter(
            coupons,
            brokenOffers,
          );

          expect(
            isDownError(
              await failure(() => offersDown.findOfferIdsInCountrySet(['TH'])),
            ),
          ).toBe(true);
        });

        it('fails the count, and reads no offer, when only the coupons fail', async () => {
          const couponsDown = new MongoOfferCouponReadAdapter(
            brokenCoupons,
            offers,
          );

          const log = await sent(() => couponsDown.countCoupons({}));

          expect(log).toHaveLength(1);
          expect(
            isDownError(await failure(() => couponsDown.countCoupons({}))),
          ).toBe(true);
          expect(
            isDownError(
              await failure(() =>
                couponsDown.listCoupons({}, { skip: 0, limit: 5 }),
              ),
            ),
          ).toBe(true);
        });
      });
    });
  },
);
