import { ConflictException, Module } from '@nestjs/common';
import { getConnectionToken, MongooseModule } from '@nestjs/mongoose';
import { Test, type TestingModule } from '@nestjs/testing';
import { Types, type Connection, type Model } from 'mongoose';

import { AdminForwarderGuard } from 'src/auth/admin-forwarder.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { WebMcpBudgetGuard } from 'src/auth/webmcp-budget.guard';
import { CountriesService } from 'src/countries/countries.service';
import { MediaModule } from 'src/media/media.module';
import { StoredMediaService } from 'src/media/stored-media.service';
import { Category } from 'src/offer/schemas/category.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import {
  CATEGORY_INTEGRITY_MIGRATION_VERSION,
  CATEGORY_INTEGRITY_STATE_KEY,
} from 'src/policy/policy-integrity-fence.service';
import { PolicyIntegrityState } from 'src/policy/schemas/policy-integrity-state.schema';
import { PolicyMediaAssetRegistry } from 'src/policy/schemas/policy-media-asset-registry.schema';
import { PolicyMediaCleanup } from 'src/policy/schemas/policy-media-cleanup.schema';
import { PolicyMediaWriteCommand } from 'src/policy/schemas/policy-media-write-command.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import { BrandTermsVersion } from 'src/withdraw/schemas/brand-terms-version.schema';

import { AdminActivityService } from './activity/admin-activity.service';
import { AdminOfferSavePort } from './admin-offer-save.port';
import { AdminService } from './admin.service';
import { AuthAdminGuard } from './jwt-auth-admin.guard';
import { HQ_ACCESS } from './scope/admin-geo-scope';
import { AdminOfferRoutesRecordedModule } from './testing/offer-routes-recording';

/**
 * #6402 Part 43: the four transaction sites of the admin offer save, on a
 * REAL replica set (`npm run test:mongo`; skipped without one). Each site's
 * run writes the programme first, then its terms version and its activity
 * row, all through the run's token:
 * - the partner currency accept, enforced
 *   (`withIntegrityMutationWithTx`);
 * - the brand save with an image (`PolicyMediaWriteService.executeWithTx`);
 * - the brand save with a policy category
 *   (`withPolicyCategoryAssignmentWithTx`);
 * - the plain brand save (`withIntegrityMutationWithTx`).
 *
 * ROLLBACK. The server itself refuses the terms version, or the activity row
 * (the run's last write): the collection is a view, which refuses every
 * write (fail points are refused on the test replica set; lesson
 * `testing/2026-11-15-a-view-stands-in-for-fail-points-on-the-test-replica-set.md`).
 * The save rejects, and the programme, its terms history and the activity
 * log are as they were: a write made outside the run (the token dropped)
 * would have committed. The programme write's sends are fenced (lesson
 * `testing/2026-11-18-fence-the-write-sends-in-a-refused-write-rollback-test.md`):
 * a third send throws, and each test asserts one, so a mutant that swallows
 * the refusal fails at once instead of re-running the run for two minutes.
 *
 * RACE. Two accepts of one held partner currency both read the programme
 * before either writes (a barrier on the read), then write at once, the
 * second after a delay of 0, 2 or 5 ms. The compare-and-set write lets
 * exactly one win, in the enforced world (where the loser's run meets a
 * write conflict and runs again) and in the legacy one; the loser answers
 * the 409 and writes nothing. `RACE_REPEAT` sets the rounds per delay (3).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

type Row = Record<string, unknown>;

const SEEDED = new Date('2026-11-01T05:00:00.000Z');
const ADMIN = {
  id: 'synthetic-admin-43',
  label: 'synthetic-admin-43@example.invalid',
};
const programmeId = (n: number) =>
  new Types.ObjectId(`6443b1${n.toString(16).padStart(18, '0')}`);
const categoryId = new Types.ObjectId('6443b2000000000000000001');

/** One programme, live and capped, with a partner currency held. */
function programme(n: number): Row {
  return {
    _id: programmeId(n),
    offer_id: 8000 + n,
    merchant_id: 8000 + n,
    source: 'involve',
    offer_name: `Synthetic Rollback ${n}`,
    offer_name_display: `Synthetic Rollback Display ${n}`,
    countries_iso: ['TH'],
    currency: 'THB',
    cap_currency: 'THB',
    status: 'approved',
    disabled: false,
    cashback_allowed: true,
    commission_store: 3,
    commissions: [{ Commission: '5%' }],
    max_cap: 100,
    upsize_max_cap: 20,
    extra_store: false,
    is_platform: false,
    lookup_value: `synthetic-rollback-${n}`,
    tracking_link: `https://involve.example.invalid/${n}`,
    categories: 'Synthetic  Fashion',
    logo_desktop: `https://media.example.invalid/brands/old-${n}.png`,
    partner_currency_held: { currency: 'VND', kept: 'THB', since: SEEDED },
    createdAt: SEEDED,
    updatedAt: SEEDED,
  };
}

