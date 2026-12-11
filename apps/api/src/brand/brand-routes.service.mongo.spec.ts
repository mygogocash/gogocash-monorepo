import { ConflictException, NotFoundException } from '@nestjs/common';
import mongoose, { type ClientSession, Types } from 'mongoose';

import { MongoAdminActivityAdapter } from 'src/admin/activity/admin-activity.mongo.adapter';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import {
  AdminActivityEvent,
  AdminActivityEventSchema,
} from 'src/admin/activity/schemas/admin-activity-event.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  BrandTermsVersion,
  BrandTermsVersionSchema,
} from 'src/withdraw/schemas/brand-terms-version.schema';
import { FeeRate, FeeRateSchema } from 'src/withdraw/schemas/feeRate.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';

import { MongoBrandReadAdapter } from './brand-read.mongo.adapter';
import { MongoBrandRoutesAdapter } from './brand-routes.mongo.adapter';
import { MongoBrandWriteAdapter } from './brand-write.mongo.adapter';
import { MongoBrandOpsAdapter } from './brand-ops.mongo.adapter';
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
 * stores no second one. #6464 Part 12: the Impact CSV bulk commit runs one
 * Attach (one run) per row, so a row that fails leaves the rows before it
 * as committed and stores nothing for itself; its commission re-run writes
 * the rates on the brand's stored Impact program, and a program set to
 * Manual after the preview keeps its typed rate. #6464 Part 13: the
 * integration save (`updateIntegration`) reads the brand, the program's
 * source and its stored terms, and writes the program, through the port:
 * a save writes the patched fields on that program only and appends one
 * terms version; the same save sent twice appends no second version; two
 * saves of different fields at once both land; a program of another brand
 * and an AccessTrade link on a manual program write nothing. Skipped unless
 * QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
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
    let feeRateModel: mongoose.Model<FeeRate>;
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
      // #6464 Part 12: the bulk import reads Fee Structure's `system` fee.
      feeRateModel = connection.model<FeeRate>(FeeRate.name, FeeRateSchema);
      // A run cannot create a collection its snapshot does not hold.
      for (const model of [
        brandModel,
        offerModel,
        routeModel,
        activityModel,
        feeRateModel,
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
        unused, // CatalogService
        categoryIntegrity as never,
        unused, // PolicyMediaAssetRegistryService
        unused, // PolicyMediaWriteService
        activity,
        unused, // AffiliateProviderRegistry
        unused, // ProgrammeRulesService
        undefined, // BrandCategoryResolver
        new MongoBrandReadAdapter(
          brandModel as never,
          offerModel as never,
          feeRateModel as never,
          routeModel as never,
        ),
        new MongoBrandWriteAdapter(brandModel as never),
        routesAdapter,
        new MongoBrandOpsAdapter(
          brandModel as never,
          offerModel as never,
          unused, // AffiliateProductImport
          unused, // CatalogProduct
          feeRateModel as never,
          unused, // BrandGrouping
        ),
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

    /** #6464 Part 12: a live, route-priority brand with a name of its own. */
    async function seedBulkBrand(extra: Record<string, unknown> = {}) {
      const brandId = new Types.ObjectId();
      const brandName = `Bulk ${brandId.toHexString()}`;
      await brandModel.collection.insertOne({
        _id: brandId,
        brand_name: brandName,
        brand_slug: `bulk-${brandId.toHexString()}`,
        default_country: 'Vietnam',
        disabled: false,
        route_mode: 'route-priority',
        ...extra,
      });
      return { brandId, brandName };
    }

    /** #6464 Part 12: an attached Impact program, typed 3% while the partner paid 5%. */
    async function seedImpactProgram(
      brandId: Types.ObjectId,
      feeMode: 'auto' | 'manual',
    ) {
      const programId = new Types.ObjectId();
      const campaign = 660_000 + Math.floor(Math.random() * 9_000);
      const tracking_link = `https://shop.example/c/6999675/1/${campaign}`;
      await offerModel.collection.insertOne({
        _id: programId,
        brand_id: brandId,
        offer_id: campaign,
        merchant_id: campaign,
        provider_external_id: String(campaign),
        offer_name: 'Bulk Impact',
        source: 'impact',
        sync_mode: 'manual',
        status: 'approved',
        disabled: false,
        tracking_link,
        countries: 'Thailand',
        fee_mode: feeMode,
        commission_store: 3,
        commissions: [{ Commission: '5%' }],
        updatedAt: new Date('2026-11-01T00:00:00.000Z'),
      });
      return { programId, campaign, tracking_link };
    }

    describe('the Impact CSV bulk commit (#6464 Part 12)', () => {
      beforeAll(async () => {
        // Fee Structure's fee is 20%, not the 30% fallback.
        await feeRateModel.collection.deleteMany({});
        await feeRateModel.collection.insertOne({ system: 20 });
      });

      it('a row that fails at its Attach stores nothing for itself, and the row before it stays committed with its program, route and activity row', async () => {
        const first = await seedBulkBrand();
        const second = await seedBulkBrand();
        const campaign = 670_000 + Math.floor(Math.random() * 9_000);
        const link = (n: number) => `https://shop.example/c/6999675/1/${n}`;
        const failure = new Error(
          'the second row fails at its activity append',
        );
        const realAppend = activity.appendRequired.bind(activity);
        jest
          .spyOn(activity, 'appendRequired')
          .mockImplementationOnce(realAppend)
          .mockRejectedValueOnce(failure);

        const result = await service.commitBulkImpactAttach(
          {
            rows: [
              {
                brand_name: first.brandName,
                campaign_id: campaign,
                tracking_link: link(campaign),
              },
              {
                brand_name: second.brandName,
                campaign_id: campaign + 1,
                tracking_link: link(campaign + 1),
              },
            ],
          },
          ACTOR,
        );

        const afterFirst = await snapshot(first.brandId);
        expect(afterFirst.offers).toHaveLength(1);
        expect(afterFirst.offers[0]).toMatchObject({
          offer_id: campaign,
          source: 'impact',
          tracking_link: link(campaign),
        });
        // No CSV countries: the route takes the brand's own default country,
        // read through the port (not the Thailand fallback).
        expect(
          afterFirst.routes.map((row) => [
            String(row.integration_id),
            row.country,
          ]),
        ).toEqual([[String(afterFirst.offers[0]._id), 'Vietnam']]);
        expect(
          await activityModel.collection.countDocuments({
            action: 'brand.integration.attached',
            entity_id: String(afterFirst.offers[0]._id),
          }),
        ).toBe(1);
        const afterSecond = await snapshot(second.brandId);
        expect(afterSecond.offers).toEqual([]);
        expect(afterSecond.routes).toEqual([]);
        expect(result.attached).toEqual([
          {
            brand_id: String(first.brandId),
            brand_name: first.brandName,
            integration_id: String(afterFirst.offers[0]._id),
            campaign_id: campaign,
            tracking_link: link(campaign),
          },
        ]);
        expect(result.errors).toEqual([
          {
            row_index: 1,
            brand_id: String(second.brandId),
            brand_name: second.brandName,
            reason: failure.message,
          },
        ]);
      });

      it("a commission re-run writes the new partner and member rates on the brand's stored Impact program, and answers it under commission_updated", async () => {
        const { brandId, brandName } = await seedBulkBrand();
        const { programId, campaign, tracking_link } = await seedImpactProgram(
          brandId,
          'auto',
        );

        const result = await service.commitBulkImpactAttach(
          {
            rows: [
              {
                brand_name: brandName,
                campaign_id: campaign,
                tracking_link,
                commission_type: 'percent',
                default_rate: 4,
              },
            ],
          },
          ACTOR,
        );

        const stored = await offerModel.collection.findOne({ _id: programId });
        // 4% after Fee Structure's 20% fee: members get 3.2%.
        expect(stored).toMatchObject({
          commission_store: 3.2,
          commissions: [{ Commission: '4%' }],
          fee_mode: 'auto',
        });
        expect(stored?.updatedAt).not.toEqual(
          new Date('2026-11-01T00:00:00.000Z'),
        );
        expect(result.errors).toEqual([]);
        expect(result.commission_updated).toEqual([
          expect.objectContaining({
            brand_id: String(brandId),
            integration_id: String(programId),
            commission_store: 3.2,
            commissions: [{ Commission: '4%' }],
          }),
        ]);
        expect(
          await activityModel.collection.countDocuments({
            action: 'brand.integration.updated',
            entity_id: String(programId),
          }),
        ).toBe(1);
      });

      it('with PROGRAM_MANUAL_FEE_ENABLED=1, a program set to Manual after the preview keeps its typed rate: the pinned write matches nothing and the partner rate goes on alone', async () => {
        const prior = process.env.PROGRAM_MANUAL_FEE_ENABLED;
        process.env.PROGRAM_MANUAL_FEE_ENABLED = '1';
        try {
          const { brandId, brandName } = await seedBulkBrand();
          const { programId, campaign, tracking_link } =
            await seedImpactProgram(brandId, 'auto');
          // Forced race: an admin sets the program to Manual right after the
          // preview read it as Auto.
          const listed =
            routesAdapter.listImpactProgramsOfBrands.bind(routesAdapter);
          jest
            .spyOn(routesAdapter, 'listImpactProgramsOfBrands')
            .mockImplementationOnce(async (brandIds) => {
              const rows = await listed(brandIds);
              await offerModel.collection.updateOne(
                { _id: programId },
                { $set: { fee_mode: 'manual' } },
              );
              return rows;
            });

          const result = await service.commitBulkImpactAttach(
            {
              rows: [
                {
                  brand_name: brandName,
                  campaign_id: campaign,
                  tracking_link,
                  commission_type: 'percent',
                  default_rate: 4,
                },
              ],
            },
            ACTOR,
          );

          expect(result.preview.commission_update[0]).toMatchObject({
            proposed_commission_store: 3.2,
          });
          expect(
            await offerModel.collection.findOne({ _id: programId }),
          ).toMatchObject({
            fee_mode: 'manual',
            commission_store: 3,
            commissions: [{ Commission: '4%' }],
          });
          expect(result.errors).toEqual([]);
          expect(result.commission_updated).toEqual([
            expect.objectContaining({
              integration_id: String(programId),
              commissions: [{ Commission: '4%' }],
              member_rate_kept: true,
            }),
          ]);
          expect(result.commission_updated[0]).not.toHaveProperty(
            'commission_store',
          );
        } finally {
          if (prior === undefined) {
            delete process.env.PROGRAM_MANUAL_FEE_ENABLED;
          } else {
            process.env.PROGRAM_MANUAL_FEE_ENABLED = prior;
          }
        }
      });

      it('the preview refuses a shop slug a disabled brand holds, and proposes a free one, with nothing written', async () => {
        const holder = new Types.ObjectId();
        const takenSlug = `taken-${holder.toHexString()}`;
        await brandModel.collection.insertOne({
          _id: holder,
          brand_name: `Holder ${holder.toHexString()}`,
          brand_slug: `holder-${holder.toHexString()}`,
          shop_slug: takenSlug,
          disabled: true,
        });
        const taker = await seedBulkBrand({ shop_slug: 'old-slug-a' });
        const free = await seedBulkBrand({ shop_slug: 'old-slug-b' });
        const freeSlug = `free-${free.brandId.toHexString()}`;
        const before = [
          await snapshot(taker.brandId),
          await snapshot(free.brandId),
        ];

        const preview = await service.previewBulkImpactAttach({
          rows: [
            { brand_name: taker.brandName, slug: takenSlug.toUpperCase() },
            { brand_name: free.brandName, slug: freeSlug },
          ],
        });

        expect(preview.slug_conflict).toEqual([
          expect.objectContaining({
            row_index: 0,
            brand_id: String(taker.brandId),
            proposed_shop_slug: takenSlug,
            reason: 'shop_slug_already_used',
          }),
        ]);
        expect(preview.matched).toEqual([
          expect.objectContaining({
            row_index: 1,
            brand_id: String(free.brandId),
            current_shop_slug: 'old-slug-b',
            proposed_shop_slug: freeSlug,
            will_update_slug: true,
          }),
        ]);
        expect([
          await snapshot(taker.brandId),
          await snapshot(free.brandId),
        ]).toStrictEqual(before);
      });
    });
    describe('the integration save (#6464 Part 13)', () => {
      let termsModel: mongoose.Model<BrandTermsVersion>;
      /** The same service, with the brand-terms history BrandModule registers. */
      let historyService: BrandService;

      beforeAll(async () => {
        termsModel = connection.model<BrandTermsVersion>(
          BrandTermsVersion.name,
          BrandTermsVersionSchema,
        );
        await termsModel.createCollection();
        historyService = Object.assign(
          Object.create(BrandService.prototype),
          service,
          { brandTermsVersionModel: termsModel },
        ) as BrandService;
        // Fee Structure's fee is 20%, not the 30% fallback.
        await feeRateModel.collection.deleteMany({});
        await feeRateModel.collection.insertOne({ system: 20 });
      });

      /** A brand with two manual programs; the second is a decoy the save must not touch. */
      async function seedSave() {
        const { brandId, programId, otherProgramId } = await seed();
        const offerId = 680_000 + Math.floor(Math.random() * 9_000);
        await offerModel.collection.updateOne(
          { _id: programId },
          {
            $set: {
              offer_id: offerId,
              commission_store: 3,
              max_cap: 100,
              currency: 'THB',
              tracking_link: 'https://shop.example/before',
            },
          },
        );
        await offerModel.collection.updateOne(
          { _id: otherProgramId },
          { $set: { commission_store: 2, max_cap: 50 } },
        );
        return { brandId, programId, otherProgramId, offerId };
      }

      const versionsOf = (programId: Types.ObjectId) =>
        termsModel.collection
          .find({ offer_ref: programId })
          .sort({ _id: 1 })
          .toArray();
      const updatesOf = (programId: Types.ObjectId) =>
        activityModel.collection.countDocuments({
          action: 'brand.integration.updated',
          entity_id: String(programId),
        });

      it("writes the patched fields on the brand's program only, appends one terms version and one activity row, and answers the saved program", async () => {
        const { brandId, programId, otherProgramId, offerId } =
          await seedSave();
        const otherBefore = await offerModel.collection.findOne({
          _id: otherProgramId,
        });

        const answer = await historyService.updateIntegration(
          String(brandId),
          String(programId),
          { commission_store: 4, max_cap: 150 } as never,
          ACTOR,
        );

        expect(
          await offerModel.collection.findOne({ _id: programId }),
        ).toMatchObject({ commission_store: 4, max_cap: 150, currency: 'THB' });
        expect(
          await offerModel.collection.findOne({ _id: otherProgramId }),
        ).toStrictEqual(otherBefore);
        expect(answer).toMatchObject({
          _id: programId,
          brand_id: brandId,
          commission_store: 4,
          max_cap: 150,
          offer_id: offerId,
        });
        const versions = await versionsOf(programId);
        expect(versions).toHaveLength(1);
        expect(versions[0]).toMatchObject({
          scope: 'offer',
          before: { max_cap: 100, member_rate: 3 },
          after: { max_cap: 150, member_rate: 4 },
          offer_source: 'manual',
          offer_id: offerId,
          actor_id: ACTOR.id,
        });
        expect(await updatesOf(programId)).toBe(1);
      });

      it('the same save sent twice changes the program once: no second terms version, and the second answer matches the first', async () => {
        const { brandId, programId } = await seedSave();
        const save = () =>
          historyService.updateIntegration(
            String(brandId),
            String(programId),
            { commission_store: 4 } as never,
            ACTOR,
          );

        const first = (await save()) as unknown as Record<string, unknown>;
        const storedAfterFirst = await offerModel.collection.findOne({
          _id: programId,
        });
        const second = (await save()) as unknown as Record<string, unknown>;

        const { updatedAt: _firstAt, ...firstBody } = first;
        const { updatedAt: _secondAt, ...secondBody } = second;
        expect(secondBody).toStrictEqual(firstBody);
        const { updatedAt: _storedAt, ...storedFirst } = storedAfterFirst!;
        const { updatedAt: _againAt, ...storedSecond } =
          (await offerModel.collection.findOne({ _id: programId }))!;
        expect(storedSecond).toStrictEqual(storedFirst);
        expect(await versionsOf(programId)).toHaveLength(1);
      });

      it('two saves of different fields, started together, both land, and each appends its own terms version', async () => {
        const { brandId, programId } = await seedSave();
        let open!: () => void;
        const barrier = new Promise<void>((resolve) => {
          open = resolve;
        });
        const worker = async (dto: Record<string, unknown>) => {
          await barrier;
          return historyService.updateIntegration(
            String(brandId),
            String(programId),
            dto as never,
            ACTOR,
          );
        };
        const rateSave = worker({ commission_store: 4 });
        const capSave = worker({ max_cap: 150 });
        open();

        await Promise.all([rateSave, capSave]);

        expect(
          await offerModel.collection.findOne({ _id: programId }),
        ).toMatchObject({ commission_store: 4, max_cap: 150 });
        expect(await versionsOf(programId)).toHaveLength(2);
        expect(await updatesOf(programId)).toBe(2);
      });

      it("answers 404 for a program of another brand, and writes nothing on either brand's program", async () => {
        const first = await seedSave();
        const second = await seedSave();
        const before = [
          await snapshot(first.brandId),
          await snapshot(second.brandId),
        ];

        await expect(
          historyService.updateIntegration(
            String(first.brandId),
            String(second.programId),
            { commission_store: 4 } as never,
            ACTOR,
          ),
        ).rejects.toThrow(
          new NotFoundException('Affiliate integration not found.'),
        );

        expect([
          await snapshot(first.brandId),
          await snapshot(second.brandId),
        ]).toStrictEqual(before);
        expect(await versionsOf(second.programId)).toHaveLength(0);
      });

      it('answers 404 for a brand no row has, before any program read or write', async () => {
        const { brandId, programId } = await seedSave();
        const before = await snapshot(brandId);

        await expect(
          historyService.updateIntegration(
            String(new Types.ObjectId()),
            String(programId),
            { commission_store: 4 } as never,
            ACTOR,
          ),
        ).rejects.toThrow(new NotFoundException('Brand not found.'));

        expect(await snapshot(brandId)).toStrictEqual(before);
        expect(await versionsOf(programId)).toHaveLength(0);
      });

      it('refuses an AccessTrade link on a manual program with 422 and writes nothing, and saves it on an AccessTrade program', async () => {
        const { brandId, programId, otherProgramId } = await seedSave();
        await offerModel.collection.updateOne(
          { _id: otherProgramId },
          { $set: { source: 'accesstrade' } },
        );
        const before = await snapshot(brandId);

        await expect(
          historyService.updateIntegration(
            String(brandId),
            String(programId),
            { tracking_link: 'https://atth.me/x' } as never,
            ACTOR,
          ),
        ).rejects.toMatchObject({
          status: 422,
          response: expect.objectContaining({
            code: 'AFFILIATE_MEMBER_TAG_UNAVAILABLE',
          }),
        });
        expect(await snapshot(brandId)).toStrictEqual(before);

        await historyService.updateIntegration(
          String(brandId),
          String(otherProgramId),
          { tracking_link: 'https://atth.me/x' } as never,
          ACTOR,
        );
        expect(
          await offerModel.collection.findOne({ _id: otherProgramId }),
        ).toMatchObject({
          source: 'accesstrade',
          tracking_link: 'https://atth.me/x',
        });
      });
    });
  },
);
