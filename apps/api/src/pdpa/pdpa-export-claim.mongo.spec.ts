import { HttpException } from '@nestjs/common';
import mongoose, { type Connection, type Model, Types } from 'mongoose';

import { BrandedEmailRenderer } from 'src/email/branded-email.renderer';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';

import { MongoPdpaExportAdapter } from './pdpa-export.mongo.adapter';
import { PdpaExportService } from './pdpa-export.service';
import type { PdpaDataBundle } from './pdpa-gather.service';
import {
  DataExportClaim,
  DataExportClaimSchema,
} from './schemas/data-export-claim.schema';
import {
  DataExportRequest,
  DataExportRequestSchema,
} from './schemas/data-export-request.schema';

/**
 * P-M1 (#5862) on a REAL MongoDB: the export slot is held by the unique
 * `_id` of `data-export-claim`. An upsert whose filter also carries a range
 * on `claimedAt` inserts when the slot is free, updates a stale one, and
 * fails a held one with E11000, which the server does not retry as an
 * update. Ten requests from one member sent together then produce one
 * gather, one zip and one email; the unit spec's in-memory claim store is
 * built on these answers.
 *
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const MINUTE_MS = 60 * 1000;
const ALREADY_REQUESTED =
  'You already requested a data export in the last 24 hours. Please try again tomorrow.';
/** R1-L2 (#5862 review round 1): the refusal while another export runs. */
const STILL_PREPARING =
  'A data export is already being prepared. Check your email, or try again in a few minutes.';

const bundle = (): PdpaDataBundle =>
  ({
    profile: { email: 'seeker@example.com' },
    myCashbacks: [],
    withdrawMethods: [],
    withdrawals: [],
    favoriteOffers: [],
    missionOrders: [],
    points: [],
    socialRewards: [],
    deeplinks: [],
    affiliateMintReservations: [],
    manualOfferActivations: [],
    gototrackSettings: null,
    goGoPassEnrollment: null,
    goGoPassMembership: null,
    termsAcceptances: [],
    termsDecisions: [],
    spendWallets: [],
    spendCategories: [],
    spendTxs: [],
    supportThreads: [],
    supportMessages: [],
    commerceOrders: [],
    playIntegrityChallenges: [],
    playIntegrityVerdicts: [],
    savedItems: [],
    dailyCheckins: [],
    campaignUpdates: [],
    campaignUpdatesReadState: null,
    trackingTaps: [],
    goGoPassBilling: [],
    signIns: [],
  }) as PdpaDataBundle;

