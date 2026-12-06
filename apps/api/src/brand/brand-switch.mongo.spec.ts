import mongoose, { Types } from 'mongoose';

import { MongoAdminActivityAdapter } from 'src/admin/activity/admin-activity.mongo.adapter';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import {
  AdminActivityEvent,
  AdminActivityEventSchema,
} from 'src/admin/activity/schemas/admin-activity-event.schema';
import { HQ_ACCESS } from 'src/admin/scope/admin-geo-scope';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';

import { BrandService } from './brand.service';
import { Brand, BrandSchema } from './schemas/brand.schema';
import { BrandRoute, BrandRouteSchema } from './schemas/brand-route.schema';
import {
  BrandGrouping,
  BrandGroupingSchema,
} from 'src/admin/brand-grouping/brand-grouping.schema';
import { MongoBrandReadAdapter } from './brand-read.mongo.adapter';
import { MongoBrandWriteAdapter } from './brand-write.mongo.adapter';
import { MongoBrandRoutesAdapter } from './brand-routes.mongo.adapter';

/**
 * #3981 against a REAL Mongo: the unit spec fakes the store, so only this
 * suite shows that the Brand schema keeps the switch-off record (strict mode
 * drops an undeclared path without a word), that `$unset` and the `$in` on
 * ObjectIds behave, and that a round trip leaves the stored documents as they
 * were. Skipped unless QA_LOCAL_MONGO_URI (or MONGO_URI) is a loopback URI, as
 * the other *.mongo.spec.ts suites; runs in its own database, dropped in
 * afterAll. On a replica set the writes run in a transaction, as integrity v2
 * runs them; on a standalone server they take the pre-activation path.
 */
const baseMongoUri = optionalLocalMongoUri(
  process.env.QA_LOCAL_MONGO_URI ?? process.env.MONGO_URI,
);
const suite = baseMongoUri ? describe : describe.skip;

const ACTOR = { id: '65f0c0ffee1234567890abce', label: 'nok.s@gogocash.co' };
const REASON = 'Partner contract paused until 01/11/2026';

