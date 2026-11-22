import mongoose, { Types, type Model } from 'mongoose';

import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';

import {
  mongoAutoReturnCompareSetReturn,
  mongoBackupFindPrimaryRow,
} from './affiliate-lifecycle.mongo.adapter';

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

/**
 * #6398 Part 7b: hand mutants through model spies (adapter exports are not
 * spyable under ESM). Each probe passes on real code and fails with its mutant.
 */
describeLocalMongo(
  'affiliate lifecycle adapter mutants (#6398 Part 7b)',
  () => {
    jest.setTimeout(45_000);
    const database = `affiliate_lifecycle_mut_${process.pid}_${Date.now()}`;
    let connection: mongoose.Connection;
    let offers: Model<Offer>;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      offers = connection.model(Offer.name, OfferSchema);
      await offers.createCollection();
    });

    afterAll(async () => {
      await connection?.db?.dropDatabase();
      await connection?.close();
    });

    const OFFER_REQUIRED = {
      merchant_id: 880001,
      offer_name: 'Mutant probe row',
    } as const;

    async function runProbes(
      probes: Array<() => Promise<void>>,
      mutant: () => void,
    ): Promise<void> {
      for (const pass of probes) {
        await offers.deleteMany({});
        await pass();
      }
      await offers.deleteMany({});
      mutant();
      for (const fail of probes) {
        await expect(fail()).rejects.toThrow();
      }
    }

    it('mongoBackupFindPrimaryRow matches offer_id and merchant_id', async () => {
      const oid = new Types.ObjectId();
      const pass = async () => {
        await offers.create({
          _id: oid,
          source: 'involve',
          offer_id: 8801,
          ...OFFER_REQUIRED,
          status: 'approved',
          disabled: false,
        });
        const row = await mongoBackupFindPrimaryRow(
          offers,
          {
            source: 'involve',
            offer_id: 8801,
            merchant_id: OFFER_REQUIRED.merchant_id,
            deeplink: '',
          },
          500,
        );
        expect(row?._id).toEqual(oid);
      };
      await runProbes([pass], () => {
        jest.spyOn(offers, 'findOne').mockReturnValue({
          select: () => ({
            maxTimeMS: () => ({
              lean: () => ({
                exec: () =>
                  Promise.resolve({ _id: oid, offer_id: 8801, merchant_id: 1 }),
              }),
            }),
          }),
        } as never);
      });
    });

    it('mongoAutoReturnCompareSetReturn returns matchedCount', async () => {
      const oid = new Types.ObjectId();
      const pass = async () => {
        await offers.create({
          _id: oid,
          source: 'optimise',
          offer_id: 8803,
          merchant_id: 880003,
          offer_name: 'Return',
          status: 'approved',
          partner_availability: 'unavailable',
        });
        const matched = await mongoAutoReturnCompareSetReturn(
          offers,
          { _id: oid, partner_availability: 'unavailable' },
          { $set: { partner_availability: 'available' } },
        );
        expect(matched).toBe(1);
      };
      await runProbes([pass], () => {
        jest.spyOn(offers, 'updateOne').mockResolvedValue({
          matchedCount: 0,
          modifiedCount: 0,
          acknowledged: true,
          upsertedCount: 0,
          upsertedId: null,
        });
      });
    });
  },
);
