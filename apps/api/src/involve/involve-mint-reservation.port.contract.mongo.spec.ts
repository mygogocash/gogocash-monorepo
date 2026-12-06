import mongoose, { type Connection, Types } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoInvolveMintReservationAdapter } from './involve-mint-reservation.mongo.adapter';
import type {
  MintReservationHolder,
  MintReservationIdentity,
} from './involve-mint-reservation.port';
import {
  describeInvolveMintReservationPortContract,
  type InvolveMintReservationContractHarness,
  type ReservationSeedRow,
} from './involve-mint-reservation.port.contract';
import { AFFILIATE_MINT_RESERVATION_COLLECTION } from './schemas/affiliate-mint-reservation.schema';
import { Deeplink, DeeplinkSchema } from './schemas/deeplink.schema';
import {
  reservationSeedRow,
  storedReservation,
} from './testing/fake-mint-reservation-collection';

/**
 * #6465 Part 7b: the mint reservation port on a real MongoDB replica set.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 * `involve-mint-reservation.port.contract.fake.spec.ts` runs the same
 * contract in CI.
 *
 * The adapter reaches `affiliate_mint_reservations` through the links'
 * connection, as `InvolveService` does, so it is built over a real Deeplink
 * model. The collection holds only the server's own `_id` index: that is the
 * fence two first takes meet. The retention TTL and the stuck-sweep index
 * are the storage-index port's (#6465 Part 3, pinned by its own contract),
 * and are left out on purpose: the contract's rows expire in February 2027,
 * and a TTL monitor would delete them mid-run once the clock passes that.
 *
 * Rows are seeded with `insertMany(..., { ordered: true })`, so the
 * neighbours the contract stores first are first in natural order too: a
 * filter that lost its `_id` lands on one of them. A seeded member id is
 * stored as an ObjectId, as the service stores it, and read back as hex.
 *
 * The broken port runs on a second database whose reservations collection
 * is a view that fails when read and takes no write, so the adapter meets a
 * real store refusal and not a stub.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const RESERVATIONS = AFFILIATE_MINT_RESERVATION_COLLECTION;

describeLocalMongo(
  'MongoInvolveMintReservationAdapter on a real MongoDB (#6465 Part 7b)',
  () => {
    jest.setTimeout(120_000);
    // A database name holds at most 63 characters; `_failing` is added below.
    const database = `involve_mint_6465_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let adapter: MongoInvolveMintReservationAdapter;
    let brokenAdapter: MongoInvolveMintReservationAdapter;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      const failingDb = connection.useDb(`${database}_failing`, {
        useCache: true,
      });
      await createFailingView(failingDb, `${RESERVATIONS}_base`, RESERVATIONS);
      await connection.db!.createCollection(RESERVATIONS);
      adapter = new MongoInvolveMintReservationAdapter(
        connection.model(Deeplink.name, DeeplinkSchema),
      );
      brokenAdapter = new MongoInvolveMintReservationAdapter(
        failingDb.model(Deeplink.name, DeeplinkSchema),
      );
    });

    afterAll(async () => {
      await connection
        ?.useDb(`${database}_failing`, { useCache: true })
        .dropDatabase()
        .catch(() => undefined);
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    const reservations = () => connection.db!.collection(RESERVATIONS);

    /** Every row as stored, in `_id` order, the member as hex. */
    const storedRows = async (): Promise<ReservationSeedRow[]> => {
      const rows = await reservations()
        .find({}, { sort: { _id: 1 } })
        .toArray();
      return rows.map((row) => reservationSeedRow(row) as ReservationSeedRow);
    };

    function harness(): InvolveMintReservationContractHarness {
      return {
        port: () => adapter,
        brokenPort: () => brokenAdapter,
        reset: async () => {
          await reservations().deleteMany({});
        },
        seed: async (rows) => {
          if (rows.length === 0) return;
          await reservations().insertMany(
            rows.map((row) => storedReservation(row) as never),
            { ordered: true },
          );
        },
        stored: storedRows,
      };
    }

    describeInvolveMintReservationPortContract('MongoDB', harness);

    describe('what only a real store shows', () => {
      const NOW = new Date('2026-11-28T08:00:00.000Z');
      const ID = '7'.repeat(64);
      const MEMBER = 'b1'.repeat(12);
      const HOLDER: MintReservationHolder = {
        ownerToken: 'owner-a',
        attemptToken: 'attempt-a',
      };
      const NEXT: MintReservationHolder = {
        ownerToken: 'owner-c',
        attemptToken: 'attempt-c',
      };
      const IDENTITY: MintReservationIdentity = {
        source: 'involve',
        userId: MEMBER,
        offerId: 7001,
        merchantId: 8001,
        destinationHash: 'c'.repeat(64),
        destinationUrl: 'https://shop.example.test/p/1',
      };
      const at = (offsetMs: number) => new Date(NOW.getTime() + offsetMs);

      beforeEach(async () => {
        await harness().reset();
      });

      it('stores a first take in affiliate_mint_reservations with the id as text, the member as an ObjectId, the ids as numbers and the times as dates', async () => {
        await adapter.acquire(ID, IDENTITY, HOLDER, NOW);

        const [raw] = await reservations().find({}).toArray();
        expect(typeof raw._id).toBe('string');
        expect(raw.user_id).toBeInstanceOf(Types.ObjectId);
        expect((raw.user_id as Types.ObjectId).toHexString()).toBe(MEMBER);
        expect(typeof raw.offer_id).toBe('number');
        expect(raw.lease_expires_at).toBeInstanceOf(Date);
        expect(Object.keys(raw)).toEqual([
          '_id',
          'source',
          'user_id',
          'offer_id',
          'merchant_id',
          'destination_hash',
          'destination_url',
          'status',
          'owner_token',
          'attempt_token',
          'lease_expires_at',
          'expires_at',
          'created_at',
          'updated_at',
        ]);
      });

      it("refuses a second insert of one id with the store's own duplicate-key error, which acquire answers as duplicate", async () => {
        await adapter.acquire(ID, IDENTITY, HOLDER, NOW);

        const refusal = await reservations()
          .insertOne({ _id: ID } as never)
          .catch((error: unknown) => error);

        expect(refusal).toMatchObject({ code: 11000 });
        await expect(
          adapter.acquire(ID, IDENTITY, NEXT, NOW),
        ).resolves.toStrictEqual({ outcome: 'duplicate' });
      });

      it("lets a refused insert that is not a duplicate key escape as the store's own error", async () => {
        const refusal: unknown = await brokenAdapter
          .acquire(ID, IDENTITY, HOLDER, NOW)
          .catch((error: unknown) => error);

        expect(refusal).toBeInstanceOf(Error);
        expect((refusal as Error).name).toBe('MongoServerError');
        expect((refusal as { code?: unknown }).code).not.toBe(11000);
      });

      it.each([
        ['undefined', undefined],
        ['null', null],
        ['a number', 1_764_316_800],
      ])(
        'refuses a member id that is %s, which an ObjectId would take, and stores nothing',
        async (_label, userId) => {
          await expect(
            adapter.acquire(
              ID,
              { ...IDENTITY, userId: userId as never },
              HOLDER,
              NOW,
            ),
          ).rejects.toThrow('24 hex digits');

          await expect(reservations().countDocuments({})).resolves.toBe(0);
        },
      );

      /**
       * Two callers meet on one row, the second sent 0 to 5 ms after the
       * first, in fresh rounds: of two first takes one inserts, and of two
       * reclaimers exactly one wins and holds the row.
       */
      describe('two callers at once, in staggered rounds', () => {
        const OFFSETS_MS = [0, 0, 1, 2, 5];
        const ROUNDS = 8;
        const pause = (ms: number) =>
          new Promise((resolve) => setTimeout(resolve, ms));
        const base = {
          _id: ID,
          source: 'involve',
          user_id: new Types.ObjectId(MEMBER),
          offer_id: 7001,
          merchant_id: 8001,
          destination_hash: 'c'.repeat(64),
          destination_url: 'https://shop.example.test/p/1',
          owner_token: 'owner-b',
          attempt_token: 'attempt-b',
          created_at: at(-3_600_000),
          updated_at: at(-3_600_000),
        };

        it('acquire: one inserted and one duplicate in every round', async () => {
          for (let round = 0; round < ROUNDS; round += 1) {
            for (const offset of OFFSETS_MS) {
              await harness().reset();
              const answers = await Promise.all([
                adapter.acquire(ID, IDENTITY, HOLDER, NOW),
                pause(offset).then(() =>
                  adapter.acquire(ID, IDENTITY, NEXT, NOW),
                ),
              ]);
              expect(answers.map((answer) => answer.outcome).sort()).toEqual([
                'duplicate',
                'inserted',
              ]);
              const winner = answers.find(
                (answer) => answer.outcome === 'inserted',
              );
              expect(await adapter.findById(ID)).toStrictEqual(
                winner?.outcome === 'inserted' ? winner.row : null,
              );
            }
          }
        });

        it.each([
          [
            'reclaimExpiredUnstarted',
            { status: 'reserved', lease_expires_at: at(-1) },
          ],
          [
            'reclaimPreMintFailed',
            {
              status: 'pre_mint_failed',
              lease_expires_at: at(60_000),
              pre_mint_failed_at: at(-60_000),
              failure_code: 'upstream_auth_failed',
            },
          ],
          [
            'reclaimProviderRejected',
            {
              status: 'provider_rejected',
              lease_expires_at: at(-1),
              provider_started_at: at(-60_000),
              provider_rejected_at: at(-60_000),
              provider_status_code: 404,
              failure_code: 'provider_offer_not_found',
            },
          ],
          [
            'reclaimExpiredUncertainProviderStarted',
            {
              status: 'provider_started',
              lease_expires_at: at(-15 * 60 * 1000 - 1),
              provider_started_at: at(-30 * 60 * 1000),
            },
          ],
        ] as const)(
          '%s: exactly one of two reclaimers wins every round, and holds the row',
          async (method, fields) => {
            for (let round = 0; round < ROUNDS; round += 1) {
              for (const offset of OFFSETS_MS) {
                await harness().reset();
                await reservations().insertOne({ ...base, ...fields } as never);
                const answers = await Promise.all([
                  adapter[method](ID, HOLDER, NOW),
                  pause(offset).then(() => adapter[method](ID, NEXT, NOW)),
                ]);
                const winners = answers.filter((answer) => answer !== null);
                expect(winners).toHaveLength(1);
                const [stored] = await storedRows();
                expect(winners[0]).toStrictEqual(stored);
              }
            }
          },
        );
      });
    });
  },
);
