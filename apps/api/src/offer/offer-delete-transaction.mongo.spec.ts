import { ConflictException } from '@nestjs/common';
import mongoose, { Types, type Connection, type Model } from 'mongoose';

import {
  SearchBoostRule,
  SearchBoostRuleSchema,
} from 'src/admin/search/schemas/boost-rule.schema';
import { Brand, BrandSchema } from 'src/brand/schemas/brand.schema';
import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';
import { Deeplink, DeeplinkSchema } from 'src/involve/schemas/deeplink.schema';
import { MongoCategoryIntegrityAdapter } from 'src/policy/category-integrity.mongo.adapter';
import { CategoryIntegrityService } from 'src/policy/category-integrity.service';
import { MongoPolicyIntegrityFenceAdapter } from 'src/policy/policy-integrity-fence.mongo.adapter';
import {
  CATEGORY_INTEGRITY_MIGRATION_VERSION,
  PolicyIntegrityFenceService,
} from 'src/policy/policy-integrity-fence.service';
import { MongoPolicyMediaAssetRegistryAdapter } from 'src/policy/policy-media-asset-registry.mongo.adapter';
import { PolicyMediaAssetRegistryService } from 'src/policy/policy-media-asset-registry.service';
import { MongoPolicyMediaCleanupAdapter } from 'src/policy/policy-media-cleanup.mongo.adapter';
import { PolicyMediaCleanupService } from 'src/policy/policy-media-cleanup.service';
import {
  PolicyCategorySource,
  PolicyCategorySourceSchema,
} from 'src/policy/schemas/policy-category-source.schema';
import {
  PolicyIntegrityState,
  PolicyIntegrityStateSchema,
} from 'src/policy/schemas/policy-integrity-state.schema';
import {
  PolicyLifecycleCommand,
  PolicyLifecycleCommandSchema,
} from 'src/policy/schemas/policy-lifecycle-command.schema';
import {
  PolicyMediaAssetRegistry,
  PolicyMediaAssetRegistrySchema,
} from 'src/policy/schemas/policy-media-asset-registry.schema';
import {
  PolicyMediaCleanup,
  PolicyMediaCleanupSchema,
} from 'src/policy/schemas/policy-media-cleanup.schema';
import {
  PolicyMediaWriteCommand,
  PolicyMediaWriteCommandSchema,
} from 'src/policy/schemas/policy-media-write-command.schema';
import { Policy, PolicySchema } from 'src/policy/schemas/policy.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  TrackingTap,
  TrackingTapSchema,
} from 'src/tracking-tap/schemas/tracking-tap.schema';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';

import { MongoOfferDeleteAdapter } from './offer-delete.mongo.adapter';
import { OfferService } from './offer.service';
import { Category, CategorySchema } from './schemas/category.schema';
import {
  FavoriteOffer,
  FavoriteOfferSchema,
} from './schemas/favorite-offer.schema';
import {
  MissionOrder,
  MissionOrderSchema,
} from './schemas/missing-order.schema';
import { Offer, OfferSchema } from './schemas/offer.schema';
import {
  TopBrandConfig,
  TopBrandConfigSchema,
} from './schemas/top-brand-config.schema';
import {
  type LoggedCommand,
  transactionCommandLog,
} from './testing/transaction-command-log';

