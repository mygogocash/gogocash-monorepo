import mongoose, { Types } from 'mongoose';

import { MongoAdminActivityAdapter } from 'src/admin/activity/admin-activity.mongo.adapter';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import {
  AdminActivityEvent,
  AdminActivityEventSchema,
} from 'src/admin/activity/schemas/admin-activity-event.schema';
import { HQ_ACCESS } from 'src/admin/scope/admin-geo-scope';
import { Brand, BrandSchema } from 'src/brand/schemas/brand.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  TopBrandConfig,
  TopBrandConfigSchema,
} from 'src/offer/schemas/top-brand-config.schema';
import { syncOfferTopBrandMembership } from 'src/offer/top-brand-membership';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';

import { MongoBrandPagesAdapter } from './brand-pages.mongo.adapter';
import {
  BrandPagesService,
  MAIN_LINK_AUTO_PICK_ACTION,
} from './brand-pages.service';

/**
 * #3883 against a REAL Mongo: the unit spec fakes the store, so only this
 * suite shows that the system's pick is stored on a brand that never had a
 * main link, that its guard (no pick for the country, no saved order, no
 * All-tab pick of a link that works there) matches what Mongo and Mongoose
 * really do with an absent array, `$ne` on an array path, `$nor` and
 * `$elemMatch` on ObjectIds, and that `modifiedCount` tells a lost race from a
 * save. A colleague's save is made between the read and the system's write.
 * Skipped unless QA_LOCAL_MONGO_URI (or MONGO_URI) is a loopback URI, as the
 * other *.mongo.spec.ts suites; runs in its own database, dropped in afterAll.
 */
const baseMongoUri = optionalLocalMongoUri(
  process.env.QA_LOCAL_MONGO_URI ?? process.env.MONGO_URI,
);
const suite = baseMongoUri ? describe : describe.skip;

const NOW = new Date('2026-11-06T22:30:00.000Z');