const STATE_ROW: Row = {
  key: CATEGORY_INTEGRITY_STATE_KEY,
  migration_version: CATEGORY_INTEGRITY_MIGRATION_VERSION,
  status: 'ready',
  write_epoch: 0,
  applied_at: SEEDED,
  createdAt: SEEDED,
  updatedAt: SEEDED,
};

const ACTIVE_CATEGORY: Row = {
  _id: categoryId,
  name: 'Synthetic Fashion',
  name_normalized: 'synthetic fashion',
  lifecycle_status: 'active',
  revision: 1,
  createdAt: SEEDED,
  updatedAt: SEEDED,
};

const LOGO = {
  fieldname: 'logo_desktop',
  originalname: 'logo.png',
  mimetype: 'image/png',
  buffer: Buffer.from('synthetic image bytes'),
  size: 21,
} as Express.Multer.File;

/** The image store, as the recordings stand it in: it plans and records, and stores nothing. */
@Module({
  providers: [
    {
      provide: StoredMediaService,
      useValue: {
        replace: async () => 'https://media.example.invalid/brands/new.png',
        prepareCommandOwned: async (
          file: Express.Multer.File,
          folder: string,
          ownerKey: string,
          ownerAttemptToken: string,
          keyPath?: string,
        ) => {
          const objectKey = `${folder}/${keyPath ?? 'object'}/${ownerAttemptToken}`;
          return {
            asset: {
              provider: 'r2',
              ownership: 'command-owned',
              owner_key: ownerKey,
              owner_attempt_token: ownerAttemptToken,
              url: `https://media.example.invalid/${objectKey}`,
              bucket: 'synthetic-bucket',
              object_key: objectKey,
              sha256: '43'.repeat(32),
              original_name: file.originalname,
              content_type: file.mimetype,
              uploaded_at: SEEDED,
              size_bytes: file.size,
            },
            file,
            access: 'public',
          };
        },
        putCommandOwned: async (prepared: { asset: unknown }) => prepared.asset,
        deleteCommandOwnedStrict: async () => undefined,
        deleteStored: async () => undefined,
      },
    },
  ],
  exports: [StoredMediaService],
})
class MediaStandInModule {}