/**
 * #6463 Part 17 (a money Part): the fenced programme delete on a REAL replica
 * set, with the real category integrity fence (its epoch write opens the
 * run), the real media cleanup journal and the real `CategoryIntegrityService`.
 * Written before the move and run against main's service first; the seams are
 * the Mongoose model objects (the service held them before the move, the
 * adapter holds them after it), so only `makeService` changes with the move.
 *
 * - **The rollback:** the run fails after all its writes (the offer's own
 *   delete, the last one, goes through and then throws), so the caller gets
 *   that error and nothing of the run is committed: the offer, its favorites,
 *   its Top brands cards, its search boosts, the two media cleanup journal
 *   rows and the integrity epoch are all as they were. A write moved out of
 *   the run commits on its own and fails this.
 * - **A refused write in the middle** (a validator refuses the Top brands
 *   update): the favorites delete and the journal before it are undone too.
 *   The refused write is fenced, so a swallowed refusal fails in seconds.
 * - **The history guard on stored rows**, before and after the latch: each
 *   kind of history alone answers 409 and changes no row; a provider-bound
 *   programme that also has an order answers the provider-bound 409 (that
 *   refusal comes first); each conjunct of the provider-bound refusal, false
 *   alone, lets the delete through; and a
 *   provider id stored as a decimal, which the service's check lets through
 *   and the delete's filter keeps, answers 409 with every row as it was.
 * - **The history reads in the run's snapshot:** an order committed outside
 *   right after the run's first write is not seen in the run, so the delete
 *   goes through, as on main.
 * - **Every command in its transaction:** the fenced delete sends each of its
 *   reads and writes in one transaction that commits once, sends no
 *   saved-link read once a tap is found, and reads the offer back on the
 *   primary outside it after a failed run; the legacy delete sends each
 *   outside any.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

type Row = Record<string, unknown>;

const T0 = new Date('2026-11-21T05:00:00.000Z');
const oid = (serial: number) =>
  new Types.ObjectId(`64631700000000000000${String(serial).padStart(4, '0')}`);

const STATE_ID = oid(1);
const OFFER = oid(10);
const OTHER = oid(11);
const offerId = OFFER.toHexString();
const otherId = OTHER.toHexString();
const CLEANUP_KEY = `offer-delete:${offerId}:v1`;

function ownedAsset(slot: 'logo' | 'banner'): Row {
  const sha = (slot === 'logo' ? 'c' : 'd').repeat(64);
  return {
    provider: 'r2',
    ownership: 'command-owned',
    owner_key: `offer-media:money:${slot}`,
    owner_attempt_token: 'money-attempt',
    url: `https://media.example/brands/money-${slot}.png`,
    bucket: 'media',
    object_key: `brands/money/${slot}/${sha}.png`,
    sha256: sha,
    original_name: `money-${slot}.png`,
  };
}

/** Collections the delete reads or writes, with the fence's and the journal's. */
const DATA = [
  'offers',
  'favoriteoffers',
  'topbrandconfigs',
  'searchboostrules',
  'conversions',
  'tracking_taps',
  'deeplinks',
  'missionorders',
  'policy_media_cleanup',
] as const;