suite('Main-link auto-pick on a real Mongo (#3883)', () => {
  jest.setTimeout(60_000);

  const database = `main_link_auto_pick_${process.pid}_${Date.now()}`;
  const mongoUri = baseMongoUri
    ? localMongoDatabaseUri(baseMongoUri, database)
    : '';
  let connection: mongoose.Connection;
  let brandModel: mongoose.Model<Brand>;
  let offerModel: mongoose.Model<Offer>;
  let activityModel: mongoose.Model<AdminActivityEvent>;
  let topBrandModel: mongoose.Model<TopBrandConfig>;
  /** Runs once between the system's read and its write, then clears. */
  let meanwhile: (() => Promise<unknown>) | null;
  let service: BrandPagesService;

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(mongoUri, { autoIndex: false, autoCreate: false })
      .asPromise();
    brandModel = connection.model<Brand>(Brand.name, BrandSchema);
    offerModel = connection.model<Offer>(Offer.name, OfferSchema);
    activityModel = connection.model<AdminActivityEvent>(
      AdminActivityEvent.name,
      AdminActivityEventSchema,
    );
    topBrandModel = connection.model<TopBrandConfig>(
      TopBrandConfig.name,
      TopBrandConfigSchema,
    );
    // The real model, except that a colleague's save can land just before
    // the system's write.
    const racingBrandModel = {
      find: (...args: unknown[]) =>
        (brandModel.find as (...a: unknown[]) => unknown)(...args),
      findById: (...args: unknown[]) =>
        (brandModel.findById as (...a: unknown[]) => unknown)(...args),
      findOne: (...args: unknown[]) =>
        (brandModel.findOne as (...a: unknown[]) => unknown)(...args),
      updateOne: async (...args: unknown[]) => {
        const before = meanwhile;
        meanwhile = null;
        if (before) await before();
        return (brandModel.updateOne as (...a: unknown[]) => unknown)(...args);
      },
    };
    const lean = <T>(value: T) => ({ lean: async () => value });
    service = new BrandPagesService(
      new MongoBrandPagesAdapter(
        offerModel as never,
        racingBrandModel as never,
        { find: () => lean([]) } as never,
        {
          findOne: () => ({
            lean: () => ({ exec: async () => ({ system: 30 }) }),
          }),
        } as never,
      ),
      {
        // The Top Brands part of AdminService.updateOffer: the curated list
        // takes the link before the flag goes on, and lets go after it goes
        // off (writeOfferUpdate).
        updateOffer: async (id: string, patch: { extra_store?: boolean }) => {
          if (patch.extra_store === true) {
            await syncOfferTopBrandMembership(topBrandModel as never, id, true);
          }
          await offerModel.collection.updateOne(
            { _id: new Types.ObjectId(id) },
            { $set: { extra_store: patch.extra_store } },
          );
          if (patch.extra_store === false) {
            await syncOfferTopBrandMembership(
              topBrandModel as never,
              id,
              false,
            );
          }
          return {};
        },
      } as never,
      new AdminActivityService(
        new MongoAdminActivityAdapter(activityModel as never),
      ),
      {} as never,
    );
  });

  beforeEach(async () => {
    meanwhile = null;
    await topBrandModel.collection.deleteMany({});
  });

  afterAll(async () => {
    await connection?.dropDatabase();
    await connection?.close();
  });

  /** A brand with no main link and two live Involve programs in TH. */
  async function seed() {
    const brandId = new Types.ObjectId();
    await brandModel.collection.insertOne({
      _id: brandId,
      brand_name: 'Shopee',
      brand_slug: `shopee-${brandId.toHexString()}`,
    });
    const program = (over: Record<string, unknown>) => ({
      _id: new Types.ObjectId(),
      brand_id: brandId,
      source: 'involve',
      countries_iso: ['TH'],
      disabled: false,
      status: 'approved',
      partner_availability: 'available',
      cashback_allowed: true,
      // #3883 review round 1: the job picks only a checked rate.
      partner_last_sync_state: 'succeeded',
      validation_terms: 60,
      payment_terms: 45,
      ...over,
    });
    const cps = program({
      offer_name: 'Shopee TH - CPS',
      commission_store: 15,
    });
    const app = program({
      offer_name: 'Shopee TH - App',
      commission_store: 3.5,
    });
    const sg = program({
      offer_name: 'Shopee SG - CPS',
      commission_store: 3.2,
      countries_iso: ['SG'],
    });
    await offerModel.collection.insertMany([cps, app, sg]);
    return { brandId, cps: cps._id, app: app._id, sg: sg._id };
  }

  const readBrand = (id: Types.ObjectId) =>
    brandModel.collection.findOne({ _id: id });
  const autoPickRows = (brandId: Types.ObjectId) =>
    activityModel.collection
      .find({
        action: MAIN_LINK_AUTO_PICK_ACTION,
        entity_id: String(brandId),
      })
      .toArray();

  it('given a brand that never had a main link > then the pick is stored for TH as the system, and the history line is saved', async () => {
    const { brandId, cps } = await seed();

    const results = await service.autoPickMainLinks(String(brandId), ['TH'], {
      apply: true,
      now: NOW,
    });

    expect(results).toEqual([
      expect.objectContaining({ offer_id: String(cps), applied: true }),
    ]);
    const stored = await readBrand(brandId);
    expect(stored?.main_links).toEqual([
      { country: 'TH', offer_id: cps, set_by: 'the system', set_at: NOW },
    ]);
    const rows = await autoPickRows(brandId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actor_type: 'system',
      actor_label: 'Main link auto-pick',
      summary:
        'Made Shopee TH - CPS primary in Thailand, where none was chosen: it has the highest member rate (15%)',
      metadata: expect.objectContaining({
        brand_id: String(brandId),
        country: 'TH',
        offer_id: String(cps),
      }),
    });
    const page = await service.get(String(brandId), 'TH', HQ_ACCESS);
    expect(page.main_link).toMatchObject({
      offer_id: String(cps),
      set_by: 'the system',
      picked_on: 'country',
    });
    expect(page.countries_without_main).toEqual([]);
  });

  it('given an admin picks TH between the read and the write > then the admin pick stays, alone, and no history line is written', async () => {
    const { brandId, app } = await seed();
    const adminPick = {
      country: 'TH',
      offer_id: app,
      set_by: 'ploy.k',
      set_at: new Date('2026-11-06T22:29:59.000Z'),
    };
    meanwhile = () =>
      brandModel.collection.updateOne(
        { _id: brandId },
        { $set: { main_links: [adminPick] } },
      );

    const results = await service.autoPickMainLinks(String(brandId), ['TH'], {
      apply: true,
      now: NOW,
    });

    expect(results).toEqual([expect.objectContaining({ applied: false })]);
    expect((await readBrand(brandId))?.main_links).toEqual([adminPick]);
    expect(await autoPickRows(brandId)).toHaveLength(0);
  });

  it('given an admin saves a TH order meanwhile > then the system writes nothing', async () => {
    const { brandId, app, cps } = await seed();
    meanwhile = () =>
      brandModel.collection.updateOne(
        { _id: brandId },
        {
          $set: {
            program_orders: [
              {
                country: 'TH',
                offer_ids: [app, cps],
                set_by: 'nok.s',
                set_at: NOW,
              },
            ],
          },
        },
      );

    const results = await service.autoPickMainLinks(String(brandId), ['TH'], {
      apply: true,
      now: NOW,
    });

    expect(results).toEqual([expect.objectContaining({ applied: false })]);
    expect((await readBrand(brandId))?.main_links).toBeUndefined();
    expect(await autoPickRows(brandId)).toHaveLength(0);
  });

  it('given an admin picks a TH program on the All tab meanwhile > then the system writes nothing', async () => {
    const { brandId, app } = await seed();
    const allPick = {
      country: 'ALL',
      offer_id: app,
      set_by: 'ploy.k',
      set_at: NOW,
    };
    meanwhile = () =>
      brandModel.collection.updateOne(
        { _id: brandId },
        { $set: { main_links: [allPick] } },
      );

    const results = await service.autoPickMainLinks(String(brandId), ['TH'], {
      apply: true,
      now: NOW,
    });

    expect(results).toEqual([expect.objectContaining({ applied: false })]);
    expect((await readBrand(brandId))?.main_links).toEqual([allPick]);
  });

  it('given an All-tab pick of an SG-only program meanwhile > then the TH pick is still saved beside it', async () => {
    const { brandId, cps, sg } = await seed();
    const allPick = {
      country: 'ALL',
      offer_id: sg,
      set_by: 'ploy.k',
      set_at: NOW,
    };
    meanwhile = () =>
      brandModel.collection.updateOne(
        { _id: brandId },
        { $set: { main_links: [allPick] } },
      );

    const results = await service.autoPickMainLinks(String(brandId), ['TH'], {
      apply: true,
      now: NOW,
    });

    expect(results).toEqual([expect.objectContaining({ applied: true })]);
    expect((await readBrand(brandId))?.main_links).toEqual([
      allPick,
      { country: 'TH', offer_id: cps, set_by: 'the system', set_at: NOW },
    ]);
  });

  /** The curated Top Brands list, as the home page reads it. */
  const curated = async () => {
    const config = await topBrandModel.collection.findOne({});
    const entries = (list: unknown) =>
      ((list ?? []) as Array<{ offerId: string; cashback: string }>).map(
        ({ offerId, cashback }) => ({ offerId, cashback }),
      );
    return {
      desktop: entries(config?.brandsDesktop),
      mobile: entries(config?.brandsMobile),
    };
  };
  const extraStore = async (id: Types.ObjectId) =>
    (await offerModel.collection.findOne({ _id: id }))?.extra_store;

  it('given Top Brands on the App and an admin picks TH meanwhile > then the curated list is exactly as it was: every slot keeps its place and cashback text (review round 1, L1)', async () => {
    const { brandId, cps, app } = await seed();
    await offerModel.collection.updateOne(
      { _id: app },
      { $set: { extra_store: true } },
    );
    const list = [
      { offerId: new Types.ObjectId().toHexString(), cashback: 'Up to 5%' },
      { offerId: String(app), cashback: 'Up to 12%' },
      { offerId: new Types.ObjectId().toHexString(), cashback: '' },
    ];
    await topBrandModel.collection.insertOne({
      market: 'TH',
      brands: list,
      brandsDesktop: list,
      brandsMobile: list,
    });
    meanwhile = () =>
      brandModel.collection.updateOne(
        { _id: brandId },
        {
          $set: {
            main_links: [
              { country: 'TH', offer_id: app, set_by: 'ploy.k', set_at: NOW },
            ],
          },
        },
      );

    const results = await service.autoPickMainLinks(String(brandId), ['TH'], {
      apply: true,
      now: NOW,
    });

    expect(results).toEqual([expect.objectContaining({ applied: false })]);
    expect(await curated()).toEqual({ desktop: list, mobile: list });
    expect(await extraStore(app)).toBe(true);
    expect(await extraStore(cps)).toBeUndefined();
  });

  it('given Top Brands on the App and nobody chose > then the pick takes Top Brands, as Make main link does', async () => {
    const { brandId, cps, app } = await seed();
    await offerModel.collection.updateOne(
      { _id: app },
      { $set: { extra_store: true } },
    );
    const other = {
      offerId: new Types.ObjectId().toHexString(),
      cashback: 'Up to 5%',
    };
    const list = [other, { offerId: String(app), cashback: 'Up to 12%' }];
    await topBrandModel.collection.insertOne({
      market: 'TH',
      brands: list,
      brandsDesktop: list,
      brandsMobile: list,
    });

    const results = await service.autoPickMainLinks(String(brandId), ['TH'], {
      apply: true,
      now: NOW,
    });

    expect(results).toEqual([expect.objectContaining({ applied: true })]);
    // The App's slot goes and the pick joins at the end, as after Make main
    // link. (Every curated-list write stores the legacy cashback text blank:
    // `normalizeTopBrandEntries`, not this change.)
    const { desktop, mobile } = await curated();
    expect(desktop.map((e) => e.offerId)).toEqual([other.offerId, String(cps)]);
    expect(mobile.map((e) => e.offerId)).toEqual([other.offerId, String(cps)]);
    expect(await extraStore(app)).toBe(false);
    expect(await extraStore(cps)).toBe(true);
  });

  it('given Top Brands cannot take the pick (the curated list is full) > then the pick is taken back, nothing is logged, and the error is passed on', async () => {
    const { brandId, cps, sg } = await seed();
    const sgPick = {
      country: 'SG',
      offer_id: sg,
      set_by: 'ploy.k',
      set_at: new Date('2026-10-01T00:00:00.000Z'),
    };
    await brandModel.collection.updateOne(
      { _id: brandId },
      { $set: { main_links: [sgPick] } },
    );
    await offerModel.collection.updateOne(
      { _id: sg },
      { $set: { extra_store: true } },
    );
    const full = [
      { offerId: String(sg), cashback: '' },
      ...Array.from({ length: 29 }, () => ({
        offerId: new Types.ObjectId().toHexString(),
        cashback: '',
      })),
    ];
    await topBrandModel.collection.insertOne({
      market: 'TH',
      brands: full,
      brandsDesktop: full,
      brandsMobile: full,
    });

    await expect(
      service.autoPickMainLinks(String(brandId), ['TH'], {
        apply: true,
        now: NOW,
      }),
    ).rejects.toThrow('Top brands is limited to 30 offers');

    expect((await readBrand(brandId))?.main_links).toEqual([sgPick]);
    expect(await autoPickRows(brandId)).toHaveLength(0);
    expect(await extraStore(cps)).toBeUndefined();
    expect(await curated()).toEqual({ desktop: full, mobile: full });
  });

  describe('Option A replacements and races on a real Mongo (#3883)', () => {
    const YESTERDAY = new Date('2026-11-05T22:30:00.000Z');

    it('replaces a broken admin pick (including a legacy entry with no set_at) and writes the history line', async () => {
      const { brandId, cps, app } = await seed();
      const mallId = new Types.ObjectId();
      await offerModel.collection.insertOne({
        _id: mallId,
        brand_id: brandId,
        source: 'involve',
        offer_name: 'Shopee TH - Mall',
        countries_iso: ['TH'],
        disabled: false,
        status: 'approved',
        partner_availability: 'available',
        cashback_allowed: true,
        partner_last_sync_state: 'succeeded',
        commission_store: 9,
        validation_terms: 60,
        payment_terms: 45,
      });
      await offerModel.collection.updateOne(
        { _id: app },
        { $set: { disabled: true } },
      );
      await brandModel.collection.updateOne(
        { _id: brandId },
        {
          $set: {
            main_links: [{ country: 'TH', offer_id: app, set_by: 'ploy.k' }],
          },
        },
      );

      const results = await service.autoPickMainLinks(String(brandId), ['TH'], {
        apply: true,
        now: NOW,
      });

      expect(results).toEqual([
        expect.objectContaining({
          offer_id: String(cps),
          applied: true,
          replaced: {
            offer_id: String(app),
            name: 'Shopee TH - App',
            by: 'admin',
            reason: 'not_live',
          },
        }),
      ]);
      expect((await readBrand(brandId))?.main_links).toEqual([
        { country: 'TH', offer_id: cps, set_by: 'the system', set_at: NOW },
      ]);
      const rows = await autoPickRows(brandId);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        summary:
          'Made Shopee TH - CPS primary in Thailand (replaced Shopee TH - App, no longer live): it has the highest member rate (15%)',
        metadata: expect.objectContaining({
          previous_offer_id: String(app),
          previous_set_by: 'admin',
          replaced_reason: 'not_live',
        }),
      });
    });

    it('replaces the system pick when another link wins outside 0.1 point, and aborts if an admin updates TH meanwhile', async () => {
      const { brandId, cps, app } = await seed();
      const prevSystem = {
        country: 'TH',
        offer_id: app,
        set_by: 'the system',
        set_at: YESTERDAY,
      };
      await brandModel.collection.updateOne(
        { _id: brandId },
        { $set: { main_links: [prevSystem] } },
      );
      const adminOverride = {
        country: 'TH',
        offer_id: app,
        set_by: 'ploy.k',
        set_at: new Date('2026-11-06T22:29:59.000Z'),
      };
      meanwhile = () =>
        brandModel.collection.updateOne(
          { _id: brandId },
          { $set: { main_links: [adminOverride] } },
        );

      const raced = await service.autoPickMainLinks(String(brandId), ['TH'], {
        apply: true,
        now: NOW,
      });

      expect(raced).toEqual([expect.objectContaining({ applied: false })]);
      expect((await readBrand(brandId))?.main_links).toEqual([adminOverride]);
      expect(await autoPickRows(brandId)).toHaveLength(0);

      // Without a race, the replacement succeeds.
      await brandModel.collection.updateOne(
        { _id: brandId },
        { $set: { main_links: [prevSystem] } },
      );
      const saved = await service.autoPickMainLinks(String(brandId), ['TH'], {
        apply: true,
        now: NOW,
      });
      expect(saved).toEqual([expect.objectContaining({ applied: true })]);
      expect((await readBrand(brandId))?.main_links).toEqual([
        { country: 'TH', offer_id: cps, set_by: 'the system', set_at: NOW },
      ]);
    });

    it('replaces a broken All-tab pick with a TH pick while refusing if an admin refreshes the All pick meanwhile', async () => {
      const { brandId, cps, app } = await seed();
      const mallId = new Types.ObjectId();
      await offerModel.collection.insertOne({
        _id: mallId,
        brand_id: brandId,
        source: 'involve',
        offer_name: 'Shopee TH - Mall',
        countries_iso: ['TH'],
        disabled: false,
        status: 'approved',
        partner_availability: 'available',
        cashback_allowed: true,
        partner_last_sync_state: 'succeeded',
        commission_store: 9,
        validation_terms: 60,
        payment_terms: 45,
      });
      await offerModel.collection.updateOne(
        { _id: app },
        { $set: { disabled: true } },
      );
      const brokenAll = {
        country: 'ALL',
        offer_id: app,
        set_by: 'ploy.k',
        set_at: YESTERDAY,
      };
      await brandModel.collection.updateOne(
        { _id: brandId },
        { $set: { main_links: [brokenAll] } },
      );

      const freshAll = {
        country: 'ALL',
        offer_id: mallId,
        set_by: 'nok.s',
        set_at: NOW,
      };
      meanwhile = () =>
        brandModel.collection.updateOne(
          { _id: brandId },
          { $set: { main_links: [freshAll] } },
        );

      const raced = await service.autoPickMainLinks(String(brandId), ['TH'], {
        apply: true,
        now: NOW,
      });
      expect(raced).toEqual([expect.objectContaining({ applied: false })]);
      expect((await readBrand(brandId))?.main_links).toEqual([freshAll]);

      // Without a race, TH gets its pick beside the untouched broken All entry.
      await brandModel.collection.updateOne(
        { _id: brandId },
        { $set: { main_links: [brokenAll] } },
      );
      const saved = await service.autoPickMainLinks(String(brandId), ['TH'], {
        apply: true,
        now: NOW,
      });
      expect(saved).toEqual([expect.objectContaining({ applied: true })]);
      expect((await readBrand(brandId))?.main_links).toEqual([
        brokenAll,
        { country: 'TH', offer_id: cps, set_by: 'the system', set_at: NOW },
      ]);
    });

    it('restores the previous TH pick if Top Brands is full when replacing a system pick', async () => {
      const { brandId, cps, app, sg } = await seed();
      const sgPick = {
        country: 'SG',
        offer_id: sg,
        set_by: 'ploy.k',
        set_at: new Date('2026-10-01T00:00:00.000Z'),
      };
      const prevSystem = {
        country: 'TH',
        offer_id: app,
        set_by: 'the system',
        set_at: YESTERDAY,
      };
      await brandModel.collection.updateOne(
        { _id: brandId },
        { $set: { main_links: [sgPick, prevSystem] } },
      );
      await offerModel.collection.updateOne(
        { _id: sg },
        { $set: { extra_store: true } },
      );
      const full = [
        { offerId: String(sg), cashback: '' },
        ...Array.from({ length: 29 }, () => ({
          offerId: new Types.ObjectId().toHexString(),
          cashback: '',
        })),
      ];
      await topBrandModel.collection.insertOne({
        market: 'TH',
        brands: full,
        brandsDesktop: full,
        brandsMobile: full,
      });

      await expect(
        service.autoPickMainLinks(String(brandId), ['TH'], {
          apply: true,
          now: NOW,
        }),
      ).rejects.toThrow('Top brands is limited to 30 offers');

      expect((await readBrand(brandId))?.main_links).toEqual([
        sgPick,
        prevSystem,
      ]);
      expect(await autoPickRows(brandId)).toHaveLength(0);
      expect(await extraStore(cps)).toBeUndefined();
    });

    it('replaces a gone (deleted/ungrouped) stored pick and respects mint-circuit cooldown + live-but-broken TH over working ALL', async () => {
      const { brandId, cps, app } = await seed();
      const deletedId = new Types.ObjectId();
      await brandModel.collection.updateOne(
        { _id: brandId },
        {
          $set: {
            main_links: [
              { country: 'TH', offer_id: deletedId, set_by: 'ploy.k' },
            ],
          },
        },
      );

      const replacedGone = await service.autoPickMainLinks(
        String(brandId),
        ['TH'],
        { apply: true, now: NOW },
      );
      expect(replacedGone).toEqual([
        expect.objectContaining({
          offer_id: String(cps),
          applied: true,
          replaced: {
            offer_id: String(deletedId),
            name: null,
            by: 'admin',
            reason: 'gone',
          },
        }),
      ]);

      // Half-open mint circuit (> 6h cooldown) on an admin pick is preserved.
      await offerModel.collection.updateOne(
        { _id: app },
        {
          $set: {
            consecutive_mint_failures: 10,
            mint_circuit_last_failure_at: new Date(
              NOW.getTime() - 7 * 60 * 60 * 1000,
            ),
          },
        },
      );
      await brandModel.collection.updateOne(
        { _id: brandId },
        {
          $set: {
            main_links: [{ country: 'TH', offer_id: app, set_by: 'ploy.k' }],
          },
        },
      );
      const halfOpen = await service.autoPickMainLinks(
        String(brandId),
        ['TH'],
        { apply: true, now: NOW },
      );
      expect(halfOpen).toEqual([
        expect.objectContaining({ offer_id: null, skipped: 'already_chosen' }),
      ]);

      // Open mint circuit (< 6h cooldown) on live TH pick STILL shadows a working ALL pick -> replaced.
      const mallId = new Types.ObjectId();
      await offerModel.collection.insertOne({
        _id: mallId,
        brand_id: brandId,
        source: 'involve',
        offer_name: 'Shopee TH - Mall',
        countries_iso: ['TH'],
        disabled: false,
        status: 'approved',
        partner_availability: 'available',
        cashback_allowed: true,
        partner_last_sync_state: 'succeeded',
        commission_store: 9,
        validation_terms: 60,
        payment_terms: 45,
      });
      await offerModel.collection.updateOne(
        { _id: app },
        {
          $set: {
            consecutive_mint_failures: 10,
            mint_circuit_last_failure_at: new Date(
              NOW.getTime() - 60 * 60 * 1000,
            ),
          },
        },
      );
      const workingAll = { country: 'ALL', offer_id: mallId, set_by: 'ploy.k' };
      await brandModel.collection.updateOne(
        { _id: brandId },
        {
          $set: {
            main_links: [
              workingAll,
              { country: 'TH', offer_id: app, set_by: 'ploy.k' },
            ],
          },
        },
      );
      const openOverAll = await service.autoPickMainLinks(
        String(brandId),
        ['TH'],
        { apply: true, now: NOW },
      );
      expect(openOverAll).toEqual([
        expect.objectContaining({
          offer_id: String(cps),
          applied: true,
          replaced: {
            offer_id: String(app),
            name: 'Shopee TH - App',
            by: 'admin',
            reason: 'taps_failing',
          },
        }),
      ]);
      expect((await readBrand(brandId))?.main_links).toEqual([
        workingAll,
        { country: 'TH', offer_id: cps, set_by: 'the system', set_at: NOW },
      ]);
    });
  });
});