describeLocalMongo(
  'the admin offer save in its transactions, on a real replica set (#6402 Part 43)',
  () => {
    jest.setTimeout(120_000);
    const database = `admin_offer_save_tx_${process.pid}_${Date.now()}`;
    let moduleRef: TestingModule;
    let connection: Connection;
    let service: AdminService;
    let port: AdminOfferSavePort;
    let offers: Model<Offer>;
    const savedEnv = new Map<string, string | undefined>();
    const ENV: Record<string, string | undefined> = {
      JWT_ADMIN_SECRET: 'synthetic-secret',
      R2_PUBLIC_BASE_URL: 'https://media.example.invalid',
      PROGRAM_MANUAL_FEE_ENABLED: undefined,
      MEMBER_RATE_CEILING_REFUSE_ENABLED: undefined,
      PROGRAM_CAP_CURRENCY_GUARD_ENABLED: '1',
    };

    const collection = (name: string) => connection.collection(name);
    const collectionOf = (model: string) =>
      connection.model(model).collection.collectionName;
    const termsCollection = () => collectionOf(BrandTermsVersion.name);
    const activityCollection = () => collectionOf('AdminActivityEvent');

    beforeAll(async () => {
      for (const [key, value] of Object.entries(ENV)) {
        savedEnv.set(key, process.env[key]);
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      const seeding = jest.spyOn(
        CountriesService.prototype,
        'seedCompiledCountries',
      );
      const allow = { canActivate: () => true };
      moduleRef = await Test.createTestingModule({
        imports: [
          MongooseModule.forRoot(
            localMongoDatabaseUri(baseMongoUri!, database),
            { retryAttempts: 0 },
          ),
          AdminOfferRoutesRecordedModule,
        ],
      })
        .overrideModule(MediaModule)
        .useModule(MediaStandInModule)
        .overrideGuard(AuthAdminGuard)
        .useValue(allow)
        .overrideGuard(AdminForwarderGuard)
        .useValue(allow)
        .overrideGuard(RateLimitGuard)
        .useValue(allow)
        .overrideGuard(WebMcpBudgetGuard)
        .useValue(allow)
        .compile();
      await moduleRef.init();
      await Promise.all(seeding.mock.results.map((result) => result.value));
      seeding.mockRestore();
      connection = moduleRef.get<Connection>(getConnectionToken());
      // The integrity schemas ship with `autoIndex: false`: without their
      // indexes an enforced write answers 503.
      await Promise.all(
        Object.values(connection.models).map((model) => model.createIndexes()),
      );
      service = moduleRef.get(AdminService);
      port = moduleRef.get(AdminOfferSavePort);
      offers = connection.model<Offer>(Offer.name);
      await connection.db!.createCollection('failing_source');
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await moduleRef?.close();
      for (const [key, value] of savedEnv) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    });

    /** Replaces a collection's rows; an existing view is dropped and the collection made again. */
    async function reset(name: string, rows: Row[] = []): Promise<void> {
      const views = await connection
        .db!.listCollections({ name, type: 'view' })
        .toArray();
      if (views.length > 0) {
        await collection(name).drop();
        const model = Object.values(connection.models).find(
          (each) => each.collection.collectionName === name,
        );
        await model?.createCollection();
        await model?.createIndexes();
      }
      await collection(name).deleteMany({});
      if (rows.length > 0) {
        await collection(name).insertMany(rows.map((row) => ({ ...row })));
      }
    }

    /** The enforced world: the switch row, programmes 1 to 3 and the category; the history and the logs empty. */
    async function enforcedWorld(): Promise<void> {
      await reset(collectionOf(PolicyIntegrityState.name), [STATE_ROW]);
      await reset(collectionOf(Offer.name), [
        programme(2),
        programme(1),
        programme(3),
      ]);
      await reset(collectionOf(Category.name), [ACTIVE_CATEGORY]);
      await reset(termsCollection());
      await reset(activityCollection());
      for (const model of [
        PolicyMediaWriteCommand.name,
        PolicyMediaCleanup.name,
        PolicyMediaAssetRegistry.name,
      ]) {
        await reset(collectionOf(model));
      }
    }

    /** Makes `name` a view that refuses every write. */
    async function refuseWritesTo(name: string): Promise<void> {
      await collection(name).drop();
      await createFailingView(connection, 'failing_source', name);
    }

    /**
     * Counts the sends of the programme write and throws on the third, so a
     * swallowed refusal that re-runs the run fails at once with the count.
     */
    function fenceSends(method: 'findByIdAndUpdate' | 'findOneAndUpdate') {
      const record = offers as unknown as Record<
        string,
        (...args: unknown[]) => unknown
      >;
      const original = record[method];
      let sends = 0;
      const spy = jest.spyOn(record, method).mockImplementation(function (
        this: unknown,
        ...args: unknown[]
      ) {
        sends += 1;
        if (sends >= 3) {
          throw new Error(`the programme write was sent ${sends} times`);
        }
        return original.apply(this, args);
      });
      return { spy, sends: () => sends };
    }

    const stored = async (name: string) =>
      collection(name).find({}).sort({ _id: 1 }).toArray();

    type Site = [
      string,
      'findByIdAndUpdate' | 'findOneAndUpdate',
      () => Promise<unknown>,
    ];
    const SITES: Site[] = [
      [
        'acceptOfferPartnerCurrency, enforced (withIntegrityMutationWithTx)',
        'findOneAndUpdate',
        () =>
          service.acceptOfferPartnerCurrency(
            programmeId(1).toHexString(),
            { currency: 'vnd', max_cap: 15, upsize_max_cap: 9 },
            HQ_ACCESS,
            ADMIN,
          ),
      ],
      [
        'updateOfferWithIntegrity, the image branch (executeWithTx)',
        'findByIdAndUpdate',
        () =>
          service.updateOffer(
            programmeId(1).toHexString(),
            { logo_desktop: LOGO, max_cap: 150 },
            HQ_ACCESS,
            ADMIN,
          ),
      ],
      [
        'updateOfferWithIntegrity, the category branch (withPolicyCategoryAssignmentWithTx)',
        'findByIdAndUpdate',
        () =>
          service.updateOffer(
            programmeId(1).toHexString(),
            { policy_category_id: 'custom', max_cap: 150 },
            HQ_ACCESS,
            ADMIN,
          ),
      ],
      [
        'updateOfferWithIntegrity, the plain branch (withIntegrityMutationWithTx)',
        'findByIdAndUpdate',
        () =>
          service.updateOffer(
            programmeId(1).toHexString(),
            { max_cap: 150 },
            HQ_ACCESS,
            ADMIN,
          ),
      ],
    ];

    describe.each(SITES)('%s', (_site, write, run) => {
      beforeEach(enforcedWorld);

      it('writes the programme, its terms version and its activity row together (the control)', async () => {
        const fence = fenceSends(write);
        try {
          await run();
        } finally {
          fence.spy.mockRestore();
        }
        expect(fence.sends()).toBe(1);
        const programmeRow = (await stored('offers')).find((row) =>
          (row._id as Types.ObjectId).equals(programmeId(1)),
        );
        expect(programmeRow?.updatedAt).not.toEqual(SEEDED);
        expect(await stored(termsCollection())).toHaveLength(1);
        expect(await stored(activityCollection())).toHaveLength(1);
      });

      it('takes the activity row back with the programme and its terms version when the run fails right after it', async () => {
        const offersBefore = await stored('offers');
        const activity = moduleRef.get(AdminActivityService);
        const original = activity.appendRequiredInTx.bind(activity);
        let appended = 0;
        const spy = jest
          .spyOn(activity, 'appendRequiredInTx')
          .mockImplementation(async (...args) => {
            await original(...args);
            appended += 1;
            throw new Error('the run fails after its activity row');
          });
        const fence = fenceSends(write);
        let failure: unknown;
        try {
          await run();
        } catch (error) {
          failure = error;
        } finally {
          spy.mockRestore();
          fence.spy.mockRestore();
        }
        expect(failure).toBeDefined();
        expect(appended).toBe(1);
        expect(fence.sends()).toBe(1);
        expect(await stored('offers')).toStrictEqual(offersBefore);
        expect(await stored(termsCollection())).toStrictEqual([]);
        expect(await stored(activityCollection())).toStrictEqual([]);
      });

      it.each([
        ['the terms version', () => termsCollection()],
        ['the activity row', () => activityCollection()],
      ])(
        'rolls the programme and its terms history back when the server refuses %s',
        async (_write, refused) => {
          const offersBefore = await stored('offers');
          const termsBefore = await stored(termsCollection());
          const activityBefore = await stored(activityCollection());
          await refuseWritesTo(refused());
          const fence = fenceSends(write);
          let failure: unknown;
          try {
            await run();
          } catch (error) {
            failure = error;
          } finally {
            fence.spy.mockRestore();
          }
          expect(failure).toBeDefined();
          expect(fence.sends()).toBe(1);
          expect(await stored('offers')).toStrictEqual(offersBefore);
          // The refused collection is a view until the next test's world;
          // the other one is read as it is: a terms version written before a
          // refused activity row is gone with the run.
          if (refused() !== termsCollection()) {
            expect(await stored(termsCollection())).toStrictEqual(termsBefore);
          }
          if (refused() !== activityCollection()) {
            expect(await stored(activityCollection())).toStrictEqual(
              activityBefore,
            );
          }
        },
      );
    });

    describe('two accepts of one held partner currency at once', () => {
      const repeat = Number(process.env.RACE_REPEAT ?? 3);

      /** Both accepts read the programme before either writes; the second then waits `delayMs`. */
      function barrierOnTheRead(delayMs: number) {
        const original = port.programmeToAccept.bind(port);
        let arrived = 0;
        let release!: () => void;
        const bothRead = new Promise<void>((resolve) => {
          release = resolve;
        });
        return jest
          .spyOn(port, 'programmeToAccept')
          .mockImplementation(async (id: string) => {
            const row = await original(id);
            arrived += 1;
            const order = arrived;
            if (arrived === 2) release();
            await bothRead;
            if (order === 2 && delayMs > 0) {
              await new Promise((resolve) => setTimeout(resolve, delayMs));
            }
            return row;
          });
      }

      it.each([
        ['enforced', 0],
        ['enforced', 2],
        ['enforced', 5],
        ['legacy', 0],
        ['legacy', 2],
        ['legacy', 5],
      ])(
        'in the %s world, with the second write %s ms later, exactly one wins and the loser answers 409 and writes nothing',
        async (world, delayMs) => {
          for (let round = 0; round < repeat; round += 1) {
            await enforcedWorld();
            if (world === 'legacy') {
              await reset(collectionOf(PolicyIntegrityState.name));
            }
            const spy = barrierOnTheRead(delayMs as number);
            let outcomes: PromiseSettledResult<Record<string, unknown>>[];
            try {
              outcomes = await Promise.allSettled(
                [15, 17].map((cap) =>
                  service.acceptOfferPartnerCurrency(
                    programmeId(1).toHexString(),
                    { currency: 'vnd', max_cap: cap, upsize_max_cap: 9 },
                    HQ_ACCESS,
                    ADMIN,
                  ),
                ),
              );
            } finally {
              spy.mockRestore();
            }
            const won = outcomes.filter(
              (outcome) => outcome.status === 'fulfilled',
            ) as PromiseFulfilledResult<Record<string, unknown>>[];
            const lost = outcomes.filter(
              (outcome) => outcome.status === 'rejected',
            ) as PromiseRejectedResult[];
            expect(won).toHaveLength(1);
            expect(lost).toHaveLength(1);
            expect(lost[0].reason).toBeInstanceOf(ConflictException);
            expect(lost[0].reason).toMatchObject({
              response: { code: 'PARTNER_CURRENCY_NOT_HELD' },
            });
            const winnerCap = won[0].value.max_cap;
            const programmeRow = (await stored('offers')).find((row) =>
              (row._id as Types.ObjectId).equals(programmeId(1)),
            ) as Row;
            expect(programmeRow.currency).toBe('VND');
            expect(programmeRow.max_cap).toBe(winnerCap);
            expect('partner_currency_held' in programmeRow).toBe(false);
            const versions = await stored(termsCollection());
            expect(versions).toHaveLength(1);
            expect((versions[0].after as Row).max_cap).toBe(winnerCap);
            const activity = await stored(activityCollection());
            expect(activity.map((row) => row.action)).toStrictEqual([
              'offer.partner_currency.accepted',
            ]);
          }
        },
      );
    });
  },
);
