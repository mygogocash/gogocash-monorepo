import { ConflictException } from '@nestjs/common';
import mongoose, { type ClientSession, Types } from 'mongoose';

import { MongoAdminActivityAdapter } from 'src/admin/activity/admin-activity.mongo.adapter';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import {
  AdminActivityEvent,
  AdminActivityEventSchema,
} from 'src/admin/activity/schemas/admin-activity-event.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';

import { MongoBrandReadAdapter } from './brand-read.mongo.adapter';
import { MongoBrandRoutesAdapter } from './brand-routes.mongo.adapter';
import { MongoBrandWriteAdapter } from './brand-write.mongo.adapter';
import { BrandService } from './brand.service';
import { BrandRoute, BrandRouteSchema } from './schemas/brand-route.schema';
import { Brand, BrandSchema } from './schemas/brand.schema';

/**
 * #6464 Part 8 on a REAL replica set: the route write path through
 * `MongoBrandRoutesAdapter`, inside the integrity mutation's transaction
 * (here `connection.transaction`, as integrity v2 runs it). The Plan's
 * rollback rule for the route save's transaction site (`upsertRoute`, the
 * `withIntegrityMutation` branch): a failure after the route write, at the
 * activity append, leaves nothing committed: no route, no legacy coverage,
 * no route mode, no offer country mirror and no activity row. The attach's
 * route writes (`writeRoutesInSession`) roll back with their caller's run
 * the same way. #6464 Part 10: so does the whole Attach (its brand read,
 * its program claim, its Involve duplicate hold), and the legacy Attach's
 * put-back restores the program when its duplicate went to another brand
 * meanwhile. #6464 Part 11: so does the Attach of a pasted Impact link (its
 * read of the program the link already has, its new Impact program, its
 * routes), and a second Attach of that link answers the stored program and
 * stores no second one. Skipped unless QA_LOCAL_MONGO_URI is a loopback URI
 * (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const suite = baseMongoUri ? describe : describe.skip;

const ACTOR = { id: '65f0c0ffee1234567890abce', label: 'Route operator' };

suite(
  'Brand route writes roll back with their run on a real Mongo (#6464 Part 8)',
  () => {
    jest.setTimeout(60_000);

    const database = `brand_routes_service_${process.pid}_${Date.now()}`;
    let connection: mongoose.Connection;
    let brandModel: mongoose.Model<Brand>;
    let offerModel: mongoose.Model<Offer>;
    let routeModel: mongoose.Model<BrandRoute>;
    let activityModel: mongoose.Model<AdminActivityEvent>;
    let activity: AdminActivityService;
    let service: BrandService;
    let routesAdapter: MongoBrandRoutesAdapter;
    let fenced = true;
    let priorIndexesReady: string | undefined;

    beforeAll(async () => {
      priorIndexesReady = process.env.BRAND_AFFILIATE_INDEXES_READY;
      process.env.BRAND_AFFILIATE_INDEXES_READY = 'true';
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      brandModel = connection.model<Brand>(Brand.name, BrandSchema);
      offerModel = connection.model<Offer>(Offer.name, OfferSchema);
      routeModel = connection.model<BrandRoute>(
        BrandRoute.name,
        BrandRouteSchema,
      );
      activityModel = connection.model<AdminActivityEvent>(
        AdminActivityEvent.name,
        AdminActivityEventSchema,
      );
      // A run cannot create a collection its snapshot does not hold.
      for (const model of [
        brandModel,
        offerModel,
        routeModel,
        activityModel,
      ] as mongoose.Model<unknown>[]) {
        await model.createCollection();
      }
      await routeModel.createIndexes();
      activity = new AdminActivityService(
        new MongoAdminActivityAdapter(activityModel as never),
      );
      const categoryIntegrity = {
        withNormalWrite: ({
          legacy,
          enforced,
        }: {
          legacy: () => Promise<unknown>;
          enforced: () => Promise<unknown>;
        }) => (fenced ? enforced() : legacy()),
        withIntegrityMutation: (
          writer: (session: unknown) => Promise<unknown>,
        ) => connection.transaction((session) => writer(session)),
      };
      const unused = {} as never;
      routesAdapter = new MongoBrandRoutesAdapter(
        routeModel as never,
        brandModel as never,
        offerModel as never,
      );
      service = new BrandService(
        brandModel as never,
        offerModel as never,
        routeModel as never,
        unused, // AffiliateProductImport
        unused, // CatalogProduct
        unused, // FeeRate
        unused, // CatalogService
        categoryIntegrity as never,
        unused, // PolicyMediaAssetRegistryService
        unused, // PolicyMediaWriteService
        activity,
        unused, // AffiliateProviderRegistry
        unused, // BrandGrouping
        unused, // ProgrammeRulesService
        undefined, // BrandTermsVersion
        undefined, // BrandCategoryResolver
        new MongoBrandReadAdapter(
          brandModel as never,
          offerModel as never,
          unused, // FeeRate
          routeModel as never,
        ),
        new MongoBrandWriteAdapter(brandModel as never),
        routesAdapter,
      );
    });

    afterAll(async () => {
      if (priorIndexesReady === undefined) {
        delete process.env.BRAND_AFFILIATE_INDEXES_READY;
      } else {
        process.env.BRAND_AFFILIATE_INDEXES_READY = priorIndexesReady;
      }
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    afterEach(() => {
      jest.restoreAllMocks();
      fenced = true;
    });

    /** A legacy brand with one live program in Thailand and one in Vietnam. */
    async function seed() {
      const brandId = new Types.ObjectId();
      const programId = new Types.ObjectId();
      const otherProgramId = new Types.ObjectId();
      await brandModel.collection.insertOne({
        _id: brandId,
        brand_name: `Routed ${brandId.toHexString()}`,
        brand_slug: `routed-${brandId.toHexString()}`,
        default_country: 'TH',
        disabled: false,
        route_mode: 'legacy',
      });
      await offerModel.collection.insertMany([
        {
          _id: programId,
          brand_id: brandId,
          offer_name: 'Main',
          source: 'manual',
          offer_id: `main-${programId.toHexString()}`,
          countries: 'Thailand',
          disabled: false,
          status: 'live',
        },
        {
          _id: otherProgramId,
          brand_id: brandId,
          offer_name: 'Other',
          source: 'manual',
          offer_id: `other-${otherProgramId.toHexString()}`,
          countries: 'Vietnam',
          disabled: false,
          status: 'live',
        },
      ]);
      return { brandId, programId, otherProgramId };
    }

    /** Everything the route path can write, for one brand. */
    async function snapshot(brandId: Types.ObjectId) {
      return {
        brand: await brandModel.collection.findOne({ _id: brandId }),
        offers: await offerModel.collection
          .find({ brand_id: brandId })
          .sort({ _id: 1 })
          .toArray(),
        routes: await routeModel.collection
          .find({ brand_id: brandId })
          .sort({ _id: 1 })
          .toArray(),
        activity: await activityModel.collection
          .find({ 'metadata.brand_id': String(brandId) })
          .toArray(),
      };
    }

    it('a fenced route save commits the route, the legacy coverage, the route mode, the country mirror and the activity row together', async () => {
      const { brandId, programId } = await seed();

      const route = await service.upsertRoute(
        String(brandId),
        { integration_id: String(programId), country: 'Malaysia', priority: 2 },
        ACTOR,
      );

      const after = await snapshot(brandId);
      const routeId = String((route as unknown as { _id: unknown })._id);
      expect(after.brand?.route_mode).toBe('route-priority');
      expect(
        after.routes.map((row) => [String(row.integration_id), row.country]),
      ).toEqual(
        expect.arrayContaining([
          [String(programId), 'Thailand'],
          [String(programId), 'Malaysia'],
        ]),
      );
      expect(routeId).toBe(
        String(after.routes.find((row) => row.country === 'Malaysia')?._id),
      );
      expect(
        after.offers.find((row) => String(row._id) === String(programId))
          ?.countries,
      ).toBe('Thailand, Malaysia');
      expect(
        await activityModel.collection.countDocuments({
          action: 'brand.route.upserted',
          entity_id: routeId,
        }),
      ).toBe(1);
      // The snapshot's activity filter finds that row, so the rollback
      // comparison below covers the activity collection too.
      expect(after.activity.map((row) => row.entity_id)).toEqual([routeId]);
    });

    it('a fenced route save that fails at the activity append leaves nothing committed', async () => {
      const { brandId, programId } = await seed();
      const before = await snapshot(brandId);
      const failure = new Error(
        'the activity append fails after the route write',
      );
      jest.spyOn(activity, 'appendRequired').mockRejectedValueOnce(failure);

      await expect(
        service.upsertRoute(
          String(brandId),
          {
            integration_id: String(programId),
            country: 'Malaysia',
            priority: 2,
          },
          ACTOR,
        ),
      ).rejects.toBe(failure);

      expect(await snapshot(brandId)).toStrictEqual(before);
      expect(before.routes).toEqual([]);
      expect(before.brand?.route_mode).toBe('legacy');
    });

    it("the attach's route writes roll back with their caller's run", async () => {
      const { brandId, programId } = await seed();
      const before = await snapshot(brandId);
      const failure = new Error('the attach fails after its route writes');
      const writeRoutesInSession = (
        service as unknown as {
          writeRoutesInSession: (
            brandId: Types.ObjectId,
            integrationId: Types.ObjectId,
            countries: string[],
            priority: number,
            enabled: boolean,
            session?: ClientSession,
          ) => Promise<void>;
        }
      ).writeRoutesInSession.bind(service);

      await expect(
        connection.transaction(async (session) => {
          await writeRoutesInSession(
            brandId,
            programId,
            ['Thailand', 'Laos'],
            4,
            true,
            session,
          );
          throw failure;
        }),
      ).rejects.toBe(failure);

      expect(await snapshot(brandId)).toStrictEqual(before);
    });

    it('a legacy route save writes outside any transaction and keeps its route when the activity append then fails', async () => {
      fenced = false;
      const { brandId, programId } = await seed();
      const failure = new Error('the legacy activity append fails');
      jest.spyOn(activity, 'append').mockRejectedValueOnce(failure);

      await expect(
        service.upsertRoute(
          String(brandId),
          {
            integration_id: String(programId),
            country: 'Malaysia',
            priority: 2,
          },
          ACTOR,
        ),
      ).rejects.toBe(failure);

      const after = await snapshot(brandId);
      expect(after.brand?.route_mode).toBe('route-priority');
      expect(after.routes.map((row) => row.country)).toContain('Malaysia');
    });
    const STORED_AT = new Date('2026-01-02T03:04:05.000Z');

    /**
     * #6464 Part 10: a route-priority brand with an approved, live Involve
     * program already in it, and that campaign's legacy row (no source) in
     * no brand.
     */
    async function seedAttach() {
      const brandId = new Types.ObjectId();
      const candidateId = new Types.ObjectId();
      const duplicateId = new Types.ObjectId();
      const campaign = 640_000 + Math.floor(Math.random() * 9_000);
      await brandModel.collection.insertOne({
        _id: brandId,
        brand_name: `Attached ${brandId.toHexString()}`,
        brand_slug: `attached-${brandId.toHexString()}`,
        default_country: 'TH',
        disabled: false,
        route_mode: 'route-priority',
      });
      await offerModel.collection.insertMany([
        {
          _id: candidateId,
          source: 'involve',
          offer_id: campaign,
          merchant_id: campaign,
          offer_name: 'Old name',
          brand_id: brandId,
          sync_mode: 'managed',
          partner_availability: 'available',
          status: 'approved',
          disabled: false,
          tracking_link: `https://invol.co/aff_m?offer_id=${campaign}`,
          countries: 'Vietnam',
          cashback_allowed: true,
          updatedAt: STORED_AT,
        },
        {
          _id: duplicateId,
          offer_id: campaign,
          merchant_id: campaign,
          offer_name: 'Legacy row',
          updatedAt: STORED_AT,
        },
      ]);
      const dto = {
        source: 'involve',
        sync_mode: 'managed',
        integration_id: String(candidateId),
        countries: ['Thailand'],
      };
      return { brandId, candidateId, duplicateId, dto };
    }

    async function attachSnapshot(
      brandId: Types.ObjectId,
      duplicateId: Types.ObjectId,
    ) {
      return {
        ...(await snapshot(brandId)),
        duplicate: await offerModel.collection.findOne({ _id: duplicateId }),
      };
    }

    it('a fenced Attach commits the claim, the duplicate hold, the route and the activity row together', async () => {
      const { brandId, candidateId, duplicateId, dto } = await seedAttach();

      await service.attachIntegration(String(brandId), dto as never, ACTOR);

      const after = await attachSnapshot(brandId, duplicateId);
      const claimed = after.offers.find(
        (row) => String(row._id) === String(candidateId),
      );
      expect(claimed).toMatchObject({
        offer_name: `Attached ${brandId.toHexString()}`,
        countries: 'Thailand',
        countries_iso: ['TH'],
        status: 'approved',
      });
      expect(claimed?.updatedAt).not.toEqual(STORED_AT);
      expect(after.routes.map((row) => row.country)).toEqual(['Thailand']);
      expect(after.duplicate?.brand_id).toBeUndefined();
      expect(after.duplicate?.updatedAt).not.toEqual(STORED_AT);
      expect(
        await activityModel.collection.countDocuments({
          action: 'brand.integration.attached',
          entity_id: String(candidateId),
        }),
      ).toBe(1);
    });

    it('a fenced Attach that fails at the activity append leaves the program, its duplicate and the routes as they were', async () => {
      const { brandId, duplicateId, dto } = await seedAttach();
      const before = await attachSnapshot(brandId, duplicateId);
      const failure = new Error('the activity append fails after the attach');
      jest.spyOn(activity, 'appendRequired').mockRejectedValueOnce(failure);

      await expect(
        service.attachIntegration(String(brandId), dto as never, ACTOR),
      ).rejects.toBe(failure);

      expect(await attachSnapshot(brandId, duplicateId)).toStrictEqual(before);
      expect(before.routes).toEqual([]);
      expect(before.duplicate?.updatedAt).toEqual(STORED_AT);
    });

    it('a legacy Attach whose duplicate goes to another brand after the claim puts the program back as it was read, writes no route, and answers 409', async () => {
      fenced = false;
      const { brandId, candidateId, duplicateId, dto } = await seedAttach();
      const otherBrandId = new Types.ObjectId();
      const read = await offerModel.collection.findOne({ _id: candidateId });
      const claim = routesAdapter.claimProgram.bind(routesAdapter);
      jest
        .spyOn(routesAdapter, 'claimProgram')
        .mockImplementationOnce(async (...args) => {
          const claimed = await claim(...args);
          // A grouping racing this Attach puts the duplicate in another
          // brand between the hold and the second look.
          await offerModel.collection.updateOne(
            { _id: duplicateId },
            { $set: { brand_id: otherBrandId } },
          );
          return claimed;
        });

      await expect(
        service.attachIntegration(String(brandId), dto as never, ACTOR),
      ).rejects.toBeInstanceOf(ConflictException);

      const after = await attachSnapshot(brandId, duplicateId);
      const putBack = after.offers.find(
        (row) => String(row._id) === String(candidateId),
      );
      const { updatedAt: readAt, ...asRead } = read!;
      const { updatedAt: putBackAt, ...restored } = putBack!;
      expect(restored).toStrictEqual(asRead);
      expect(readAt).toEqual(STORED_AT);
      expect(putBackAt).not.toEqual(STORED_AT);
      expect(after.routes).toEqual([]);
      expect(after.activity).toEqual([]);
    });

    /** #6464 Part 11: a route-priority brand with no program, and an Impact click URL. */
    async function seedImpactAttach() {
      const brandId = new Types.ObjectId();
      const campaign = 650_000 + Math.floor(Math.random() * 9_000);
      await brandModel.collection.insertOne({
        _id: brandId,
        brand_name: `Impact ${brandId.toHexString()}`,
        brand_slug: `impact-${brandId.toHexString()}`,
        default_country: 'TH',
        disabled: false,
        route_mode: 'route-priority',
      });
      const dto = {
        source: 'impact',
        sync_mode: 'manual',
        tracking_link: `https://shop.example/c/6999675/1/${campaign}`,
        countries: ['Thailand'],
      };
      return { brandId, campaign, dto };
    }

    it('a fenced Impact Attach commits the new Impact program, its route and the activity row together', async () => {
      const { brandId, campaign, dto } = await seedImpactAttach();

      const answer = await service.attachIntegration(
        String(brandId),
        dto as never,
        ACTOR,
      );

      const after = await snapshot(brandId);
      expect(after.offers).toHaveLength(1);
      expect(after.offers[0]).toMatchObject({
        offer_id: campaign,
        provider_external_id: String(campaign),
        source: 'impact',
        sync_mode: 'manual',
        status: 'pending_review',
        disabled: true,
        tracking_link: dto.tracking_link,
        countries: 'Thailand',
      });
      expect(String(answer._id)).toBe(String(after.offers[0]._id));
      expect(
        after.routes.map((row) => [String(row.integration_id), row.country]),
      ).toEqual([[String(after.offers[0]._id), 'Thailand']]);
      expect(
        await activityModel.collection.countDocuments({
          action: 'brand.integration.attached',
          entity_id: String(after.offers[0]._id),
        }),
      ).toBe(1);
    });

    it('a fenced Impact Attach that fails at the activity append stores no Impact program and no route', async () => {
      const { brandId, dto } = await seedImpactAttach();
      const before = await snapshot(brandId);
      const failure = new Error(
        'the activity append fails after the Impact program',
      );
      jest.spyOn(activity, 'appendRequired').mockRejectedValueOnce(failure);

      await expect(
        service.attachIntegration(String(brandId), dto as never, ACTOR),
      ).rejects.toBe(failure);

      expect(await snapshot(brandId)).toStrictEqual(before);
      expect(before.offers).toEqual([]);
      expect(before.routes).toEqual([]);
    });

    it('a second Attach of the same Impact link answers the stored program and stores no second program or route', async () => {
      const { brandId, dto } = await seedImpactAttach();
      const first = await service.attachIntegration(
        String(brandId),
        dto as never,
        ACTOR,
      );
      const afterFirst = await snapshot(brandId);

      const second = await service.attachIntegration(
        String(brandId),
        { ...dto, countries: ['Vietnam'] } as never,
        ACTOR,
      );

      const afterSecond = await snapshot(brandId);
      expect(String(second._id)).toBe(String(first._id));
      expect(afterSecond.offers).toStrictEqual(afterFirst.offers);
      expect(afterSecond.routes).toStrictEqual(afterFirst.routes);
    });
  },
);