describeLocalMongo(
  'PdpaExportService export slot on a real MongoDB (P-M1, #5862)',
  () => {
    jest.setTimeout(60_000);
    const database = `pdpa_export_claim_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let requestModel: Model<DataExportRequest>;
    let claimModel: Model<DataExportClaim>;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      if (connection.db.databaseName !== database) {
        throw new Error('refusing to run outside the throwaway database');
      }
      requestModel = connection.model(
        DataExportRequest.name,
        DataExportRequestSchema,
      ) as unknown as Model<DataExportRequest>;
      claimModel = connection.model(
        DataExportClaim.name,
        DataExportClaimSchema,
      ) as unknown as Model<DataExportClaim>;
      await requestModel.createCollection();
      await claimModel.createCollection();
    });

    afterAll(async () => {
      if (connection) {
        await connection.dropDatabase();
        await connection.close();
      }
    });

    function makeService() {
      const gatherForUser = jest.fn(async () => bundle());
      const sendEmail = jest.fn(async () => ({ providerMessageId: 'msg-1' }));
      const service = new PdpaExportService(
        new MongoPdpaExportAdapter(requestModel, claimModel),
        { gatherForUser } as never,
        { sendEmail } as never,
        {} as never,
        new BrandedEmailRenderer({
          get: () => 'https://logo.test/gogocash-logo.png',
        } as never),
      );
      const zip = jest.spyOn(service, 'buildZipArchive');
      return { service, gatherForUser, sendEmail, zip };
    }

    it('an upsert on a held slot fails with E11000 and is not retried as an update; a free slot is inserted and a stale one taken over', async () => {
      const memberId = new Types.ObjectId();
      const staleCutoff = () => new Date(Date.now() - 15 * MINUTE_MS);
      const claim = (token: string) =>
        claimModel.updateOne(
          { _id: memberId, claimedAt: { $lt: staleCutoff() } },
          { $set: { claimedAt: new Date(), token } },
          { upsert: true },
        );

      await expect(claim('first')).resolves.toMatchObject({ upsertedCount: 1 });
      await expect(claim('second')).rejects.toMatchObject({ code: 11000 });
      expect(await claimModel.findById(memberId).lean()).toMatchObject({
        token: 'first',
      });

      await claimModel.updateOne(
        { _id: memberId },
        { $set: { claimedAt: new Date(Date.now() - 16 * MINUTE_MS) } },
      );
      await expect(claim('third')).resolves.toMatchObject({ modifiedCount: 1 });
      expect(await claimModel.findById(memberId).lean()).toMatchObject({
        token: 'third',
      });
    });

    it('given ten requests from one member at once > then one gathers, zips and emails, nine are told it is being prepared, and the slot is given back', async () => {
      const memberHex = new Types.ObjectId().toHexString();
      const { service, gatherForUser, sendEmail, zip } = makeService();
      let openGather!: () => void;
      const gatherGate = new Promise<void>((resolve) => {
        openGather = resolve;
      });
      gatherForUser.mockImplementation(async () => {
        await gatherGate;
        return bundle();
      });
      // The gather opens once nine requests are refused, or after 5 seconds
      // when they are not, so a broken slot fails the counts instead of hanging.
      let refusedSoFar = 0;
      const fallback = setTimeout(() => openGather(), 5_000);

      const results = await Promise.allSettled(
        Array.from({ length: 10 }, () =>
          service.requestDataExport(memberHex, 'en').catch((error: unknown) => {
            refusedSoFar += 1;
            if (refusedSoFar === 9) openGather();
            throw error;
          }),
        ),
      );
      clearTimeout(fallback);

      const refused = results.filter(
        (r): r is PromiseRejectedResult => r.status === 'rejected',
      );
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect(refused).toHaveLength(9);
      for (const { reason } of refused) {
        expect(reason).toBeInstanceOf(HttpException);
        expect((reason as HttpException).getStatus()).toBe(429);
        expect((reason as HttpException).getResponse()).toBe(STILL_PREPARING);
      }
      expect(gatherForUser).toHaveBeenCalledTimes(1);
      expect(zip).toHaveBeenCalledTimes(1);
      expect(sendEmail).toHaveBeenCalledTimes(1);
      const memberId = new Types.ObjectId(memberHex);
      expect(await requestModel.find({ userId: memberId }).lean()).toEqual([
        expect.objectContaining({ status: 'sent' }),
      ]);
      expect(await claimModel.countDocuments({ _id: memberId })).toBe(0);

      // A request later that day is refused by the sent row.
      await expect(
        service.requestDataExport(memberHex, 'en'),
      ).rejects.toMatchObject({ status: 429, response: ALREADY_REQUESTED });
      expect(gatherForUser).toHaveBeenCalledTimes(1);
    });

    it('given a slot left 16 minutes ago > then a new request takes it over and goes ahead; a slot taken a minute ago refuses it', async () => {
      const stale = new Types.ObjectId();
      const fresh = new Types.ObjectId();
      await claimModel.collection.insertMany([
        {
          _id: stale,
          claimedAt: new Date(Date.now() - 16 * MINUTE_MS),
          token: 'crashed',
        },
        {
          _id: fresh,
          claimedAt: new Date(Date.now() - MINUTE_MS),
          token: 'in-flight',
        },
      ] as never);
      const { service, sendEmail } = makeService();

      await expect(
        service.requestDataExport(stale.toHexString(), 'en'),
      ).resolves.toMatchObject({ status: 'sent' });
      expect(await claimModel.countDocuments({ _id: stale })).toBe(0);

      await expect(
        service.requestDataExport(fresh.toHexString(), 'en'),
      ).rejects.toMatchObject({ status: 429, response: STILL_PREPARING });
      expect(await claimModel.findById(fresh).lean()).toMatchObject({
        token: 'in-flight',
      });
      expect(sendEmail).toHaveBeenCalledTimes(1);
    });
  },
);
