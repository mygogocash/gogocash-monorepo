import mongoose, { type Connection, type Model, Types } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import {
  TrackingTap,
  TrackingTapSchema,
} from 'src/tracking-tap/schemas/tracking-tap.schema';
import { User, UserSchema } from 'src/user/schemas/user.schema';

import { MongoMissingOrderClaimAdapter } from './missing-order-claim.mongo.adapter';
import type { NewMissingOrderClaim } from './missing-order-claim.port';
import { describeMissingOrderClaimPortContract } from './missing-order-claim.port.contract';
import {
  MissionOrder,
  MissionOrderSchema,
} from './schemas/missing-order.schema';
import { Offer, OfferSchema } from './schemas/offer.schema';
import { exactCommandLog } from './testing/exact-command-log';

/**
 * #6463 Part 12: the claims port on a real MongoDB replica set. Skipped unless
 * QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 *
 * The collections have the server's own indexes: the claims' unique
 * `dedupe_key` (partial: only a text value counts) and the offers' unique
 * `{ source, offer_id }` pair. The broken store is a view over each of the four
 * collections, which fails every read and refuses every write.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const HEX_ID = /^[a-f0-9]{24}$/i;
const ID_FIELDS = ['_id', 'user_id', 'offer_id', 'tap_id', 'brand_id'] as const;
const idAt = (n: number) => n.toString(16).padStart(24, '0');
const oid = (n: number) => new Types.ObjectId(idAt(n));

type Row = Record<string, unknown>;

describeLocalMongo(
  'MongoMissingOrderClaimAdapter on a real MongoDB (#6463 Part 12)',
  () => {
    jest.setTimeout(120_000);
    const database = `data_access_missing_order_6463_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let claims: Model<MissionOrder>;
    let offers: Model<Offer>;
    let users: Model<User>;
    let taps: Model<TrackingTap>;
    let brokenClaims: Model<MissionOrder>;
    let brokenOffers: Model<Offer>;
    let brokenUsers: Model<User>;
    let brokenTaps: Model<TrackingTap>;
    /** What the failing views raise, sampled once: a read and a write. */
    let downSamples: Error[] = [];

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
        })
        .asPromise();
      claims = connection.model(MissionOrder.name, MissionOrderSchema);
      offers = connection.model(Offer.name, OfferSchema);
      users = connection.model(User.name, UserSchema);
      taps = connection.model(TrackingTap.name, TrackingTapSchema);
      for (const model of [claims, offers, users, taps]) {
        await model.createCollection();
      }
      await claims.createIndexes();
      await offers.createIndexes();
      expect(claims.collection.name).toBe('missionorders');
      expect(offers.collection.name).toBe('offers');
      expect(users.collection.name).toBe('users');
      expect(taps.collection.name).toBe('tracking_taps');

      for (const model of [claims, offers, users, taps]) {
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
      brokenClaims = failing(claims, MissionOrderSchema);
      brokenOffers = failing(offers, OfferSchema);
      brokenUsers = failing(users, UserSchema);
      brokenTaps = failing(taps, TrackingTapSchema);
      const sample = (run: () => Promise<unknown>) =>
        run().then(
          () => {
            throw new Error('the failing view answered');
          },
          (error: unknown) => error as Error,
        );
      downSamples = [
        await sample(() => brokenClaims.find({ user_id: oid(1) }).lean()),
        await sample(() =>
          new brokenClaims({ user_id: oid(1), offer_id: oid(11) }).save(),
        ),
        await sample(() => brokenClaims.countDocuments({ user_id: oid(1) })),
        await sample(() => brokenOffers.findById(oid(1)).lean()),
        await sample(() => brokenUsers.find({ _id: oid(1) }).lean()),
      ];
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    const adapter = () =>
      new MongoMissingOrderClaimAdapter(claims, offers, users, taps);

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
      await Promise.all([
        claims.deleteMany({}),
        offers.deleteMany({}),
        users.deleteMany({}),
        taps.deleteMany({}),
      ]);
    };

    describeMissingOrderClaimPortContract('MongoDB', () => ({
      port: adapter,
      reset,
      insertClaims: async (rows) => {
        await claims.collection.insertMany(rows.map(stored));
      },
      storedClaims: async () =>
        (await claims.collection.find({}, { sort: { _id: 1 } }).toArray()).map(
          (row) => {
            const out: Row = { ...row };
            delete out.__v;
            for (const field of ID_FIELDS) {
              const value = out[field];
              if (value instanceof Types.ObjectId)
                out[field] = value.toHexString();
            }
            return out;
          },
        ),
      insertOffers: async (rows) => {
        await offers.collection.insertMany(rows.map(stored));
      },
      insertUsers: async (rows) => {
        await users.collection.insertMany(rows.map(stored));
      },
      insertTaps: async (rows) => {
        await taps.collection.insertMany(rows.map(stored));
      },
      idAt,
      brokenPort: () =>
        new MongoMissingOrderClaimAdapter(
          brokenClaims,
          brokenOffers,
          brokenUsers,
          brokenTaps,
        ),
      isStoreDownError: (error) =>
        error instanceof Error &&
        downSamples.some(
          (sample) =>
            sample.name === error.name && sample.message === error.message,
        ),
    }));

    describe('on MongoDB only', () => {
      beforeEach(reset);

      const commands = exactCommandLog(
        () => connection,
        ['missionorders', 'offers', 'users', 'tracking_taps'],
      );
      /** Every command one call sends, whole, as the driver was handed it. */
      async function sent(call: () => unknown): Promise<string[]> {
        await commands.begin();
        try {
          await call();
        } finally {
          // read below
        }
        return (await commands.end()) as string[];
      }
      const member = idAt(1);
      const newClaim = (extra: Partial<NewMissingOrderClaim> = {}) =>
        ({
          user_id: member,
          offer_id: idAt(11),
          customer_snapshot: { name: 'M', email: 'm@example.com', phone: null },
          offer_snapshot: {
            source: 'involve',
            provider_offer_id: 501,
            name: 'S',
          },
          evidence_refs: [],
          order_id: 'ORD-1',
          purchase_date: new Date('2026-11-05T00:00:00.000Z'),
          remarks: 'R',
          order_amount: 10,
          currency: 'THB',
          status: 'pending',
          notes: [],
          schema_version: 2,
          dedupe_key: 'key-1',
          ...extra,
        }) as NewMissingOrderClaim;

      it('reads the claim offer with one find of the id and the four fields, limit one', async () => {
        expect(await sent(() => adapter().findClaimOffer(idAt(11)))).toEqual([
          `{"find":"offers","filter":{"_id":{"$oid":"${idAt(11)}"}},"projection":{"source":1,"offer_id":1,"offer_name":1,"offer_name_display":1},"limit":1,"singleBatch":true}`,
        ]);
      });

      it('looks for an open claim with one find of the whole number, case-blind, for the member, not rejected, reading _id', async () => {
        expect(
          await sent(() => adapter().hasOpenClaimForOrder(member, 'ORD-7201')),
        ).toEqual([
          `{"find":"missionorders","filter":{"$or":[{"order_id":{"$regex":"^\\\\s*ORD-7201\\\\s*$","$options":"i"}},{"orderId":{"$regex":"^\\\\s*ORD-7201\\\\s*$","$options":"i"}}],"user_id":{"$oid":"${member}"},"status":{"$ne":"rejected"}},"projection":{"_id":1},"limit":1,"singleBatch":true}`,
        ]);
      });

      it('reads the tap with one find: the member, the programme, success, before the end of the purchase day, newest first, the snapshot fields, limit one, half a second', async () => {
        expect(
          await sent(() =>
            adapter().findClaimTapSnapshot({
              userId: member,
              partner: 'involve',
              providerOfferId: 501,
              purchaseDate: new Date('2026-11-10T00:00:00.000Z'),
            }),
          ),
        ).toEqual([
          `{"find":"tracking_taps","filter":{"user_id":{"$oid":"${member}"},"offer_id":501,"partner":"involve","result":"success","occurred_at":{"$lt":{"$date":"2026-11-11T00:00:00.000Z"}}},"sort":{"occurred_at":-1},"projection":{"_id":1,"occurred_at":1,"partner":1,"flow":1,"result":1,"user_id":1,"client_platform":1,"client_version":1},"limit":1,"singleBatch":true,"maxTimeMS":500}`,
        ]);
      });

      it.each([
        ['without a tap', {}, [] as string[]],
        [
          'with a tap',
          {
            tap_id: idAt(300),
            tap_occurred_at: new Date('2026-11-04T08:00:00.000Z'),
            tap_partner: 'involve',
            tap_flow: 'shop_now',
            tap_client_platform: 'android',
            tap_client_version: '1.2.3',
          },
          [
            'tap_id',
            'tap_occurred_at',
            'tap_partner',
            'tap_flow',
            'tap_client_platform',
            'tap_client_version',
          ],
        ],
      ])(
        'stores a claim %s with one insert and no read before it, the fields in the schema order',
        async (_name, tap, tapKeys) => {
          const log = await sent(() =>
            adapter().createMissingOrderClaim(newClaim(tap)),
          );

          expect(log).toHaveLength(1);
          const insert = JSON.parse(log[0]) as {
            insert: string;
            documents: Row[];
            ordered: boolean;
          };
          expect(Object.keys(insert)).toEqual([
            'insert',
            'documents',
            'ordered',
          ]);
          expect(insert.insert).toBe('missionorders');
          expect(insert.documents).toHaveLength(1);
          expect(Object.keys(insert.documents[0])).toEqual([
            'offer_id',
            'customer_snapshot',
            'offer_snapshot',
            'order_id',
            'purchase_date',
            'order_amount',
            'currency',
            'remarks',
            'evidence_refs',
            'notes',
            'assigned_to',
            'resolution_note',
            'rejection_reason',
            'rejection_reason_type',
            'resolved_at',
            'schema_version',
            'dedupe_key',
            'attachments',
            'user_id',
            'status',
            'partner_submitted_at',
            'partner_submitted_by',
            'partner_submitted_by_name',
            'partner_submitted_to',
            'partner_record_status',
            'partner_record_linked_at',
            'resolved_by',
            ...tapKeys,
            '_id',
            'createdAt',
            'updatedAt',
            '__v',
          ]);
          expect(insert.documents[0].user_id).toEqual({ $oid: member });
          expect(insert.documents[0].offer_id).toEqual({ $oid: idAt(11) });
          expect(insert.documents[0].__v).toBe(0);
        },
      );

      it('stores a claim with a tap with the tap id as an id and the other tap fields as given, in the insert and on the server', async () => {
        const tap = {
          tap_id: idAt(300),
          tap_occurred_at: new Date('2026-11-04T08:00:00.000Z'),
          tap_partner: 'involve',
          tap_flow: 'shop_now',
          tap_client_platform: 'android',
          tap_client_version: '1.2.3',
        };

        const log = await sent(() =>
          adapter().createMissingOrderClaim(newClaim(tap)),
        );

        expect(log).toHaveLength(1);
        const document = (JSON.parse(log[0]) as { documents: Row[] })
          .documents[0];
        expect(
          Object.entries(document).filter(([key]) => key.startsWith('tap_')),
        ).toEqual([
          ['tap_id', { $oid: idAt(300) }],
          ['tap_occurred_at', { $date: '2026-11-04T08:00:00.000Z' }],
          ['tap_partner', 'involve'],
          ['tap_flow', 'shop_now'],
          ['tap_client_platform', 'android'],
          ['tap_client_version', '1.2.3'],
        ]);
        expect(document.user_id).toEqual({ $oid: member });
        expect(document.offer_id).toEqual({ $oid: idAt(11) });
        // Read outside the port, as the server holds it: an id, not its text.
        const rows = await claims.collection.find({}).toArray();
        expect(rows).toHaveLength(1);
        const row: Row = rows[0];
        expect(row.tap_id).toBeInstanceOf(Types.ObjectId);
        expect(String(row.tap_id)).toBe(idAt(300));
        expect(row.user_id).toBeInstanceOf(Types.ObjectId);
        expect(row.offer_id).toBeInstanceOf(Types.ObjectId);
      });

      it("reads a page with a find of the member's claims with the skip and the limit and no sort, then the offers and the members, then counts", async () => {
        await claims.collection.insertMany(
          [1, 2, 3].map((n) =>
            stored({
              _id: idAt(100 + n),
              user_id: member,
              offer_id: idAt(10 + n),
              order_id: `ORD-${n}`,
              status: 'pending',
            }),
          ),
        );
        const query = { search: 'ORD', status: 'pending' as const };

        const page = await sent(() =>
          adapter().listClaims(member, query, { skip: 1, limit: 5 }),
        );
        const count = await sent(() => adapter().countClaims(member, query));

        const filter = `{"$or":[{"order_id":{"$regex":"ORD","$options":"i"}},{"orderId":{"$regex":"ORD","$options":"i"}}],"status":"pending","user_id":{"$oid":"${member}"}}`;
        expect(page).toEqual([
          `{"find":"missionorders","filter":${filter},"skip":1,"limit":5}`,
          `{"find":"offers","filter":{"_id":{"$in":[{"$oid":"${idAt(12)}"},{"$oid":"${idAt(13)}"}]}},"projection":{"offer_name":1}}`,
          `{"find":"users","filter":{"_id":{"$in":[{"$oid":"${member}"}]}},"projection":{"name":1,"email":1}}`,
        ]);
        expect(count).toEqual([
          `{"aggregate":"missionorders","pipeline":[{"$match":${filter}},{"$group":{"_id":1,"n":{"$sum":1}}}],"cursor":{}}`,
        ]);
      });

      it('sends no offer and no member read for a page with no claim', async () => {
        const page = await sent(() =>
          adapter().listClaims(member, { search: '' }, { skip: 0, limit: 5 }),
        );

        expect(page).toHaveLength(1);
        expect(page[0]).toContain('"find":"missionorders"');
      });

      it('sends the offers a page names as the ids are stored: an id and the same id as text apart, null kept, each once', async () => {
        await claims.collection.insertMany([
          stored({
            _id: idAt(101),
            user_id: member,
            offer_id: idAt(11),
            order_id: 'A',
          }),
          stored({
            _id: idAt(102),
            user_id: member,
            offer_id: idAt(11),
            order_id: 'B',
          }),
          { _id: oid(103), user_id: oid(1), offer_id: null, order_id: 'C' },
          { _id: oid(104), user_id: oid(1), offer_id: idAt(11), order_id: 'D' },
          { _id: oid(105), user_id: oid(1), order_id: 'E' },
        ]);

        const page = await sent(() =>
          adapter().listClaims(member, { search: '' }, { skip: 0, limit: 10 }),
        );

        expect(page[1]).toBe(
          `{"find":"offers","filter":{"_id":{"$in":[{"$oid":"${idAt(11)}"},null,{"$oid":"${idAt(11)}"}]}},"projection":{"offer_name":1}}`,
        );
      });

      it('starts the member read though the offer read fails on an id that is not an id', async () => {
        await claims.collection.insertOne({
          _id: oid(104),
          user_id: oid(1),
          offer_id: 'not-an-id',
          order_id: 'D',
        });

        const page = await sent(() =>
          adapter()
            .listClaims(member, { search: '' }, { skip: 0, limit: 10 })
            .catch(() => undefined),
        );

        expect(page.map((command) => command.slice(0, 15))).toEqual([
          '{"find":"missio',
          '{"find":"users"',
        ]);
      });

      it('fails the whole page when only the members lookup fails', async () => {
        await claims.collection.insertOne(
          stored({
            _id: idAt(101),
            user_id: member,
            offer_id: idAt(11),
            order_id: 'A',
          }),
        );
        await offers.collection.insertOne(
          stored({
            _id: idAt(11),
            source: 'involve',
            offer_id: 501,
            offer_name: 'Shop 1',
          }),
        );
        const query = { search: '' };
        const page = { skip: 0, limit: 10 };
        // The real models, but for the users view, which fails every read.
        const membersDown = new MongoMissingOrderClaimAdapter(
          claims,
          offers,
          brokenUsers,
          taps,
        );

        await expect(
          adapter().listClaims(member, query, page),
        ).resolves.toHaveLength(1);
        // downSamples[4] is what a read of the failing users view raises.
        await expect(
          membersDown.listClaims(member, query, page),
        ).rejects.toThrow(downSamples[4].message);
      });

      it('has the unique partial index on dedupe_key the duplicate refusal rests on', async () => {
        const index = (await claims.collection.indexes()).find(
          (candidate) => candidate.name === 'missionorder_dedupe_key_unique',
        );

        expect(index).toEqual(
          expect.objectContaining({
            key: { dedupe_key: 1 },
            unique: true,
            partialFilterExpression: { dedupe_key: { $type: 'string' } },
          }),
        );
      });

      it('refuses the second of two claims with one dedupe key sent at once, and stores exactly one', async () => {
        const settled = await Promise.allSettled([
          adapter().createMissingOrderClaim(newClaim({ order_id: 'RACE-A' })),
          adapter().createMissingOrderClaim(newClaim({ order_id: 'RACE-B' })),
        ]);

        expect(settled.map((result) => result.status).sort()).toEqual([
          'fulfilled',
          'rejected',
        ]);
        const refused = settled.find(
          (result): result is PromiseRejectedResult =>
            result.status === 'rejected',
        );
        expect((refused?.reason as { code?: number } | undefined)?.code).toBe(
          11000,
        );
        expect(await claims.collection.countDocuments({})).toBe(1);
      });
    });
  },
);