suite('Brand switch on a real Mongo (#3981)', () => {
  jest.setTimeout(60_000);

  const database = `brand_switch_${process.pid}_${Date.now()}`;
  const mongoUri = baseMongoUri
    ? localMongoDatabaseUri(baseMongoUri, database)
    : '';
  let connection: mongoose.Connection;
  let brandModel: mongoose.Model<Brand>;
  let offerModel: mongoose.Model<Offer>;
  let activityModel: mongoose.Model<AdminActivityEvent>;
  let service: BrandService;
  let transactions = false;

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(mongoUri, { autoIndex: false, autoCreate: false })
      .asPromise();
    const hello = await connection.db!.admin().command({ hello: 1 });
    transactions = Boolean(hello.setName);
    brandModel = connection.model<Brand>(Brand.name, BrandSchema);
    offerModel = connection.model<Offer>(Offer.name, OfferSchema);
    activityModel = connection.model<AdminActivityEvent>(
      AdminActivityEvent.name,
      AdminActivityEventSchema,
    );
    const categoryIntegrity = {
      withNormalWrite: ({
        legacy,
        enforced,
      }: {
        legacy: () => Promise<unknown>;
        enforced: () => Promise<unknown>;
      }) => (transactions ? enforced() : legacy()),
      withIntegrityMutation: (writer: (session: unknown) => Promise<unknown>) =>
        connection.transaction((session) => writer(session)),
    };
    const unused = {} as never;
    service = new BrandService(
      brandModel as never,
      offerModel as never,
      connection.model<BrandRoute>(BrandRoute.name, BrandRouteSchema) as never,
      unused, // AffiliateProductImport
      unused, // CatalogProduct
      unused, // FeeRate
      unused, // CatalogService
      categoryIntegrity as never,
      unused, // PolicyMediaAssetRegistryService
      unused, // PolicyMediaWriteService
      new AdminActivityService(
        new MongoAdminActivityAdapter(activityModel as never),
      ),
      unused, // AffiliateProviderRegistry
      connection.model<BrandGrouping>(
        BrandGrouping.name,
        BrandGroupingSchema,
      ) as never,
      unused, // ProgrammeRulesService
      undefined, // BrandTermsVersion
      undefined, // BrandCategoryResolver
      // #6464 Part 4: the guards read through the port, over the same models.
      new MongoBrandReadAdapter(
        brandModel as never,
        offerModel as never,
        unused, // FeeRate
        connection.model<BrandRoute>(BrandRoute.name) as never,
      ),
      // #6464 Part 5: the brand create and media writes, over the same model.
      new MongoBrandWriteAdapter(brandModel as never),
      // #6464 Part 8: the route write path, over the same models.
      new MongoBrandRoutesAdapter(
        connection.model<BrandRoute>(BrandRoute.name) as never,
        brandModel as never,
        offerModel as never,
      ),
    );
  });

  afterAll(async () => {
    await connection?.dropDatabase();
    await connection?.close();
  });

  /** Raw inserts, so the documents are exactly what the test says. */
  async function seed() {
    const brandId = new Types.ObjectId();
    const otherBrandId = new Types.ObjectId();
    const mainLink = {
      country: 'TH',
      offer_id: new Types.ObjectId(),
      set_by: 'ops.lead@gogocash.co',
      set_at: new Date('2026-10-02T00:00:00.000Z'),
    };
    await brandModel.collection.insertMany([
      {
        _id: brandId,
        brand_name: 'Shopee',
        brand_slug: `shopee-${brandId.toHexString()}`,
        default_country: 'TH',
        is_global: false,
        disabled: false,
        main_links: [mainLink],
      },
      {
        _id: otherBrandId,
        brand_name: 'Lazada',
        brand_slug: `lazada-${otherBrandId.toHexString()}`,
        default_country: 'TH',
        is_global: false,
        disabled: false,
      },
    ]);
    const program = (over: Record<string, unknown>) => ({
      _id: new Types.ObjectId(),
      brand_id: brandId,
      offer_name: 'Shopee TH - CPS',
      countries: 'Thailand',
      countries_iso: ['TH'],
      disabled: false,
      status: 'approved',
      partner_availability: 'available',
      cashback_allowed: true,
      ...over,
    });
    const offers = [
      program({}),
      program({ offer_name: 'Shopee TH - App' }),
      program({ offer_name: 'Shopee TH - Mall', status: 'pending_review' }),
      program({ offer_name: 'Shopee TH - KOL', disabled: true }),
      program({ offer_name: 'Lazada TH', brand_id: otherBrandId }),
    ];
    await offerModel.collection.insertMany(offers);
    return { brandId, otherBrandId, offerIds: offers.map((o) => o._id) };
  }

  /** A stored document without `updatedAt`, which every write stamps. */
  const state = <T extends Record<string, unknown> | null>(doc: T) => {
    if (!doc) return doc;
    const { updatedAt: _stamp, ...rest } = doc;
    return rest;
  };
  const readBrand = async (id: Types.ObjectId) =>
    state(await brandModel.collection.findOne({ _id: id }));
  const readOffers = async (ids: Types.ObjectId[]) =>
    (
      await offerModel.collection
        .find({ _id: { $in: ids } })
        .sort({ _id: 1 })
        .toArray()
    ).map((doc) => state(doc)!);

  it('switches off and on again: the stored brand and programs end exactly as they began', async () => {
    const { brandId, offerIds } = await seed();
    const brandBefore = await readBrand(brandId);
    const offersBefore = await readOffers(offerIds);

    const off = await service.switchBrand(
      String(brandId),
      { on: false, reason: REASON },
      HQ_ACCESS,
      ACTOR,
    );
    expect(off).toMatchObject({ on: false, programs: 3 });

    const stored = await readBrand(brandId);
    expect(stored?.disabled).toBe(true);
    // The schema keeps the record; strict mode would drop an undeclared path.
    const record = stored?.switched_off as
      { at: unknown; offer_ids: Types.ObjectId[] } | undefined;
    expect(record).toMatchObject({
      reason: REASON,
      by_id: ACTOR.id,
      by: ACTOR.label,
    });
    expect(record!.at).toBeInstanceOf(Date);
    expect(record!.offer_ids.map(String).sort()).toEqual(
      offerIds.slice(0, 3).map(String).sort(),
    );
    const offersOff = await readOffers(offerIds);
    expect(offersOff.map((o) => o.disabled)).toEqual([
      true,
      true,
      true,
      true,
      false,
    ]);
    // Links stay: every program still points at its brand.
    expect(offersOff.map((o) => String(o.brand_id))).toEqual(
      offersBefore.map((o) => String(o.brand_id)),
    );

    const read = await service.findOne(String(brandId), HQ_ACCESS);
    expect(read.switched_off).toEqual({
      reason: REASON,
      by: ACTOR.label,
      at: expect.any(String),
      program_count: 3,
    });

    const on = await service.switchBrand(
      String(brandId),
      { on: true },
      HQ_ACCESS,
      ACTOR,
    );
    expect(on).toEqual({
      id: String(brandId),
      on: true,
      programs: 3,
      switched_off: null,
    });
    expect(await readBrand(brandId)).toEqual(brandBefore);
    expect(await readOffers(offerIds)).toEqual(offersBefore);

    const events = await activityModel
      .find({ entity_id: String(brandId) })
      .sort({ occurred_at: 1, _id: 1 })
      .lean();
    expect(events.map((event) => event.action)).toEqual([
      'brand.switched_off',
      'brand.switched_on',
    ]);
    expect(events[0]).toMatchObject({
      actor_id: ACTOR.id,
      actor_label: ACTOR.label,
      summary: `Switched the brand off: ${REASON}`,
    });
  });

  it('a second switch-off is refused and keeps the first record', async () => {
    const { brandId } = await seed();
    await service.switchBrand(
      String(brandId),
      { on: false, reason: REASON },
      HQ_ACCESS,
      ACTOR,
    );
    const first = await readBrand(brandId);

    await expect(
      service.switchBrand(
        String(brandId),
        { on: false, reason: 'Again' },
        HQ_ACCESS,
        ACTOR,
      ),
    ).rejects.toMatchObject({ status: 409 });
    expect(await readBrand(brandId)).toEqual(first);
  });

  it('a forced DELETE after the switch-off stays a delete: switch-on is refused and nothing comes back', async () => {
    const { brandId, offerIds } = await seed();
    await service.switchBrand(
      String(brandId),
      { on: false, reason: REASON },
      HQ_ACCESS,
      ACTOR,
    );
    await service.softDelete(
      String(brandId),
      HQ_ACCESS,
      { id: '65f0c0ffee1234567890abcf', label: 'root@gogocash.co' },
      { force: true },
    );
    const brandDeleted = await readBrand(brandId);
    const offersDeleted = await readOffers(offerIds);
    // The delete clears the switch-off record (follow-up to #4910).
    expect(brandDeleted).not.toHaveProperty('switched_off');

    await expect(
      service.switchBrand(String(brandId), { on: true }, HQ_ACCESS, ACTOR),
    ).rejects.toMatchObject({
      status: 409,
      response: { code: 'BRAND_NOT_SWITCHED_OFF' },
    });
    expect(await readBrand(brandId)).toEqual(brandDeleted);
    expect(await readOffers(offerIds)).toEqual(offersDeleted);
    const read = await service.findOne(String(brandId), HQ_ACCESS);
    expect(read.disabled).toBe(true);
    expect(read).not.toHaveProperty('switched_off');
  });
});