describeLocalMongo(
  'the fenced programme delete on a real replica set (#6463 Part 17)',
  () => {
    jest.setTimeout(120_000);
    const database = `offer_delete_money_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let sideConnection: Connection;
    let m: {
      offers: Model<Offer>;
      favoriteoffers: Model<FavoriteOffer>;
      topbrandconfigs: Model<TopBrandConfig>;
      searchboostrules: Model<SearchBoostRule>;
      conversions: Model<Conversion>;
      tracking_taps: Model<TrackingTap>;
      deeplinks: Model<Deeplink>;
      missionorders: Model<MissionOrder>;
      categories: Model<Category>;
      brands: Model<Brand>;
      policies: Model<Policy>;
      sources: Model<PolicyCategorySource>;
      states: Model<PolicyIntegrityState>;
      lifecycles: Model<PolicyLifecycleCommand>;
      writeCommands: Model<PolicyMediaWriteCommand>;
      cleanups: Model<PolicyMediaCleanup>;
      registries: Model<PolicyMediaAssetRegistry>;
    };
    let fence: PolicyIntegrityFenceService;
    let fenceAdapter: MongoPolicyIntegrityFenceAdapter;
    let cleanup: PolicyMediaCleanupService;
    let categoryIntegrity: CategoryIntegrityService;

    /**
     * OfferService as Nest builds it, on the models of this database: by
     * position, then the property-injected fields. The only line the move
     * changes.
     */
    function makeService(): OfferService {
      const positional: unknown[] = Array.from({ length: 23 }, () => ({}));
      positional[0] = m.offers;
      positional[2] = m.deeplinks;
      positional[6] = m.favoriteoffers;
      positional[9] = m.topbrandconfigs;
      positional[11] = m.missionorders;
      positional[14] = m.searchboostrules;
      positional[17] = categoryIntegrity;
      positional[20] = cleanup;
      positional[21] = m.conversions;
      const service = new (
        OfferService as unknown as new (...args: unknown[]) => OfferService
      )(...positional);
      Object.assign(service, {
        offerDelete: new MongoOfferDeleteAdapter(
          m.offers,
          m.favoriteoffers,
          m.topbrandconfigs,
          m.searchboostrules,
          m.conversions,
          m.tracking_taps,
          m.deeplinks,
          m.missionorders,
        ),
      });
      return service;
    }

    const side = (name: string) => sideConnection.collection(name);
    const rowsOf = (name: string) =>
      side(name).find({}).sort({ _id: 1 }).toArray();
    /** Every row the delete may touch, and the integrity epoch. */
    async function snapshot() {
      const rows: Record<string, unknown> = {};
      for (const name of DATA) rows[name] = await rowsOf(name);
      rows.epoch = (
        await side('policy_integrity_states').findOne({ _id: STATE_ID })
      )?.write_epoch;
      return rows;
    }

    async function setValidator(collection: string, validator: Row) {
      await sideConnection.db!.command({
        collMod: collection,
        validator,
        validationLevel: 'strict',
        validationAction: 'error',
      });
    }

    async function seed({ latch = true }: { latch?: boolean } = {}) {
      for (const name of [...DATA, 'policy_integrity_states']) {
        await sideConnection.db!.command({ collMod: name, validator: {} });
        await side(name).deleteMany({});
      }
      if (latch) {
        await side('policy_integrity_states').insertOne({
          _id: STATE_ID,
          key: 'category-integrity',
          status: 'ready',
          migration_version: CATEGORY_INTEGRITY_MIGRATION_VERSION,
          write_epoch: 0,
          createdAt: T0,
          updatedAt: T0,
        });
      }
      await side('offers').insertMany([
        { _id: OTHER, offer_name: 'Other', source: 'involve', offer_id: 502 },
        {
          _id: OFFER,
          offer_name: 'Money',
          source: 'involve',
          offer_id: 501,
          logo: 'https://media.example/brands/money-logo.png',
          logo_asset: ownedAsset('logo'),
          banner: 'https://media.example/brands/money-banner.png',
          banner_asset: ownedAsset('banner'),
        },
      ]);
      await side('favoriteoffers').insertMany([
        { _id: oid(21), offer_id: OTHER, user_id: oid(91) },
        { _id: oid(22), offer_id: OFFER, user_id: oid(92) },
        { _id: oid(23), offer_id: OFFER, user_id: oid(93) },
      ]);
      await side('topbrandconfigs').insertOne({
        _id: oid(31),
        brands: [{ offerId: otherId }, { offerId }],
        brandsDesktop: [{ offerId }, { offerId: otherId }],
        brandsMobile: [{ offerId }],
        createdAt: T0,
        updatedAt: T0,
      });
      await side('searchboostrules').insertMany([
        { _id: oid(41), offer_id: otherId, keywords: ['other'] },
        { _id: oid(42), offer_id: offerId, keywords: ['money'] },
        { _id: oid(43), offer_id: offerId, keywords: ['money again'] },
      ]);
    }

    beforeAll(async () => {
      const open = () =>
        mongoose
          .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
            autoIndex: false,
            autoCreate: false,
            monitorCommands: true,
            serverSelectionTimeoutMS: 10_000,
          })
          .asPromise();
      connection = await open();
      sideConnection = await open();
      const hello = await connection.db!.admin().command({ hello: 1 });
      if (!hello.setName) {
        throw new Error(
          'The programme delete money suite needs a loopback replica set; set QA_LOCAL_MONGO_URI to e.g. mongodb://127.0.0.1:27018/?replicaSet=rs0',
        );
      }
      const model = <T>(name: string, schema: unknown) =>
        connection.model(name, schema as never) as unknown as Model<T>;
      m = {
        offers: model(Offer.name, OfferSchema),
        favoriteoffers: model(FavoriteOffer.name, FavoriteOfferSchema),
        topbrandconfigs: model(TopBrandConfig.name, TopBrandConfigSchema),
        searchboostrules: model(SearchBoostRule.name, SearchBoostRuleSchema),
        conversions: model(Conversion.name, ConversionSchema),
        tracking_taps: model(TrackingTap.name, TrackingTapSchema),
        deeplinks: model(Deeplink.name, DeeplinkSchema),
        missionorders: model(MissionOrder.name, MissionOrderSchema),
        categories: model(Category.name, CategorySchema),
        brands: model(Brand.name, BrandSchema),
        policies: model(Policy.name, PolicySchema),
        sources: model(PolicyCategorySource.name, PolicyCategorySourceSchema),
        states: model(PolicyIntegrityState.name, PolicyIntegrityStateSchema),
        lifecycles: model(
          PolicyLifecycleCommand.name,
          PolicyLifecycleCommandSchema,
        ),
        writeCommands: model(
          PolicyMediaWriteCommand.name,
          PolicyMediaWriteCommandSchema,
        ),
        cleanups: model(PolicyMediaCleanup.name, PolicyMediaCleanupSchema),
        registries: model(
          PolicyMediaAssetRegistry.name,
          PolicyMediaAssetRegistrySchema,
        ),
      };
      // Every collection exists, with its indexes, before the first run
      // reads or writes it (the fence checks the integrity indexes).
      for (const each of Object.values(m) as Model<unknown>[]) {
        await each.createCollection();
        await each.createIndexes();
      }
      await seed();

      fenceAdapter = new MongoPolicyIntegrityFenceAdapter(
        connection,
        m.categories,
        m.offers,
        m.policies,
        m.sources,
        m.states,
        m.lifecycles,
        m.writeCommands,
        m.cleanups,
        m.registries,
      );
      fence = new PolicyIntegrityFenceService(
        fenceAdapter,
        fenceAdapter,
        new MongoTransactionAdapter(connection),
      );
      await fence.assertReady();
      const registryAdapter = new MongoPolicyMediaAssetRegistryAdapter(
        m.registries,
        m.categories,
        m.offers,
        m.brands,
      );
      const registry = new PolicyMediaAssetRegistryService(
        registryAdapter,
        registryAdapter,
      );
      const cleanupAdapter = new MongoPolicyMediaCleanupAdapter(
        m.cleanups,
        m.lifecycles,
        m.writeCommands,
      );
      // No method these tests reach touches a media object: the cleanup's
      // processing is stubbed below, the journal is real.
      cleanup = new PolicyMediaCleanupService(
        {} as never,
        registry,
        fence,
        cleanupAdapter,
        cleanupAdapter,
      );
      const integrityStore = new MongoCategoryIntegrityAdapter(
        m.categories,
        m.offers,
        m.sources,
        m.states,
        m.policies,
        m.lifecycles,
      );
      categoryIntegrity = new CategoryIntegrityService(
        cleanup,
        registry,
        fence,
        integrityStore,
        integrityStore,
        new MongoTransactionAdapter(connection),
      );
    });

    beforeEach(async () => {
      await seed();
      jest
        .spyOn(cleanup, 'processRequest')
        .mockResolvedValue({ deleted: 0, pending: 2 });
    });

    afterEach(() => {
      jest.restoreAllMocks();
    });

    afterAll(async () => {
      await sideConnection?.close();
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    it('deletes the offer and every reference in one run, journals its media, and answers the pending cleanup', async () => {
      await expect(makeService().removeOffer(offerId)).resolves.toEqual({
        message: 'Offer deleted successfully',
        media_cleanup_pending: true,
        media_cleanup_request_key: CLEANUP_KEY,
      });

      const after = await snapshot();
      expect((after.offers as Row[]).map((row) => String(row._id))).toEqual([
        otherId,
      ]);
      expect(
        (after.favoriteoffers as Row[]).map((row) => String(row._id)),
      ).toEqual([oid(21).toHexString()]);
      const [config] = after.topbrandconfigs as Row[];
      expect([
        config.brands,
        config.brandsDesktop,
        config.brandsMobile,
      ]).toEqual([[{ offerId: otherId }], [{ offerId: otherId }], []]);
      expect(
        (after.searchboostrules as Row[]).map((row) => String(row._id)),
      ).toEqual([oid(41).toHexString()]);
      const journal = after.policy_media_cleanup as Row[];
      expect(journal).toHaveLength(2);
      for (const row of journal) {
        expect(row).toEqual(
          expect.objectContaining({
            owner_type: 'offer',
            owner_id: OFFER,
            request_key: CLEANUP_KEY,
            attempt_token: CLEANUP_KEY,
            reason: 'content-delete',
            status: 'pending',
          }),
        );
      }
      expect(after.epoch).toBe(1);
      expect(cleanup.processRequest).toHaveBeenCalledWith(CLEANUP_KEY);
    });

    it('commits nothing when the run fails after all its writes: no offer, favorite, Top brands, search boost, journal or epoch change', async () => {
      const before = await snapshot();
      const failure = new Error('the run fails after its last write');
      const deleteOne = m.offers.deleteOne.bind(m.offers);
      let sent = 0;
      jest.spyOn(m.offers, 'deleteOne').mockImplementation(((
        ...args: Parameters<typeof deleteOne>
      ) => {
        sent += 1;
        return deleteOne(...args).then(() => {
          throw failure;
        });
      }) as never);

      await expect(makeService().removeOffer(offerId)).rejects.toBe(failure);

      // The last write went out inside the run before the failure.
      expect(sent).toBe(1);
      expect(await snapshot()).toEqual(before);
      expect(cleanup.processRequest).not.toHaveBeenCalled();
    });

    it('commits nothing when the store refuses a write in the middle of the run, and sends the run once', async () => {
      const before = await snapshot();
      // Refuses any config that still holds a card once the update is applied.
      await setValidator('topbrandconfigs', {
        brandsMobile: { $size: 1 },
      });
      const updateOne = m.topbrandconfigs.updateOne.bind(m.topbrandconfigs);
      let sent = 0;
      jest.spyOn(m.topbrandconfigs, 'updateOne').mockImplementation(((
        ...args: Parameters<typeof updateOne>
      ) => {
        sent += 1;
        if (sent > 2) {
          return Promise.reject(new Error('the refused run was sent again'));
        }
        return updateOne(...args);
      }) as never);

      const error = (await makeService()
        .removeOffer(offerId)
        .then(
          () => undefined,
          (thrown: unknown) => thrown,
        )) as { code?: unknown };

      expect(error).toBeInstanceOf(mongoose.mongo.MongoServerError);
      expect(error.code).toBe(121);
      expect(sent).toBe(1);
      await setValidator('topbrandconfigs', {});
      expect(await snapshot()).toEqual(before);
      expect(cleanup.processRequest).not.toHaveBeenCalled();
    });

    describe.each([
      ['before the latch (the legacy delete)', false],
      ['after the latch (the fenced delete)', true],
    ])('the history guard on stored rows, %s', (_branch, latch) => {
      it.each<[string, string, Row, string]>([
        [
          'an order with no source',
          'conversions',
          { _id: oid(61), offer_id: 501 },
          'orders',
        ],
        [
          'a Shop now tap',
          'tracking_taps',
          { _id: oid(62), offer_id: 501, partner: 'involve' },
          'Shop now taps',
        ],
        [
          'a saved Xtra click link',
          'deeplinks',
          { _id: oid(63), offer_id: 501, source: 'involve_xtra_click' },
          'Shop now taps',
        ],
        [
          'a missing-order claim',
          'missionorders',
          { _id: oid(64), offer_id: OFFER, orderId: 'ORD-BLOCK' },
          'missing-order claims',
        ],
      ])(
        'refuses a programme with %s alone with 409, and changes no row',
        async (_kind, collection, row, named) => {
          await seed({ latch });
          await side(collection).insertOne(row);
          const before = await snapshot();

          await expect(
            makeService().removeOffer(offerId),
          ).rejects.toMatchObject({
            status: 409,
            response: expect.objectContaining({
              code: 'OFFER_DELETE_BLOCKED',
              message: expect.stringContaining(`has ${named}.`),
            }),
          });

          expect(await snapshot()).toEqual(before);
          expect(cleanup.processRequest).not.toHaveBeenCalled();
        },
      );

      /*
       * The service refuses a provider-bound manual programme itself, before
       * any read; each conjunct of that rule, false alone, lets the delete
       * through, and the delete's own filter agrees.
       */
      it.each<[string, Row]>([
        [
          'its provider ids are numbers but it is not manual',
          {
            source: 'involve',
            provider_offer_id: 4648,
            provider_merchant_id: 103494,
          },
        ],
        [
          'it is manual but its provider_offer_id is text',
          {
            source: 'manual',
            provider_offer_id: '4648',
            provider_merchant_id: 103494,
          },
        ],
        [
          'it is manual but stores no provider_merchant_id',
          { source: 'manual', provider_offer_id: 4648 },
        ],
      ])('deletes a programme when %s', async (_case, fields) => {
        await seed({ latch });
        await side('offers').updateOne({ _id: OFFER }, { $set: fields });

        await expect(makeService().removeOffer(offerId)).resolves.toEqual(
          expect.objectContaining({ message: 'Offer deleted successfully' }),
        );

        expect((await rowsOf('offers')).map((row) => String(row._id))).toEqual([
          otherId,
        ]);
      });

      it('answers the provider-bound 409, not the history 409, for a provider-bound programme that also has an order, and changes no row', async () => {
        await seed({ latch });
        await side('offers').updateOne(
          { _id: OFFER },
          {
            $set: {
              source: 'manual',
              provider_offer_id: 4648,
              provider_merchant_id: 103494,
            },
          },
        );
        await side('conversions').insertOne({
          _id: oid(61),
          catalog_offer_source: 'manual',
          catalog_offer_id: 501,
        });
        const before = await snapshot();

        await expect(makeService().removeOffer(offerId)).rejects.toThrow(
          new ConflictException(
            'Provider-bound manual offers must be disabled, not deleted',
          ),
        );

        expect(await snapshot()).toEqual(before);
      });

      /*
       * A provider id stored as a decimal: the service's own check reads it
       * as no number (`typeof`), so it lets the programme through, but the
       * delete's filter (`$type: 'number'`) keeps it. The legacy delete
       * answers 409 provider-bound and writes nothing after it; the fenced
       * delete answers 409 "Offer changed" and its run, cascade and journal
       * included, is undone.
       */
      it('answers 409 when the delete keeps a programme the service let through (a provider id stored as a decimal), and changes no row', async () => {
        await seed({ latch });
        await side('offers').updateOne(
          { _id: OFFER },
          {
            $set: {
              source: 'manual',
              provider_offer_id: Types.Decimal128.fromString('4648'),
              provider_merchant_id: 103494,
            },
          },
        );
        const before = await snapshot();

        await expect(makeService().removeOffer(offerId)).rejects.toThrow(
          new ConflictException(
            latch
              ? 'Offer changed; refresh and retry'
              : 'Provider-bound manual offers must be disabled, not deleted',
          ),
        );

        expect(await snapshot()).toEqual(before);
        expect(cleanup.processRequest).not.toHaveBeenCalled();
      });
    });

    /*
     * The run's history reads see its snapshot, taken by its first operation
     * (the integrity epoch write): an order committed outside right after
     * that write is not seen in the run, so the delete goes through, as on
     * main. A read sent outside the run would see the order and refuse.
     */
    it("reads the programme's history in the run's snapshot: an order stored outside right after the run opens is not seen, and the delete goes through", async () => {
      const increment = fenceAdapter.incrementWriteEpoch.bind(fenceAdapter);
      let stored = false;
      jest
        .spyOn(fenceAdapter, 'incrementWriteEpoch')
        .mockImplementation(async (tx) => {
          const outcome = await increment(tx);
          if (!stored) {
            stored = true;
            await side('conversions').insertOne({
              _id: oid(65),
              offer_id: 501,
              source: 'involve',
            });
          }
          return outcome;
        });

      await expect(makeService().removeOffer(offerId)).resolves.toEqual(
        expect.objectContaining({ message: 'Offer deleted successfully' }),
      );

      expect(stored).toBe(true);
      expect((await rowsOf('offers')).map((row) => String(row._id))).toEqual([
        otherId,
      ]);
      expect(await rowsOf('conversions')).toHaveLength(1);
    });

    describe('every command in its transaction', () => {
      const log = transactionCommandLog(() => connection);

      async function commandsOf(work: () => Promise<unknown>) {
        log.begin();
        let logged: LoggedCommand[];
        try {
          await work();
        } finally {
          logged = log.end() as LoggedCommand[];
        }
        return logged
          .filter(
            (row) =>
              !('collection' in row) ||
              (DATA as readonly string[]).includes(row.collection) ||
              row.collection === 'policy_integrity_states',
          )
          .map((row) =>
            'collection' in row
              ? `${row.op} ${row.collection} ${row.transaction}`
              : row.op,
          )
          .filter(
            (line) =>
              !line.startsWith('find policy_integrity_states') &&
              !line.startsWith('listIndexes'),
          );
      }

      it('the fenced delete sends each read and write in one transaction, opened by the epoch write, that commits once', async () => {
        const commands = await commandsOf(() =>
          makeService().removeOffer(offerId),
        );

        expect(commands).toEqual([
          'findAndModify policy_integrity_states starts',
          'find offers in',
          'find conversions in',
          'find tracking_taps in',
          'find deeplinks in',
          'find missionorders in',
          'findAndModify policy_media_cleanup in',
          'findAndModify policy_media_cleanup in',
          'delete favoriteoffers in',
          'update topbrandconfigs in',
          'delete searchboostrules in',
          'delete offers in',
          'commitTransaction',
        ]);
      });

      it('a failed fenced run reads the offer back outside it, from the primary', async () => {
        await sideConnection.collection('missionorders').insertOne({
          _id: oid(51),
          offer_id: OFFER,
          orderId: 'ORD-BLOCK',
        });

        const commands = await commandsOf(() =>
          makeService()
            .removeOffer(offerId)
            .catch(() => undefined),
        );

        expect(commands).toEqual([
          'findAndModify policy_integrity_states starts',
          'find offers in',
          'find conversions in',
          'find tracking_taps in',
          'find deeplinks in',
          'find missionorders in',
          'abortTransaction',
          'find offers none',
        ]);
      });

      it('sends no saved-link read once a tap is found', async () => {
        await sideConnection.collection('tracking_taps').insertOne({
          _id: oid(62),
          offer_id: 501,
          partner: 'involve',
        });

        const commands = await commandsOf(() =>
          makeService()
            .removeOffer(offerId)
            .catch(() => undefined),
        );

        expect(commands).toEqual([
          'findAndModify policy_integrity_states starts',
          'find offers in',
          'find conversions in',
          'find tracking_taps in',
          'find missionorders in',
          'abortTransaction',
          'find offers none',
        ]);
      });

      it('the legacy delete, before the latch, sends each read and write outside any transaction', async () => {
        await seed({ latch: false });

        const commands = await commandsOf(() =>
          makeService().removeOffer(offerId),
        );

        expect(commands).toEqual([
          'find offers none',
          'find conversions none',
          'find tracking_taps none',
          'find deeplinks none',
          'find missionorders none',
          'findAndModify offers none',
          'delete favoriteoffers none',
          'update topbrandconfigs none',
          'delete searchboostrules none',
        ]);
      });
    });
  },
);
